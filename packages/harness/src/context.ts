import type { ToolName } from './events.js';

export interface LLMToolCall {
  id: string;
  name: ToolName;
  args: Record<string, unknown>;
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: LLMToolCall[] }
  | { role: 'tool'; toolCallId: string; toolName: ToolName; content: string; ok: boolean };

export const DEFAULT_FULL_TOOL_OUTPUTS = 5;

/**
 * Compresses a tool output string into a single concise line.
 */
export function summarizeToolOutput(toolName: ToolName, content: string, ok: boolean): string {
  const status = ok ? 'ok' : 'error';
  const lines = content.split('\n');
  const firstNonEmpty = lines.find((line) => line.trim().length > 0)?.trim() ?? '(empty)';
  const clipped =
    firstNonEmpty.length > 100 ? `${firstNonEmpty.slice(0, 97)}...` : firstNonEmpty;
  return `[compacted ${toolName} (${status}, ${lines.length} lines, ${content.length} chars)] ${clipped}`;
}

/**
 * Rolling context compaction: keeps the most recent `keepFullCount` tool outputs
 * in full and compresses older tool outputs into 1-line summaries.
 * Returns a new array without mutating the input messages.
 */
export function compactMessages(
  messages: readonly ChatMessage[],
  keepFullCount: number = DEFAULT_FULL_TOOL_OUTPUTS,
): ChatMessage[] {
  const toolIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg && msg.role === 'tool') {
      toolIndices.push(i);
    }
  }

  if (toolIndices.length <= keepFullCount) {
    return [...messages];
  }

  const keepStart = toolIndices.length - keepFullCount;
  const compactSet = new Set(toolIndices.slice(0, keepStart));

  return messages.map((msg, idx) => {
    if (msg.role === 'tool' && compactSet.has(idx)) {
      if (msg.content.startsWith('[compacted ')) {
        return msg;
      }
      return {
        ...msg,
        content: summarizeToolOutput(msg.toolName, msg.content, msg.ok),
      };
    }
    return msg;
  });
}
