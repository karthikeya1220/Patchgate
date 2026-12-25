import { randomUUID } from 'node:crypto';
import { DEFAULT_COMMAND_TIMEOUT_MS, type SandboxProvider } from '@ai/sandbox';
import {
  DEFAULT_FULL_TOOL_OUTPUTS,
  compactMessages,
  type ChatMessage,
} from './context.js';
import {
  StepEventEmitter,
  type RunnerState,
  type StepEvent,
  type ToolName,
} from './events.js';
import { captureGitDiff, type GitDiffResult } from './git-publisher.js';
import type { LLMClient } from './llm.js';
import {
  buildDoomLoopPrompt,
  buildSystemPrompt,
  buildVerificationFailedPrompt,
} from './prompts.js';
import { generateRepoMap } from './repo-map.js';
import {
  TOOL_DEFINITIONS,
  dispatchSandboxTool,
  validateFinishTaskInput,
} from './tools/index.js';
import { runVerificationHook } from './verification.js';

export const HARD_MAX_STEPS = 20;
export const HARD_MAX_CONSECUTIVE_FAILURES = 3;
export const HARD_COMMAND_TIMEOUT_MS = DEFAULT_COMMAND_TIMEOUT_MS;

export interface AgentRunnerOptions {
  sandbox: SandboxProvider;
  llm: LLMClient;
  repo: string;
  task: string;
  verifyCommand?: string;
  maxSteps?: number;
  maxConsecutiveFailures?: number;
  commandTimeoutMs?: number;
  keepFullToolOutputs?: number;
  runId?: string;
  emitter?: StepEventEmitter;
  onBeforeDestroy?: (ctx: {
    runId: string;
    summary: string;
    changedFiles: string[];
    verifyCommand?: string;
    verifyPassed?: boolean;
    totalTokens?: { input: number; output: number };
  }) => Promise<void>;
}

export interface AgentRunResult {
  runId: string;
  status: 'completed' | 'failed';
  summary: string;
  totalSteps: number;
  durationMs: number;
  totalTokens?: {
    input: number;
    output: number;
  };
  gitDiff?: GitDiffResult;
}

export class AgentRunner {
  readonly emitter: StepEventEmitter;

  private readonly sandbox: SandboxProvider;
  private readonly llm: LLMClient;
  private readonly repo: string;
  private readonly task: string;
  private readonly verifyCommand?: string;
  private readonly maxSteps: number;
  private readonly maxConsecutiveFailures: number;
  private readonly commandTimeoutMs: number;
  private readonly keepFullToolOutputs: number;
  private readonly runId: string;
  private readonly onBeforeDestroy?: AgentRunnerOptions['onBeforeDestroy'];

  private state: RunnerState = 'idle';
  private step = 0;
  private totalInputTokens = 0;
  private totalOutputTokens = 0;
  private sawTokens = false;

  private lastFailureFingerprint: string | null = null;
  private consecutiveFailures = 0;
  private lastVerificationExitCode: number | null = null;

  constructor(options: AgentRunnerOptions) {
    this.sandbox = options.sandbox;
    this.llm = options.llm;
    this.repo = options.repo;
    this.task = options.task;
    this.verifyCommand = options.verifyCommand;
    this.maxSteps = Math.min(options.maxSteps ?? HARD_MAX_STEPS, HARD_MAX_STEPS);
    this.maxConsecutiveFailures = Math.min(
      options.maxConsecutiveFailures ?? HARD_MAX_CONSECUTIVE_FAILURES,
      HARD_MAX_CONSECUTIVE_FAILURES,
    );
    this.commandTimeoutMs = Math.min(
      options.commandTimeoutMs ?? HARD_COMMAND_TIMEOUT_MS,
      HARD_COMMAND_TIMEOUT_MS,
    );
    this.keepFullToolOutputs =
      options.keepFullToolOutputs ?? DEFAULT_FULL_TOOL_OUTPUTS;
    this.runId = options.runId ?? randomUUID();
    this.emitter = options.emitter ?? new StepEventEmitter();
    this.onBeforeDestroy = options.onBeforeDestroy;
  }

