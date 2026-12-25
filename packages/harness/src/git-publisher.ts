import type { SandboxProvider } from '@ai/sandbox';
import { z } from 'zod';

export const GitDiffResultSchema = z.object({
  diff: z.string(),
  changedFiles: z.array(z.string()),
});

export type GitDiffResult = z.infer<typeof GitDiffResultSchema>;

/**
 * Runs `git status --short` and `git diff` inside the sandbox to capture
 * all changes after verification passes.
 */
export async function captureGitDiff(
  sandbox: SandboxProvider,
): Promise<GitDiffResult> {
  const statusRes = await sandbox.exec('git status --short');
  if (statusRes.exitCode !== 0) {
    return GitDiffResultSchema.parse({ diff: '', changedFiles: [] });
  }

  const changedFiles = statusRes.stdout
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .map((line) => {
      // Porcelain v1 format: "XY path" or "XY old -> new"
      const body = line.length > 3 ? line.slice(3).trim() : line.trim();
      const arrowIdx = body.lastIndexOf(' -> ');
      return arrowIdx >= 0 ? body.slice(arrowIdx + 4) : body;
    });

  // Mark untracked files with intent-to-add so `git diff` includes newly created files.
  await sandbox.exec('git add -N .');
  const diffRes = await sandbox.exec('git diff');
  const diff = diffRes.exitCode === 0 ? diffRes.stdout : '';

  return GitDiffResultSchema.parse({ diff, changedFiles });
}

export interface GitHubRepoSlug {
  owner: string;
  repo: string;
}

export function parseGitHubRemote(remoteUrl: string): GitHubRepoSlug | null {
  const trimmed = remoteUrl.trim();
  const match =
    trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/) ??
    trimmed.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!match || !match[1] || !match[2]) {
    return null;
  }
  return { owner: match[1], repo: match[2] };
}

export interface PublishPullRequestOptions {
  sandbox: SandboxProvider;
  runId: string;
  task: string;
  summary: string;
  changedFiles: string[];
  verifyCommand?: string;
  verifyPassed?: boolean;
  totalTokens?: { input: number; output: number };
  baseBranch?: string;
  githubToken?: string;
  fetchImpl?: typeof fetch;
  apiBaseUrl?: string;
}

export interface PublishPullRequestResult {
  branch: string;
  prNumber: number;
  prUrl: string;
}

export function buildPullRequestBody(options: {
  task: string;
  summary: string;
  changedFiles: string[];
  verifyCommand?: string;
  verifyPassed?: boolean;
  totalTokens?: { input: number; output: number };
}): string {
  const filesList =
    options.changedFiles.length > 0
      ? options.changedFiles.map((f) => `- \`${f}\``).join('\n')
      : '- (none)';
  const verifyLine = options.verifyCommand
    ? `\`${options.verifyCommand}\` — ${options.verifyPassed ? 'PASS' : 'FAIL'}`
    : 'Not configured';
  const tokenLine = options.totalTokens
    ? `${options.totalTokens.input} input / ${options.totalTokens.output} output`
    : 'N/A';

  return [
    '## Task',
    options.task,
    '',
    '## Summary',
    options.summary,
    '',
    '## Changed Files',
    filesList,
    '',
    '## Verification',
    verifyLine,
    '',
    '## Token Usage',
    tokenLine,
  ].join('\n');
}

export async function publishPullRequest(
  options: PublishPullRequestOptions,
): Promise<PublishPullRequestResult> {
  const token = options.githubToken ?? process.env['GITHUB_TOKEN'];
  if (!token) {
    throw new Error('Missing GITHUB_TOKEN environment variable required for --open-pr.');
  }

  const branch = `ai/run-${options.runId}`;
  const baseBranch = options.baseBranch ?? 'main';
  const fetchFn = options.fetchImpl ?? fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');

  const remoteRes = await options.sandbox.exec('git remote get-url origin');
  if (remoteRes.exitCode !== 0) {
    throw new Error(`Failed to resolve git origin remote: ${remoteRes.stderr || remoteRes.stdout}`);
  }
  const slug = parseGitHubRemote(remoteRes.stdout);
  if (!slug) {
    throw new Error(`Origin remote is not a GitHub URL: ${remoteRes.stdout.trim()}`);
  }

  const checkoutRes = await options.sandbox.exec(`git checkout -B ${shellQuote(branch)}`);
  if (checkoutRes.exitCode !== 0) {
    throw new Error(`Failed to create branch ${branch}: ${checkoutRes.stderr || checkoutRes.stdout}`);
  }

  const addRes = await options.sandbox.exec('git add -A');
  if (addRes.exitCode !== 0) {
    throw new Error(`Failed to stage changes: ${addRes.stderr || addRes.stdout}`);
  }

  const commitMsg = summarizeCommitMessage(options.task, options.summary);
  const commitRes = await options.sandbox.exec(`git commit -m ${shellQuote(commitMsg)}`);
  if (commitRes.exitCode !== 0) {
    throw new Error(`Failed to commit changes: ${commitRes.stderr || commitRes.stdout}`);
  }

  const pushRes = await options.sandbox.exec(`git push -u origin ${shellQuote(branch)}`);
  if (pushRes.exitCode !== 0) {
    throw new Error(`Failed to push branch ${branch}: ${pushRes.stderr || pushRes.stdout}`);
  }

  const body = buildPullRequestBody({
    task: options.task,
    summary: options.summary,
    changedFiles: options.changedFiles,
    verifyCommand: options.verifyCommand,
    verifyPassed: options.verifyPassed,
    totalTokens: options.totalTokens,
  });

  const prRes = await fetchFn(`${apiBaseUrl}/repos/${slug.owner}/${slug.repo}/pulls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({
      title: commitMsg,
      head: branch,
      base: baseBranch,
      body,
    }),
  });

  if (!prRes.ok) {
    const errText = await prRes.text();
    throw new Error(`GitHub PR creation failed (${prRes.status}): ${errText}`);
  }

  const prData = (await prRes.json()) as { number?: number; html_url?: string };
  if (typeof prData.number !== 'number' || typeof prData.html_url !== 'string') {
    throw new Error('GitHub API returned an unexpected PR response payload.');
  }

  return {
    branch,
    prNumber: prData.number,
    prUrl: prData.html_url,
  };
}

function summarizeCommitMessage(task: string, summary: string): string {
  const source = (summary || task).split('\n')[0]?.trim() || 'Apply AI changes';
  const clipped = source.length > 72 ? `${source.slice(0, 69)}...` : source;
  return `ai: ${clipped}`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
