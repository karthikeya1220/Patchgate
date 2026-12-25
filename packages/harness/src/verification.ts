import { DEFAULT_COMMAND_TIMEOUT_MS, type SandboxProvider } from '@ai/sandbox';
import { z } from 'zod';

export const VerificationResultSchema = z.object({
  command: z.string(),
  passed: z.boolean(),
  exitCode: z.number().int(),
  output: z.string(),
  durationMs: z.number().nonnegative(),
});

export type VerificationResult = z.infer<typeof VerificationResultSchema>;

export async function runVerificationHook(
  sandbox: SandboxProvider,
  command: string,
  timeoutMs: number = DEFAULT_COMMAND_TIMEOUT_MS,
): Promise<VerificationResult> {
  const res = await sandbox.exec(command, { timeoutMs });
  const combined = [res.stdout, res.stderr].filter(Boolean).join('\n');
  return VerificationResultSchema.parse({
    command,
    passed: res.exitCode === 0 && !res.timedOut,
    exitCode: res.exitCode,
    output: combined,
    durationMs: res.durationMs,
  });
}
