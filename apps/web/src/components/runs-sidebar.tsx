'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Plus, Terminal } from 'lucide-react';
import type { RunMetadata } from '@/lib/run-store';
import { NewRunModal } from './new-run-modal';
import { StatusBadge } from './status-badge';
import { TriageBadge } from './triage-badge';

function repoLabel(repo: string): string {
  const cleaned = repo.replace(/\/+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || repo;
}

export function RunsSidebar() {
  const pathname = usePathname();
  const [runs, setRuns] = useState<RunMetadata[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'attention'>('all');

  const fetchRuns = useCallback(async () => {
    try {
      const res = await fetch('/api/runs', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { runs?: RunMetadata[] };
      setRuns(data.runs ?? []);
    } catch {
      // Ignore transient poll errors.
    }
  }, []);

  useEffect(() => {
    void fetchRuns();
    const timer = setInterval(() => void fetchRuns(), 2500);
    return () => clearInterval(timer);
  }, [fetchRuns]);

  const visibleRuns =
    filter === 'attention'
      ? runs.filter((r) => r.triageDecision === 'NEEDS_APPROVAL')
      : runs;
  const attentionCount = runs.filter((r) => r.triageDecision === 'NEEDS_APPROVAL').length;

  return (
    <>
      <aside className="flex h-screen w-72 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-950">
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-3.5">
          <Link href="/" className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Terminal className="h-4 w-4 text-indigo-400" />
            <span>Agent Harness</span>
          </Link>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" />
            New Run
          </button>
        </div>

        <div className="flex items-center gap-1 border-b border-zinc-800/80 px-2 py-2">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
              filter === 'all'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
            }`}
          >
            All Runs ({runs.length})
          </button>
          <button
            type="button"
            onClick={() => setFilter('attention')}
            className={`flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
              filter === 'attention'
                ? 'bg-amber-500/20 text-amber-300'
                : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
            }`}
          >
            Needs Attention ({attentionCount})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {visibleRuns.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-zinc-500">
              {filter === 'attention'
                ? 'No runs currently need approval.'
                : (
                    <>
                      No runs yet. Click <span className="text-zinc-300">New Run</span> to launch one.
                    </>
                  )}
            </div>
          ) : (
            <ul className="space-y-1">
              {visibleRuns.map((run) => {
                const active = pathname === `/runs/${run.runId}`;
                return (
                  <li key={run.runId}>
                    <Link
                      href={`/runs/${run.runId}`}
                      className={`block rounded-lg border px-3 py-2.5 transition ${
                        active
                          ? 'border-zinc-700 bg-zinc-900'
                          : 'border-transparent hover:border-zinc-800 hover:bg-zinc-900/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-medium text-zinc-100">
                          {repoLabel(run.repo)}
                        </span>
                        <StatusBadge state={run.status} />
                      </div>
                      <p className="mt-1 truncate text-[11px] text-zinc-400">{run.task}</p>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <div className="font-mono text-[10px] text-zinc-500">
                          {run.step}/{run.maxSteps} ·{' '}
                          {run.totalTokens
                            ? `${run.totalTokens.input}/${run.totalTokens.output}`
                            : '0/0'}
                        </div>
                        {run.triageDecision && (
                          <TriageBadge decision={run.triageDecision} />
                        )}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      <NewRunModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={() => void fetchRuns()}
      />
    </>
  );
}
