import { NextResponse } from 'next/server';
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

  const aborted = manager.abortRun(id);
  return NextResponse.json({ runId: id, aborted });
}
