import { EventEmitter } from 'node:events';

export type RunnerState =
  | 'idle'
  | 'starting'
  | 'thinking'
  | 'executing_tool'
  | 'verifying'
  | 'resetting'
  | 'completed'
  | 'failed';

export type ToolName =
  | 'list_files'
  | 'read_file'
  | 'grep_search'
  | 'edit_file'
  | 'run_command'
  | 'finish_task';

export interface BaseStepEvent {
  runId: string;
  step: number;
  maxSteps: number;
  state: RunnerState;
  timestamp: string; // ISO-8601
}

export interface RunStartedEvent extends BaseStepEvent {
  type: 'run_started';
  repo: string;
  task: string;
  verifyCommand?: string;
}

export interface StateChangedEvent extends BaseStepEvent {
  type: 'state_changed';
  from: RunnerState;
  to: RunnerState;
}

export interface ToolCallSummary {
  id: string;
  name: ToolName;
  args: Record<string, unknown>;
}

export interface ModelResponseEvent extends BaseStepEvent {
  type: 'model_response';
  thought?: string;
  toolCalls: ToolCallSummary[];
  model?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
  };
}

export interface ToolStartedEvent extends BaseStepEvent {
  type: 'tool_started';
  toolCallId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
}

export interface ToolCompletedEvent extends BaseStepEvent {
  type: 'tool_completed';
  toolCallId: string;
  toolName: ToolName;
  ok: boolean;
  output: string;
  truncated?: boolean;
  durationMs: number;
  error?: string;
}

export interface DoomLoopDetectedEvent extends BaseStepEvent {
  type: 'doom_loop_detected';
  toolName: ToolName;
  consecutiveFailures: number;
  fingerprint: string;
  resetPrompt: string;
}

export interface VerificationStartedEvent extends BaseStepEvent {
  type: 'verification_started';
  command: string;
}

export interface VerificationCompletedEvent extends BaseStepEvent {
  type: 'verification_completed';
  command: string;
  passed: boolean;
  exitCode: number;
  output: string;
  durationMs: number;
}

export interface RunCompletedEvent extends BaseStepEvent {
  type: 'run_completed';
  summary: string;
  totalSteps: number;
  durationMs: number;
  totalTokens?: {
    input: number;
    output: number;
  };
  gitDiff?: {
    diff: string;
    changedFiles: string[];
  };
}

export interface RunFailedEvent extends BaseStepEvent {
  type: 'run_failed';
  reason: 'max_steps_exceeded' | 'sandbox_error' | 'model_error' | 'aborted';
  message: string;
  totalSteps: number;
  durationMs: number;
  totalTokens?: {
    input: number;
    output: number;
  };
}

export type StepEvent =
  | RunStartedEvent
  | StateChangedEvent
  | ModelResponseEvent
  | ToolStartedEvent
  | ToolCompletedEvent
  | DoomLoopDetectedEvent
  | VerificationStartedEvent
  | VerificationCompletedEvent
  | RunCompletedEvent
  | RunFailedEvent;

export interface StepEventMap {
  event: [event: StepEvent];
}

export class StepEventEmitter extends EventEmitter<StepEventMap> {
  emitEvent(event: StepEvent): boolean {
    return this.emit('event', event);
  }
}
