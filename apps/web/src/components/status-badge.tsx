'use client';

import type { RunnerState } from '@ai/harness';

const STYLES: Record<RunnerState, string> = {
  idle: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  starting: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  thinking: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  executing_tool: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  verifying: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  resetting: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
  completed: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
};

const ACTIVE_STATES = new Set<RunnerState>([
  'starting',
  'thinking',
  'executing_tool',
  'verifying',
  'resetting',
]);

export function StatusBadge({ state }: { state: RunnerState }) {
  const isActive = ACTIVE_STATES.has(state);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-tight ${STYLES[state]}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full bg-current ${isActive ? 'animate-pulse' : ''}`}
      />
      {state}
    </span>
  );
}
