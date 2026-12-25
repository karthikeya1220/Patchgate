import type { SandboxProvider } from '@ai/sandbox';
import { z } from 'zod';

export const EditFileInputSchema = z.object({
  path: z.string().min(1),
  search: z.string().min(1),
  replace: z.string(),
});

export const EditFileOutputSchema = z.object({
  ok: z.boolean(),
  path: z.string(),
  output: z.string(),
  error: z.string().optional(),
});

export type EditFileInput = z.infer<typeof EditFileInputSchema>;
export type EditFileOutput = z.infer<typeof EditFileOutputSchema>;

export async function editFileTool(
  sandbox: SandboxProvider,
  rawInput: unknown,
): Promise<EditFileOutput> {
  const input = EditFileInputSchema.parse(rawInput);

  try {
    const original = await sandbox.readFile(input.path);
    const firstIdx = original.indexOf(input.search);
    if (firstIdx === -1) {
      const error = `Search block not found in ${input.path}. Make sure the text matches verbatim including whitespace.`;
      return EditFileOutputSchema.parse({
        ok: false,
        path: input.path,
        output: error,
        error,
      });
    }

    const secondIdx = original.indexOf(input.search, firstIdx + 1);
    if (secondIdx !== -1) {
      const error = `Search block appears multiple times in ${input.path}. Include more surrounding context to make it unique.`;
      return EditFileOutputSchema.parse({
        ok: false,
        path: input.path,
        output: error,
        error,
      });
    }

    const updated =
      original.slice(0, firstIdx) +
      input.replace +
      original.slice(firstIdx + input.search.length);

    await sandbox.writeFile(input.path, updated);
    return EditFileOutputSchema.parse({
      ok: true,
      path: input.path,
      output: `Successfully edited ${input.path}.`,
    });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return EditFileOutputSchema.parse({
      ok: false,
      path: input.path,
      output: error,
      error,
    });
  }
}
