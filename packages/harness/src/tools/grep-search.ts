import type { SandboxProvider } from '@ai/sandbox';
import { z } from 'zod';

export const GrepSearchInputSchema = z.object({
  query: z.string().min(1),
  directory: z.string().default('.'),
  caseSensitive: z.boolean().default(true),
  maxMatches: z.number().int().min(1).max(200).default(50),
});

export const GrepSearchOutputSchema = z.object({
  ok: z.boolean(),
  matches: z.array(z.string()),
  output: z.string(),
  error: z.string().optional(),
});

export type GrepSearchInput = z.infer<typeof GrepSearchInputSchema>;
export type GrepSearchOutput = z.infer<typeof GrepSearchOutputSchema>;

export async function grepSearchTool(
  sandbox: SandboxProvider,
  rawInput: unknown,
): Promise<GrepSearchOutput> {
  const input = GrepSearchInputSchema.parse(rawInput);
  const flags = input.caseSensitive ? '-rnF' : '-rniF';
  const cmd = `grep ${flags} --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist -- ${shellQuote(input.query)} ${shellQuote(input.directory)} | head -n ${input.maxMatches}`;
  const res = await sandbox.exec(cmd);

  // grep exit code 1 means "no matches found" — not an error when piped or standalone.
  const lines = res.stdout
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);

  if (res.exitCode !== 0 && res.exitCode !== 1 && lines.length === 0) {
    const error = res.stderr.trim() || `grep exited with code ${res.exitCode}`;
    return GrepSearchOutputSchema.parse({
      ok: false,
      matches: [],
      output: error,
      error,
    });
  }

  return GrepSearchOutputSchema.parse({
    ok: true,
    matches: lines,
    output: lines.length > 0 ? lines.join('\n') : '(no matches found)',
  });
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
