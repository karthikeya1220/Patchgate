import type { StepEvent } from '@ai/harness';
import { getRunManager } from '@/lib/run-manager';

export const dynamic = 'force-dynamic';

function encodeSSE(event: StepEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const manager = getRunManager();
  const run = await manager.store.getRun(id);
  if (!run) {
    return new Response(JSON.stringify({ error: `Run "${id}" not found` }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let unsubscribe: (() => void) | null = null;

      const close = () => {
        if (closed) return;
        closed = true;
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      };

      request.signal.addEventListener('abort', close);

      const seen = new Set<string>();
      const pushEvent = (event: StepEvent) => {
        if (closed) return;
        const key = `${event.timestamp}:${event.type}:${event.step}:${event.state}`;
        if (seen.has(key)) return;
        seen.add(key);
        controller.enqueue(encoder.encode(encodeSSE(event)));
        if (event.type === 'run_completed' || event.type === 'run_failed') {
          close();
        }
      };

      // Subscribe before replaying so no live event is missed in between.
      unsubscribe = manager.subscribe(id, pushEvent);

      const existing = await manager.store.getEvents(id);
      for (const ev of existing) {
        pushEvent(ev);
      }

      if (run.status === 'completed' || run.status === 'failed') {
        close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
