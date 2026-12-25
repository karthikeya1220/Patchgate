'use client';

import type { TriageDecision } from '@ai/harness';

const CONFIG: Record<TriageDecision, { label: string; className: string }> = {
  AUTO_PR: {
    label: 'Auto PR',
    className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  NEEDS_APPROVAL: {
    label: 'Needs Approval',
    className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  SILENT_LOG: {
    label: 'Silent Log',
    className: 'bg-zinc-800 text-zinc-400 border-zinc-700',
  },
};

export function TriageBadge({ decision }: { decision: TriageDecision }) {
  const item = CONFIG[decision];
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-tight ${item.className}`}
    >
      {item.label}
    </span>
  );
}
