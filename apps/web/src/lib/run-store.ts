import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunnerState, StepEvent, TriageDecision } from '@ai/harness';

export interface RunMetadata {
  runId: string;
  repo: string;
  task: string;
  verifyCommand?: string;
  sandbox: 'docker' | 'local' | 'e2b';
  mock: boolean;
  openPr: boolean;
  status: RunnerState;
  step: number;
  maxSteps: number;
  createdAt: string;
  updatedAt: string;
  durationMs?: number;
  summary?: string;
  totalTokens?: {
    input: number;
    output: number;
  };
  gitDiff?: {
    diff: string;
    changedFiles: string[];
  };
  triageDecision?: TriageDecision;
  triageReasons?: string[];
  approved?: boolean;
  approvedAt?: string;
  prUrl?: string;
}

export interface CreateRunInput {
  runId: string;
  repo: string;
  task: string;
  verifyCommand?: string;
  sandbox: 'docker' | 'local' | 'e2b';
  mock: boolean;
  openPr: boolean;
  maxSteps: number;
}

export interface RunStore {
  createRun(input: CreateRunInput): Promise<RunMetadata>;
  appendEvent(runId: string, event: StepEvent): Promise<void>;
  getRun(runId: string): Promise<RunMetadata | null>;
  listRuns(): Promise<RunMetadata[]>;
  getEvents(runId: string): Promise<StepEvent[]>;
  updateMetadata(runId: string, patch: Partial<RunMetadata>): Promise<RunMetadata | null>;
}

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), '.data', 'runs');

export class FileRunStore implements RunStore {
  private readonly baseDir: string;
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(baseDir: string = DEFAULT_DATA_DIR) {
    this.baseDir = baseDir;
  }

  private runDir(runId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(runId)) {
      throw new Error(`Invalid runId: ${runId}`);
    }
    return path.join(this.baseDir, runId);
  }

  private metaPath(runId: string): string {
    return path.join(this.runDir(runId), 'meta.json');
  }

  private eventsPath(runId: string): string {
    return path.join(this.runDir(runId), 'events.jsonl');
  }

  private enqueue(runId: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.writeQueues.get(runId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.writeQueues.set(runId, next);
    next.finally(() => {
      if (this.writeQueues.get(runId) === next) {
        this.writeQueues.delete(runId);
      }
    });
    return next;
  }

  async createRun(input: CreateRunInput): Promise<RunMetadata> {
    const now = new Date().toISOString();
    const meta: RunMetadata = {
      runId: input.runId,
      repo: input.repo,
      task: input.task,
      ...(input.verifyCommand ? { verifyCommand: input.verifyCommand } : {}),
      sandbox: input.sandbox,
      mock: input.mock,
      openPr: input.openPr,
      status: 'idle',
      step: 0,
      maxSteps: input.maxSteps,
      createdAt: now,
      updatedAt: now,
    };

    await mkdir(this.runDir(input.runId), { recursive: true });
    await writeFile(this.metaPath(input.runId), JSON.stringify(meta, null, 2), 'utf8');
    await writeFile(this.eventsPath(input.runId), '', 'utf8');
    return meta;
  }

  async appendEvent(runId: string, event: StepEvent): Promise<void> {
    return this.enqueue(runId, async () => {
      await mkdir(this.runDir(runId), { recursive: true });
      await appendFile(this.eventsPath(runId), `${JSON.stringify(event)}\n`, 'utf8');

      const existing = await this.readMetaUnsafe(runId);
      if (!existing) return;

      const updated: RunMetadata = {
        ...existing,
        status: event.state,
        step: event.step,
        maxSteps: event.maxSteps,
        updatedAt: event.timestamp,
      };

      if (event.type === 'model_response' && event.usage) {
        const prevIn = existing.totalTokens?.input ?? 0;
        const prevOut = existing.totalTokens?.output ?? 0;
        updated.totalTokens = {
          input: prevIn + event.usage.inputTokens,
          output: prevOut + event.usage.outputTokens,
        };
      } else if (event.type === 'run_completed') {
        updated.status = 'completed';
        updated.durationMs = event.durationMs;
        updated.summary = event.summary;
        if (event.totalTokens) updated.totalTokens = event.totalTokens;
        if (event.gitDiff) updated.gitDiff = event.gitDiff;
      } else if (event.type === 'run_failed') {
        updated.status = 'failed';
        updated.durationMs = event.durationMs;
        updated.summary = event.message;
        if (event.totalTokens) updated.totalTokens = event.totalTokens;
      }

      await writeFile(this.metaPath(runId), JSON.stringify(updated, null, 2), 'utf8');
    });
  }

  async updateMetadata(
    runId: string,
    patch: Partial<RunMetadata>,
  ): Promise<RunMetadata | null> {
    let result: RunMetadata | null = null;
    await this.enqueue(runId, async () => {
      const existing = await this.readMetaUnsafe(runId);
      if (!existing) return;
      result = {
        ...existing,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      await writeFile(this.metaPath(runId), JSON.stringify(result, null, 2), 'utf8');
    });
    return result;
  }

  private async readMetaUnsafe(runId: string): Promise<RunMetadata | null> {
    try {
      const raw = await readFile(this.metaPath(runId), 'utf8');
      return JSON.parse(raw) as RunMetadata;
    } catch {
      return null;
    }
  }

  async getRun(runId: string): Promise<RunMetadata | null> {
    return this.readMetaUnsafe(runId);
  }

  async listRuns(): Promise<RunMetadata[]> {
    let entries: string[];
    try {
      entries = await readdir(this.baseDir);
    } catch {
      return [];
    }

    const runs: RunMetadata[] = [];
    for (const entry of entries) {
      if (!/^[a-zA-Z0-9_-]+$/.test(entry)) continue;
      const meta = await this.readMetaUnsafe(entry);
      if (meta) runs.push(meta);
    }

    return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getEvents(runId: string): Promise<StepEvent[]> {
    try {
      const raw = await readFile(this.eventsPath(runId), 'utf8');
      return raw
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as StepEvent);
    } catch {
      return [];
    }
  }
}
