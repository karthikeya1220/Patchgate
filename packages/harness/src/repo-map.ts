import type { SandboxProvider } from '@ai/sandbox';

export const DEFAULT_REPO_MAP_MAX_ENTRIES = 150;

const IGNORED_DIRS = ['.git', 'node_modules', 'dist', '.next', 'coverage'] as const;

export interface RepoMapOptions {
  maxEntries?: number;
}

/**
 * Generates a compact, bounded repository map (up to 150 entries) plus
 * the `scripts` section from root package.json when present.
 */
export async function generateRepoMap(
  sandbox: SandboxProvider,
  options: RepoMapOptions = {},
): Promise<string> {
  const maxEntries = options.maxEntries ?? DEFAULT_REPO_MAP_MAX_ENTRIES;
  const pruneExpr = IGNORED_DIRS.map((dir) => `-name '${dir}'`).join(' -o ');
  const cmd = `find . \\( ${pruneExpr} \\) -prune -o -print | sort | head -n ${maxEntries + 1}`;

  const res = await sandbox.exec(cmd);
  const rawLines =
    res.exitCode === 0
      ? res.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && line !== '.')
      : [];

  const truncated = rawLines.length > maxEntries;
  const entries = rawLines.slice(0, maxEntries);

  const sections: string[] = [];
  if (entries.length > 0) {
    sections.push('### File Tree');
    sections.push(entries.join('\n'));
    if (truncated) {
      sections.push(`... (truncated at ${maxEntries} entries)`);
    }
  } else {
    sections.push('### File Tree');
    sections.push('(empty or unavailable)');
  }

  // Append root package.json scripts if available.
  try {
    const pkgRaw = await sandbox.readFile('package.json');
    const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, unknown> };
    if (pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)) {
      const scriptEntries = Object.entries(pkg.scripts).filter(
        ([, val]) => typeof val === 'string',
      );
      if (scriptEntries.length > 0) {
        sections.push('');
        sections.push('### Root package.json Scripts');
        for (const [name, script] of scriptEntries) {
          sections.push(`- ${name}: ${String(script)}`);
        }
      }
    }
  } catch {
    // Missing or unreadable package.json is fine for non-JS repositories.
  }

  return sections.join('\n');
}
