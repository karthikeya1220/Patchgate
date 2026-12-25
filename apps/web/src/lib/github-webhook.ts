import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Verifies a GitHub webhook X-Hub-Signature-256 header using timingSafeEqual.
 */
export function verifyGitHubSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expectedHex = createHmac('sha256', secret)
    .update(rawBody, 'utf8')
    .digest('hex');
  const receivedHex = signatureHeader.slice('sha256='.length);

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const receivedBuf = Buffer.from(receivedHex, 'hex');

  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, receivedBuf);
}

export interface ParsedWebhookRunRequest {
  repo: string;
  task: string;
  source: 'issues.labeled' | 'workflow_run.completed';
}

interface GitHubIssuesPayload {
  action?: string;
  label?: { name?: string };
  issue?: { number?: number; title?: string; body?: string | null };
  repository?: { clone_url?: string; full_name?: string };
}

interface GitHubWorkflowRunPayload {
  action?: string;
  workflow_run?: {
    conclusion?: string | null;
    name?: string;
    head_branch?: string;
    html_url?: string;
    run_number?: number;
  };
  repository?: { clone_url?: string; full_name?: string };
}

export function parseGitHubWebhookEvent(
  eventName: string | null,
  payload: unknown,
): ParsedWebhookRunRequest | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  if (eventName === 'issues') {
    const p = payload as GitHubIssuesPayload;
    if (p.action !== 'labeled' || p.label?.name !== 'ai-fix') {
      return null;
    }
    const repo = p.repository?.clone_url;
    const title = p.issue?.title?.trim();
    if (!repo || !title) {
      return null;
    }
    const body = p.issue?.body?.trim() ?? '';
    const issueRef = p.issue?.number ? `Issue #${p.issue.number}` : 'Issue';
    return {
      repo,
      task: body ? `${issueRef}: ${title}\n\n${body}` : `${issueRef}: ${title}`,
      source: 'issues.labeled',
    };
  }

  if (eventName === 'workflow_run') {
    const p = payload as GitHubWorkflowRunPayload;
    if (p.action !== 'completed' || p.workflow_run?.conclusion !== 'failure') {
      return null;
    }
    const repo = p.repository?.clone_url;
    if (!repo) {
      return null;
    }
    const wfName = p.workflow_run?.name ?? 'CI workflow';
    const branch = p.workflow_run?.head_branch ?? 'unknown';
    const runUrl = p.workflow_run?.html_url ?? '';
    const taskLines = [
      `Investigate and fix the failed GitHub Actions workflow "${wfName}" on branch "${branch}".`,
    ];
    if (runUrl) {
      taskLines.push(`Workflow run: ${runUrl}`);
    }
    return {
      repo,
      task: taskLines.join('\n'),
      source: 'workflow_run.completed',
    };
  }

  return null;
}
