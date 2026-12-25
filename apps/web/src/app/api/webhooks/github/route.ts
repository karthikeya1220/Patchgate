import { NextResponse } from 'next/server';
import {
  parseGitHubWebhookEvent,
  verifyGitHubSignature,
} from '@/lib/github-webhook';
import { getRunManager } from '@/lib/run-manager';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rawBody = await request.text();
  const secret = process.env['GITHUB_WEBHOOK_SECRET'];
  const signature = request.headers.get('x-hub-signature-256');

  if (secret) {
    if (!verifyGitHubSignature(rawBody, signature, secret)) {
      return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
    }
  } else {
    console.warn(
      '[webhooks/github] GITHUB_WEBHOOK_SECRET is unset — skipping signature verification (local dev mode).',
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const eventName = request.headers.get('x-github-event');
  const parsed = parseGitHubWebhookEvent(eventName, payload);
  if (!parsed) {
    return NextResponse.json({ ignored: true });
  }

  // Allow local simulator button to trigger deterministic mock runs without API keys.
  const mock = request.headers.get('x-mock-run') === 'true';
  const localRepoOverride = request.headers.get('x-local-repo');
  const repo = localRepoOverride?.trim() || parsed.repo;

  try {
    const manager = getRunManager();
    const { runId } = await manager.startRun({
      repo,
      task: parsed.task,
      mock,
      verifyCommand: mock ? 'echo verify ok' : undefined,
    });
    return NextResponse.json(
      { queued: true, runId, source: parsed.source },
      { status: 202 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
