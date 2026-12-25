import type { SandboxProvider } from '@ai/sandbox';
import { z } from 'zod';

export const ListFilesInputSchema = z.object({
  directory: z.string().default('.'),
  maxDepth: z.number().int().min(1).max(10).default(4),
});

export const ListFilesOutputSchema = z.object({
  ok: z.boolean(),
  files: z.array(z.string()),
  output: z.string(),
  error: z.string().optional(),
});

export type ListFilesInput = z.infer<typeof ListFilesInputSchema>;
export type ListFilesOutput = z.infer<typeof ListFilesOutputSchema>;

export async function listFilesTool(
  sandbox: SandboxProvider,
  rawInput: unknown,
): Promise<ListFilesOutput> {
  const input = ListFilesInputSchema.parse(rawInput);
  const cmd = `find ${shellQuote(input.directory)} -maxdepth ${input.maxDepth} -not -path '*/node_modules*' -not -path '*/.git*' -not -path '*/dist*' | sort`;
  const res = await sandbox.exec(cmd);

  if (res.exitCode !== 0) {
    const error = res.stderr.trim() || `find exited with code ${res.exitCode}`;
    return ListFilesOutputSchema.parse({
      ok: false,
      files: [],
      output: error,
      error,
    });
  }

  const files = res.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  return ListFilesOutputSchema.parse({
    ok: true,
    files,
    output: files.join('\n') || '(no files found)',
  });
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
