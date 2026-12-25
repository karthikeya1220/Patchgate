import { NextResponse } from 'next/server';
import { getRunManager } from '@/lib/run-manager';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const manager = getRunManager();
  const run = await manager.store.getRun(id);
  if (!run) {
    return NextResponse.json({ error: `Run "${id}" not found` }, { status: 404 });
  }
  const events = await manager.store.getEvents(id);
  return NextResponse.json({ run, events });
}
