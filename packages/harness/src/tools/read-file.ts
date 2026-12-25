import type { SandboxProvider } from '@ai/sandbox';
import { z } from 'zod';

export const ReadFileInputSchema = z.object({
  path: z.string().min(1),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

export const ReadFileOutputSchema = z.object({
  ok: z.boolean(),
  path: z.string(),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(0),
  totalLines: z.number().int().min(0),
  output: z.string(),
  error: z.string().optional(),
});

export type ReadFileInput = z.infer<typeof ReadFileInputSchema>;
export type ReadFileOutput = z.infer<typeof ReadFileOutputSchema>;

export async function readFileTool(
  sandbox: SandboxProvider,
  rawInput: unknown,
): Promise<ReadFileOutput> {
  const input = ReadFileInputSchema.parse(rawInput);

  try {
    const content = await sandbox.readFile(input.path);
    const lines = content.split('\n');
    const totalLines = lines.length;
    const startLine = input.startLine ?? 1;
    const endLine = Math.min(input.endLine ?? totalLines, totalLines);

    if (startLine > totalLines && totalLines > 0) {
      const error = `startLine (${startLine}) exceeds totalLines (${totalLines}) in ${input.path}`;
      return ReadFileOutputSchema.parse({
        ok: false,
        path: input.path,
        startLine,
        endLine: totalLines,
        totalLines,
        output: error,
        error,
      });
    }

    if (input.endLine !== undefined && input.endLine < startLine) {
      const error = `endLine (${input.endLine}) must be >= startLine (${startLine})`;
      return ReadFileOutputSchema.parse({
        ok: false,
        path: input.path,
        startLine,
        endLine: input.endLine,
        totalLines,
        output: error,
        error,
      });
    }

    const slice = lines.slice(startLine - 1, endLine);
    const numbered = slice
      .map((line, idx) => `${startLine + idx}: ${line}`)
      .join('\n');

    return ReadFileOutputSchema.parse({
      ok: true,
      path: input.path,
      startLine,
      endLine,
      totalLines,
      output: numbered,
    });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return ReadFileOutputSchema.parse({
      ok: false,
      path: input.path,
      startLine: input.startLine ?? 1,
      endLine: input.endLine ?? 0,
      totalLines: 0,
      output: error,
      error,
    });
  }
}
