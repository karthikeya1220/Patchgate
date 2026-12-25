import { NextResponse } from 'next/server';
import { buildPullRequestBody, publishPullRequest } from '@ai/harness';
import { LocalTempSandbox } from '@ai/sandbox';
import { getRunManager } from '@/lib/run-manager';

export const dynamic = 'force-dynamic';

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const manager = getRunManager();
  const run = await manager.store.getRun(id);
  if (!run) {
    return NextResponse.json({ error: `Run "${id}" not found` }, { status: 404 });
  }

  if (run.triageDecision !== 'NEEDS_APPROVAL') {
    return NextResponse.json(
      { error: `Run "${id}" is not awaiting approval (triage: ${run.triageDecision ?? 'pending'}).` },
      { status: 409 },
    );
  }

  const approvedAt = new Date().toISOString();
  const token = process.env['GITHUB_TOKEN'];

  if (!token) {
    const dryRunSummary = buildPullRequestBody({
      task: run.task,
      summary: run.summary ?? 'Approved via Control Plane.',
      changedFiles: run.gitDiff?.changedFiles ?? [],
      verifyCommand: run.verifyCommand,
      verifyPassed: true,
      totalTokens: run.totalTokens,
    });
    const updated = await manager.store.updateMetadata(id, {
      approved: true,
      approvedAt,
    });
    return NextResponse.json({
      runId: id,
      approved: true,
      dryRun: true,
      message: 'Approved in dry-run mode because GITHUB_TOKEN is unset.',
      prBodyPreview: dryRunSummary,
      run: updated,
    });
  }

  const sandbox = new LocalTempSandbox({ repo: run.repo });
  try {
    await sandbox.start();
    const pr = await publishPullRequest({
      sandbox,
      runId: run.runId,
      task: run.task,
      summary: run.summary ?? 'Approved via Control Plane.',
      changedFiles: run.gitDiff?.changedFiles ?? [],
      verifyCommand: run.verifyCommand,
      verifyPassed: true,
      totalTokens: run.totalTokens,
      githubToken: token,
    });
    const updated = await manager.store.updateMetadata(id, {
      approved: true,
      approvedAt,
      prUrl: pr.prUrl,
    });
    return NextResponse.json({
      runId: id,
      approved: true,
      dryRun: false,
      prNumber: pr.prNumber,
      prUrl: pr.prUrl,
      branch: pr.branch,
      run: updated,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    await sandbox.destroy();
  }
}
