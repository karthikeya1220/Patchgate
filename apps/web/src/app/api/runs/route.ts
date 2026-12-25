import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getRunManager } from '@/lib/run-manager';

export const dynamic = 'force-dynamic';

const CreateRunBodySchema = z.object({
  repo: z.string().min(1, 'Repository path or git URL is required'),
  task: z.string().min(1, 'Task prompt is required'),
  verifyCommand: z.string().optional(),
  sandbox: z.enum(['docker', 'local', 'e2b']).optional(),
  mock: z.boolean().optional(),
  openPr: z.boolean().optional(),
});

export async function GET() {
  const manager = getRunManager();
  const runs = await manager.store.listRuns();
  return NextResponse.json({ runs });
}

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = CreateRunBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const manager = getRunManager();
    const { runId, meta } = await manager.startRun({
      repo: parsed.data.repo,
      task: parsed.data.task,
      verifyCommand: parsed.data.verifyCommand || undefined,
      sandbox: parsed.data.sandbox,
      mock: parsed.data.mock,
      openPr: parsed.data.openPr,
    });
    return NextResponse.json({ runId, run: meta }, { status: 202 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
