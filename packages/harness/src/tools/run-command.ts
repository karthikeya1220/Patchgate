import { DEFAULT_COMMAND_TIMEOUT_MS, type SandboxProvider } from '@ai/sandbox';
import { z } from 'zod';

export const TRUNCATE_HEAD_LINES = 50;
export const TRUNCATE_TAIL_LINES = 100;

export const RunCommandInputSchema = z.object({
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeoutMs: z
    .number()
    .int()
    .min(100)
    .max(DEFAULT_COMMAND_TIMEOUT_MS)
    .default(DEFAULT_COMMAND_TIMEOUT_MS),
});

export const RunCommandOutputSchema = z.object({
  ok: z.boolean(),
  exitCode: z.number().int(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
  output: z.string(),
  error: z.string().optional(),
});

export type RunCommandInput = z.infer<typeof RunCommandInputSchema>;
export type RunCommandOutput = z.infer<typeof RunCommandOutputSchema>;

/**
 * Truncates text to the first 50 and last 100 lines with a truncation marker.
 */
export function truncateOutput(
  text: string,
  headLines: number = TRUNCATE_HEAD_LINES,
  tailLines: number = TRUNCATE_TAIL_LINES,
): { text: string; truncated: boolean } {
  const normalized = text.endsWith('\n') ? text.slice(0, -1) : text;
  const lines = normalized.split('\n');
  const maxLines = headLines + tailLines;
  if (lines.length <= maxLines) {
    return { text, truncated: false };
  }
  const omitted = lines.length - maxLines;
  const head = lines.slice(0, headLines);
  const tail = lines.slice(lines.length - tailLines);
  const marker = `\n... [truncated ${omitted} lines — showing first ${headLines} and last ${tailLines} of ${lines.length} lines] ...\n`;
  return {
    text: `${head.join('\n')}${marker}${tail.join('\n')}${text.endsWith('\n') ? '\n' : ''}`,
    truncated: true,
  };
}

export async function runCommandTool(
  sandbox: SandboxProvider,
  rawInput: unknown,
): Promise<RunCommandOutput> {
  const input = RunCommandInputSchema.parse(rawInput);
  const res = await sandbox.exec(input.command, {
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
  });

  const combined = [
    res.stdout ? res.stdout : '',
    res.stderr ? (res.stdout ? `\n[stderr]\n${res.stderr}` : res.stderr) : '',
  ].join('');

  const { text, truncated } = truncateOutput(combined);
  const ok = res.exitCode === 0 && !res.timedOut;
  const error = ok
    ? undefined
    : res.timedOut
      ? `Command timed out after ${input.timeoutMs}ms`
      : `Command exited with code ${res.exitCode}`;

  return RunCommandOutputSchema.parse({
    ok,
    exitCode: res.exitCode,
    timedOut: res.timedOut,
    truncated,
    output: text || (ok ? '(no output)' : error ?? '(no output)'),
    ...(error ? { error } : {}),
  });
}