  private baseEvent() {
    return {
      runId: this.runId,
      step: this.step,
      maxSteps: this.maxSteps,
      state: this.state,
      timestamp: new Date().toISOString(),
    };
  }

  private emit(event: StepEvent): void {
    this.emitter.emitEvent(event);
  }

  private transition(next: RunnerState): void {
    const from = this.state;
    if (from === next) return;
    this.state = next;
    this.emit({
      ...this.baseEvent(),
      type: 'state_changed',
      from,
      to: next,
    });
  }

  private tokenSummary(): { input: number; output: number } | undefined {
    if (!this.sawTokens) return undefined;
    return { input: this.totalInputTokens, output: this.totalOutputTokens };
  }

  private computeFingerprint(
    toolName: ToolName,
    args: Record<string, unknown>,
    error: string,
  ): string {
    return `${toolName}|${stableStringify(args)}|${error.trim()}`;
  }

  async run(signal?: AbortSignal): Promise<AgentRunResult> {
    const startedAt = Date.now();
    const messages: ChatMessage[] = [];

    const failAborted = (): AgentRunResult => {
      const message = 'Run aborted by caller.';
      this.transition('failed');
      const totalTokens = this.tokenSummary();
      this.emit({
        ...this.baseEvent(),
        type: 'run_failed',
        reason: 'aborted',
        message,
        totalSteps: this.step,
        durationMs: Date.now() - startedAt,
        ...(totalTokens ? { totalTokens } : {}),
      });
      return {
        runId: this.runId,
        status: 'failed',
        summary: message,
        totalSteps: this.step,
        durationMs: Date.now() - startedAt,
        ...(totalTokens ? { totalTokens } : {}),
      };
    };

    this.transition('starting');
    this.emit({
      ...this.baseEvent(),
      type: 'run_started',
      repo: this.repo,
      task: this.task,
      ...(this.verifyCommand ? { verifyCommand: this.verifyCommand } : {}),
    });

    try {
      await this.sandbox.start({
        repo: this.repo,
        commandTimeoutMs: this.commandTimeoutMs,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.transition('failed');
      const totalTokens = this.tokenSummary();
      this.emit({
        ...this.baseEvent(),
        type: 'run_failed',
        reason: 'sandbox_error',
        message,
        totalSteps: this.step,
        durationMs: Date.now() - startedAt,
        ...(totalTokens ? { totalTokens } : {}),
      });
      return {
        runId: this.runId,
        status: 'failed',
        summary: message,
        totalSteps: this.step,
        durationMs: Date.now() - startedAt,
        ...(totalTokens ? { totalTokens } : {}),
      };
    }

    try {
      const repoMap = await generateRepoMap(this.sandbox);
      messages.push(
        { role: 'system', content: buildSystemPrompt(repoMap, this.verifyCommand) },
        {
          role: 'user',
          content: this.verifyCommand
            ? `Task: ${this.task}\nVerification command: ${this.verifyCommand}`
            : `Task: ${this.task}`,
        },
      );

      while (this.step < this.maxSteps) {
        if (signal?.aborted) {
          return failAborted();
        }
        this.step += 1;
        this.transition('thinking');

        const compacted = compactMessages(messages, this.keepFullToolOutputs);
        let response;
        try {
          response = await this.llm.complete(compacted, TOOL_DEFINITIONS);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.transition('failed');
          const totalTokens = this.tokenSummary();
          this.emit({
            ...this.baseEvent(),
            type: 'run_failed',
            reason: 'model_error',
            message,
            totalSteps: this.step,
            durationMs: Date.now() - startedAt,
            ...(totalTokens ? { totalTokens } : {}),
          });
          return {
            runId: this.runId,
            status: 'failed',
            summary: message,
            totalSteps: this.step,
            durationMs: Date.now() - startedAt,
            ...(totalTokens ? { totalTokens } : {}),
          };
        }

        if (response.usage) {
          this.sawTokens = true;
          this.totalInputTokens += response.usage.inputTokens;
          this.totalOutputTokens += response.usage.outputTokens;
        }

        this.emit({
          ...this.baseEvent(),
          type: 'model_response',
          ...(response.thought !== undefined ? { thought: response.thought } : {}),
          toolCalls: response.toolCalls.map((tc) => ({
            id: tc.id,
            name: tc.name,
            args: tc.args,
          })),
          ...(response.model ? { model: response.model } : {}),
          ...(response.usage ? { usage: response.usage } : {}),
        });

        messages.push({
          role: 'assistant',
          content: response.thought ?? '',
          ...(response.toolCalls.length > 0
            ? { toolCalls: response.toolCalls }
            : {}),
        });

        if (response.toolCalls.length === 0) {
          messages.push({
            role: 'user',
            content:
              'Please call one of the available tools to make progress or call finish_task when done.',
          });
          continue;
        }

        for (const call of response.toolCalls) {
          if (signal?.aborted) {
            return failAborted();
          }
          this.transition('executing_tool');
          this.emit({
            ...this.baseEvent(),
            type: 'tool_started',
            toolCallId: call.id,
            toolName: call.name,
            args: call.args,
          });

          const toolStartedAt = Date.now();

          if (call.name === 'finish_task') {
            let summary: string;
            try {
              const parsed = validateFinishTaskInput(call.args);
              summary = parsed.summary;
            } catch (err) {
              const error = err instanceof Error ? err.message : String(err);
              const durationMs = Date.now() - toolStartedAt;
              this.emit({
                ...this.baseEvent(),
                type: 'tool_completed',
                toolCallId: call.id,
                toolName: 'finish_task',
                ok: false,
                output: error,
                durationMs,
                error,
              });
              messages.push({
                role: 'tool',
                toolCallId: call.id,
                toolName: 'finish_task',
                content: error,
                ok: false,
              });
              this.recordFailure('finish_task', call.args, error, messages);
              continue;
            }

            if (this.verifyCommand) {
              this.transition('verifying');
              this.emit({
                ...this.baseEvent(),
                type: 'verification_started',
                command: this.verifyCommand,
              });

              const verification = await runVerificationHook(
                this.sandbox,
                this.verifyCommand,
                this.commandTimeoutMs,
              );
              this.lastVerificationExitCode = verification.exitCode;

              this.emit({
                ...this.baseEvent(),
                type: 'verification_completed',
                command: verification.command,
                passed: verification.passed,
                exitCode: verification.exitCode,
                output: verification.output,
                durationMs: verification.durationMs,
              });

              if (!verification.passed || verification.exitCode !== 0) {
                const error = `finish_task rejected: verification command "${verification.command}" exited with code ${verification.exitCode}.`;
                const toolOutput = buildVerificationFailedPrompt(
                  verification.command,
                  verification.exitCode,
                  verification.output,
                );
                const durationMs = Date.now() - toolStartedAt;
                this.emit({
                  ...this.baseEvent(),
                  type: 'tool_completed',
                  toolCallId: call.id,
                  toolName: 'finish_task',
                  ok: false,
                  output: toolOutput,
                  durationMs,
                  error,
                });
                messages.push({
                  role: 'tool',
                  toolCallId: call.id,
                  toolName: 'finish_task',
                  content: toolOutput,
                  ok: false,
                });
                this.recordFailure('finish_task', call.args, error, messages);
                continue;
              }
            } else if (this.lastVerificationExitCode !== null && this.lastVerificationExitCode !== 0) {
              const error = `finish_task rejected: latest verification exited with code ${this.lastVerificationExitCode}.`;
              const durationMs = Date.now() - toolStartedAt;
              this.emit({
                ...this.baseEvent(),
                type: 'tool_completed',
                toolCallId: call.id,
                toolName: 'finish_task',
                ok: false,
                output: error,
                durationMs,
                error,
              });
              messages.push({
                role: 'tool',
                toolCallId: call.id,
                toolName: 'finish_task',
                content: error,
                ok: false,
              });
              continue;
            }

            const gitDiff = await captureGitDiff(this.sandbox);
            const durationMs = Date.now() - toolStartedAt;
            this.emit({
              ...this.baseEvent(),
              type: 'tool_completed',
              toolCallId: call.id,
              toolName: 'finish_task',
              ok: true,
              output: summary,
              durationMs,
            });

            this.transition('completed');
            const totalTokens = this.tokenSummary();
            this.emit({
              ...this.baseEvent(),
              type: 'run_completed',
              summary,
              totalSteps: this.step,
              durationMs: Date.now() - startedAt,
              ...(totalTokens ? { totalTokens } : {}),
              gitDiff,
            });

            if (this.onBeforeDestroy) {
              await this.onBeforeDestroy({
                runId: this.runId,
                summary,
                changedFiles: gitDiff.changedFiles,
                verifyCommand: this.verifyCommand,
                verifyPassed:
                  this.verifyCommand !== undefined
                    ? this.lastVerificationExitCode === 0
                    : undefined,
                totalTokens,
              });
            }

            return {
              runId: this.runId,
              status: 'completed',
              summary,
              totalSteps: this.step,
              durationMs: Date.now() - startedAt,
              ...(totalTokens ? { totalTokens } : {}),
              gitDiff,
            };
          }

          let result;
          try {
            result = await dispatchSandboxTool(this.sandbox, call.name, call.args);
          } catch (err) {
            const error = err instanceof Error ? err.message : String(err);
            result = { ok: false, output: error, error };
          }

          const durationMs = Date.now() - toolStartedAt;
          this.emit({
            ...this.baseEvent(),
            type: 'tool_completed',
            toolCallId: call.id,
            toolName: call.name,
            ok: result.ok,
            output: result.output,
            ...(result.truncated !== undefined ? { truncated: result.truncated } : {}),
            durationMs,
            ...(result.error ? { error: result.error } : {}),
          });

          messages.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: result.output,
            ok: result.ok,
          });

          if (result.ok) {
            this.lastFailureFingerprint = null;
            this.consecutiveFailures = 0;
          } else {
            this.recordFailure(
              call.name,
              call.args,
              result.error ?? result.output,
              messages,
            );
          }
        }
      }

      const message = `Exceeded maximum step budget (${this.maxSteps}).`;
      this.transition('failed');
      const totalTokens = this.tokenSummary();
      this.emit({
        ...this.baseEvent(),
        type: 'run_failed',
        reason: 'max_steps_exceeded',
        message,
        totalSteps: this.step,
        durationMs: Date.now() - startedAt,
        ...(totalTokens ? { totalTokens } : {}),
      });
      return {
        runId: this.runId,
        status: 'failed',
        summary: message,
        totalSteps: this.step,
        durationMs: Date.now() - startedAt,
        ...(totalTokens ? { totalTokens } : {}),
      };
    } finally {
      await this.sandbox.destroy();
    }
  }

  private recordFailure(
    toolName: ToolName,
    args: Record<string, unknown>,
    error: string,
    messages: ChatMessage[],
  ): void {
    const fingerprint = this.computeFingerprint(toolName, args, error);
    if (this.lastFailureFingerprint === fingerprint) {
      this.consecutiveFailures += 1;
    } else {
      this.lastFailureFingerprint = fingerprint;
      this.consecutiveFailures = 1;
    }

    if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
      const resetPrompt = buildDoomLoopPrompt(toolName, error);
      this.transition('resetting');
      this.emit({
        ...this.baseEvent(),
        type: 'doom_loop_detected',
        toolName,
        consecutiveFailures: this.consecutiveFailures,
        fingerprint,
        resetPrompt,
      });
      messages.push({ role: 'user', content: resetPrompt });
      this.lastFailureFingerprint = null;
      this.consecutiveFailures = 0;
    }
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}
