import { randomUUID } from 'node:crypto';
import {
  AgentRunner,
  HARD_MAX_STEPS,
  MockLLMClient,
  OpenRouterClient,
  evaluateTriage,
  publishPullRequest,
  type LLMClient,
  type StepEvent,
} from '@ai/harness';
import {
  DockerSandbox,
  E2BSandbox,
  LocalTempSandbox,
  isDockerAvailable,
  type SandboxProvider,
} from '@ai/sandbox';
import { FileRunStore, type RunMetadata, type RunStore } from './run-store';

export interface StartRunRequest {
  repo: string;
  task: string;
  verifyCommand?: string;
  sandbox?: 'docker' | 'local' | 'e2b';
  mock?: boolean;
  openPr?: boolean;
}

type EventListener = (event: StepEvent) => void;

export class RunManager {
  readonly store: RunStore;
  private readonly controllers = new Map<string, AbortController>();
  private readonly listeners = new Map<string, Set<EventListener>>();

  constructor(store: RunStore = new FileRunStore()) {
    this.store = store;
  }

  async startRun(req: StartRunRequest): Promise<{ runId: string; meta: RunMetadata }> {
    const runId = randomUUID().slice(0, 12);
    const sandboxKind =
      req.sandbox ?? ((await isDockerAvailable()) ? 'docker' : 'local');
    const mock = req.mock ?? false;
    const openPr = req.openPr ?? false;

    const meta = await this.store.createRun({
      runId,
      repo: req.repo,
      task: req.task,
      verifyCommand: req.verifyCommand,
      sandbox: sandboxKind,
      mock,
      openPr,
      maxSteps: HARD_MAX_STEPS,
    });

    const controller = new AbortController();
    this.controllers.set(runId, controller);

    const sandbox: SandboxProvider =
      sandboxKind === 'e2b'
        ? new E2BSandbox({ repo: req.repo })
        : sandboxKind === 'docker'
          ? new DockerSandbox({ repo: req.repo })
          : new LocalTempSandbox({ repo: req.repo });

    const llm: LLMClient = mock ? new MockLLMClient() : new OpenRouterClient();

    const runner = new AgentRunner({
      runId,
      sandbox,
      llm,
      repo: req.repo,
      task: req.task,
      verifyCommand: req.verifyCommand,
      ...(openPr
        ? {
            onBeforeDestroy: async (ctx) => {
              const pr = await publishPullRequest({
                sandbox,
                runId: ctx.runId,
                task: req.task,
                summary: ctx.summary,
                changedFiles: ctx.changedFiles,
                verifyCommand: ctx.verifyCommand,
                verifyPassed: ctx.verifyPassed,
                totalTokens: ctx.totalTokens,
              });
              await this.store.updateMetadata(runId, { prUrl: pr.prUrl });
            },
          }
        : {}),
    });

    let lastVerifyPassed: boolean | undefined;
    runner.emitter.on('event', (event) => {
      if (event.type === 'verification_completed') {
        lastVerifyPassed = event.passed;
      }
      void this.store.appendEvent(runId, event);
      this.broadcast(runId, event);
    });

    void runner
      .run(controller.signal)
      .then(async (result) => {
        const triage = evaluateTriage({
          status: result.status,
          verifyPassed: lastVerifyPassed,
          changedFiles: result.gitDiff?.changedFiles ?? [],
          summary: result.summary,
        });
        await this.store.updateMetadata(runId, {
          triageDecision: triage.decision,
          triageReasons: triage.reasons,
        });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        const fallbackEvent: StepEvent = {
          runId,
          step: 0,
          maxSteps: HARD_MAX_STEPS,
          state: 'failed',
          timestamp: new Date().toISOString(),
          type: 'run_failed',
          reason: 'sandbox_error',
          message,
          totalSteps: 0,
          durationMs: 0,
        };
        void this.store.appendEvent(runId, fallbackEvent);
        this.broadcast(runId, fallbackEvent);
      })
      .finally(() => {
        this.controllers.delete(runId);
      });

    return { runId, meta };
  }

  abortRun(runId: string): boolean {
    const controller = this.controllers.get(runId);
    if (!controller) {
      return false;
    }
    controller.abort();
    return true;
  }

  isActive(runId: string): boolean {
    return this.controllers.has(runId);
  }

  subscribe(runId: string, listener: EventListener): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(runId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(runId);
      }
    };
  }

  private broadcast(runId: string, event: StepEvent): void {
    const set = this.listeners.get(runId);
    if (!set) return;
    for (const listener of set) {
      listener(event);
    }
  }
}

const globalForManager = globalThis as unknown as {
  __aiRunManager?: RunManager;
};

export function getRunManager(): RunManager {
  if (!globalForManager.__aiRunManager) {
    globalForManager.__aiRunManager = new RunManager();
  }
  return globalForManager.__aiRunManager;
}
