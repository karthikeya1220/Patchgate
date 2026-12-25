'use client';

import { useEffect, useMemo, useState } from 'react';
import type { RunnerState, StepEvent } from '@ai/harness';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileDiff,
  List,
  StopCircle,
  XCircle,
} from 'lucide-react';
import type { RunMetadata } from '@/lib/run-store';
import { StatusBadge } from './status-badge';
import { TriageBadge } from './triage-badge';

const TERMINAL_STATES = new Set<RunnerState>(['completed', 'failed']);

function eventKey(ev: StepEvent): string {
  return `${ev.timestamp}:${ev.type}:${ev.step}:${ev.state}`;
}

export function RunViewer({ runId }: { runId: string }) {
  const [run, setRun] = useState<RunMetadata | null>(null);
  const [events, setEvents] = useState<StepEvent[]>([]);
  const [tab, setTab] = useState<'timeline' | 'diff'>('timeline');
  const [aborting, setAborting] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approvalMessage, setApprovalMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const loadInitial = async () => {
      try {
        const res = await fetch(`/api/runs/${runId}`, { cache: 'no-store' });
        if (!res.ok) {
          if (!cancelled) setError(`Run "${runId}" not found`);
          return;
        }
        const data = (await res.json()) as { run: RunMetadata; events: StepEvent[] };
        if (cancelled) return;
        setRun(data.run);
        setEvents(data.events);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load run');
        }
      }
    };

    void loadInitial();

    const source = new EventSource(`/api/runs/${runId}/stream`);
    const handleEvent = (raw: MessageEvent<string>) => {
      try {
        const ev = JSON.parse(raw.data) as StepEvent;
        setEvents((prev) => {
          const key = eventKey(ev);
          if (prev.some((existing) => eventKey(existing) === key)) {
            return prev;
          }
          return [...prev, ev];
        });
        setRun((prev) => {
          if (!prev) return prev;
          const next: RunMetadata = {
            ...prev,
            status: ev.state,
            step: ev.step,
            maxSteps: ev.maxSteps,
            updatedAt: ev.timestamp,
          };
          if (ev.type === 'model_response' && ev.usage) {
            next.totalTokens = {
              input: (prev.totalTokens?.input ?? 0) + ev.usage.inputTokens,
              output: (prev.totalTokens?.output ?? 0) + ev.usage.outputTokens,
            };
          } else if (ev.type === 'run_completed') {
            next.status = 'completed';
            next.summary = ev.summary;
            next.durationMs = ev.durationMs;
            if (ev.totalTokens) next.totalTokens = ev.totalTokens;
            if (ev.gitDiff) next.gitDiff = ev.gitDiff;
          } else if (ev.type === 'run_failed') {
            next.status = 'failed';
            next.summary = ev.message;
            next.durationMs = ev.durationMs;
            if (ev.totalTokens) next.totalTokens = ev.totalTokens;
          }
          return next;
        });
      } catch {
        // Ignore malformed SSE payloads.
      }
    };

    const eventTypes = [
      'run_started',
      'state_changed',
      'model_response',
      'tool_started',
      'tool_completed',
      'doom_loop_detected',
      'verification_started',
      'verification_completed',
      'run_completed',
      'run_failed',
    ];
    for (const type of eventTypes) {
      source.addEventListener(type, handleEvent as EventListener);
    }

    return () => {
      cancelled = true;
      source.close();
    };
  }, [runId]);

  const completedEvent = useMemo(
    () =>
      events.find(
        (e): e is Extract<StepEvent, { type: 'run_completed' }> =>
          e.type === 'run_completed',
      ),
    [events],
  );

  const gitDiff = completedEvent?.gitDiff ?? run?.gitDiff;
  const isActive = run ? !TERMINAL_STATES.has(run.status) : false;

  const handleAbort = async () => {
    setAborting(true);
    try {
      await fetch(`/api/runs/${runId}/abort`, { method: 'POST' });
    } finally {
      setAborting(false);
    }
  };

  const handleApprove = async () => {
    setApproving(true);
    setApprovalMessage(null);
    try {
      const res = await fetch(`/api/runs/${runId}/approve`, { method: 'POST' });
      const data = (await res.json()) as {
        error?: string;
        dryRun?: boolean;
        message?: string;
        prUrl?: string;
        run?: RunMetadata;
      };
      if (!res.ok) {
        setApprovalMessage(data.error ?? 'Approval failed');
        return;
      }
      if (data.run) {
        setRun(data.run);
      }
      if (data.prUrl) {
        setApprovalMessage(`Approved and opened PR: ${data.prUrl}`);
      } else {
        setApprovalMessage(data.message ?? 'Approved in dry-run mode.');
      }
    } catch (err) {
      setApprovalMessage(err instanceof Error ? err.message : 'Approval request failed');
    } finally {
      setApproving(false);
    }
  };

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-rose-400">
        {error}
      </div>
    );
  }

  if (!run) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-sm text-zinc-500">
        Loading run {runId}...
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-1 flex-col overflow-hidden bg-[#09090b]">
      {/* Header */}
      <header className="border-b border-zinc-800/80 bg-zinc-950 px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h1 className="truncate font-mono text-sm font-semibold text-zinc-100">
                {run.runId}
              </h1>
              <StatusBadge state={run.status} />
              {run.triageDecision && <TriageBadge decision={run.triageDecision} />}
              {run.mock && (
                <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-medium text-zinc-400">
                  mock
                </span>
              )}
            </div>
            <p className="mt-1 truncate text-xs text-zinc-400">{run.task}</p>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right font-mono text-xs">
              <div className="text-zinc-200">
                step {run.step} / {run.maxSteps}
              </div>
              <div className="text-[11px] text-zinc-500">
                {run.totalTokens
                  ? `${run.totalTokens.input} in / ${run.totalTokens.output} out`
                  : '0 in / 0 out'}
              </div>
            </div>

            {isActive && (
              <button
                type="button"
                onClick={handleAbort}
                disabled={aborting}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-50"
              >
                <StopCircle className="h-3.5 w-3.5" />
                {aborting ? 'Aborting...' : 'Abort Run'}
              </button>
            )}
          </div>
        </div>

        {/* Needs Approval Banner */}
        {run.triageDecision === 'NEEDS_APPROVAL' && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3">
            <div className="min-w-0 text-xs">
              <div className="flex items-center gap-2 font-semibold text-amber-300">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {run.approved ? 'Approved for PR Publication' : 'Human Approval Required'}
                </span>
              </div>
              {run.triageReasons && run.triageReasons.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[11px] text-amber-100/90">
                  {run.triageReasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              )}
              {approvalMessage && (
                <p className="mt-1.5 font-mono text-[11px] text-emerald-300">
                  {approvalMessage}
                </p>
              )}
            </div>
            {!run.approved && (
              <button
                type="button"
                onClick={handleApprove}
                disabled={approving}
                className="shrink-0 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-60"
              >
                {approving ? 'Approving...' : 'Approve & Open PR'}
              </button>
            )}
          </div>
        )}

        {/* Tabs */}
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('timeline')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              tab === 'timeline'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
            }`}
          >
            <List className="h-3.5 w-3.5" />
            Timeline ({events.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('diff')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              tab === 'diff'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
            }`}
          >
            <FileDiff className="h-3.5 w-3.5" />
            Diff ({gitDiff?.changedFiles.length ?? 0})
          </button>
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-6">
        {tab === 'timeline' ? (
          <div className="mx-auto max-w-4xl space-y-2.5">
            {events.length === 0 ? (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-6 text-center text-xs text-zinc-500">
                Waiting for events...
              </div>
            ) : (
              events.map((ev, idx) => <EventCard key={`${eventKey(ev)}-${idx}`} event={ev} />)
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-5xl space-y-4">
            {!gitDiff ? (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-8 text-center text-xs text-zinc-500">
                {isActive
                  ? 'Diff will appear once verification passes and the run completes.'
                  : 'No git diff captured for this run.'}
              </div>
            ) : (
              <>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-4">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                    Changed Files ({gitDiff.changedFiles.length})
                  </h2>
                  {gitDiff.changedFiles.length === 0 ? (
                    <p className="mt-2 text-xs text-zinc-500">No files modified.</p>
                  ) : (
                    <ul className="mt-2 space-y-1 font-mono text-xs text-zinc-200">
                      {gitDiff.changedFiles.map((file) => (
                        <li key={file} className="rounded bg-zinc-900 px-2.5 py-1">
                          {file}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {gitDiff.diff && (
                  <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
                    <div className="border-b border-zinc-800 px-4 py-2 text-xs font-medium text-zinc-400">
                      Unified Diff
                    </div>
                    <pre className="overflow-x-auto p-4 font-mono text-[11px] leading-relaxed">
                      {gitDiff.diff.split('\n').map((line, i) => {
                        let cls = 'text-zinc-300';
                        if (line.startsWith('+') && !line.startsWith('+++')) {
                          cls = 'bg-emerald-500/10 text-emerald-300';
                        } else if (line.startsWith('-') && !line.startsWith('---')) {
                          cls = 'bg-rose-500/10 text-rose-300';
                        } else if (line.startsWith('@@')) {
                          cls = 'text-sky-400';
                        } else if (line.startsWith('diff --git')) {
                          cls = 'font-semibold text-zinc-100';
                        }
                        return (
                          <div key={i} className={`px-2 ${cls}`}>
                            {line || ' '}
                          </div>
                        );
                      })}
                    </pre>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function EventCard({ event }: { event: StepEvent }) {
  const [expanded, setExpanded] = useState(false);

  if (event.type === 'doom_loop_detected') {
    return (
      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs">
        <div className="flex items-center gap-2 font-semibold text-amber-300">
          <AlertTriangle className="h-4 w-4" />
          <span>
            Doom Loop Detected — {event.toolName} ({event.consecutiveFailures} consecutive failures)
          </span>
        </div>
        <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] text-amber-100/90">
          {event.resetPrompt}
        </pre>
      </div>
    );
  }

  if (event.type === 'verification_completed') {
    const passed = event.passed;
    return (
      <div
        className={`rounded-lg border p-3.5 text-xs ${
          passed
            ? 'border-emerald-500/40 bg-emerald-500/10'
            : 'border-rose-500/40 bg-rose-500/10'
        }`}
      >
        <div
          className={`flex items-center gap-2 font-semibold ${
            passed ? 'text-emerald-300' : 'text-rose-300'
          }`}
        >
          {passed ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
          <span>
            Verification {passed ? 'PASS' : 'FAIL'} —{' '}
            <code className="font-mono">{event.command}</code> (exit {event.exitCode})
          </span>
        </div>
        {event.output && (
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-black/30 p-2 font-mono text-[11px] text-zinc-200">
            {event.output}
          </pre>
        )}
      </div>
    );
  }

  if (event.type === 'tool_completed') {
    return (
      <div className="rounded-lg border border-zinc-800 bg-zinc-950 text-xs">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-between px-3.5 py-2.5 text-left transition hover:bg-zinc-900/60"
        >
          <div className="flex items-center gap-2">
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
            )}
            <span className="font-mono font-medium text-zinc-200">{event.toolName}</span>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                event.ok
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-rose-500/15 text-rose-300'
              }`}
            >
              {event.ok ? 'OK' : 'FAIL'}
            </span>
            {event.truncated && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                truncated
              </span>
            )}
          </div>
          <span className="font-mono text-[11px] text-zinc-500">{event.durationMs}ms</span>
        </button>
        {expanded && (
          <pre className="max-h-80 overflow-auto border-t border-zinc-800 bg-zinc-900/60 p-3 font-mono text-[11px] text-zinc-300">
            {event.output}
          </pre>
        )}
      </div>
    );
  }

  if (event.type === 'tool_started') {
    return (
      <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 text-xs">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-between px-3.5 py-2 text-left text-zinc-400 hover:bg-zinc-900/50"
        >
          <span className="flex items-center gap-2 font-mono">
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 text-zinc-500" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
            )}
            <span>calling {event.toolName}</span>
          </span>
          <span className="font-mono text-[10px] text-zinc-600">step {event.step}</span>
        </button>
        {expanded && (
          <pre className="overflow-auto border-t border-zinc-800 bg-zinc-900/60 p-3 font-mono text-[11px] text-zinc-300">
            {JSON.stringify(event.args, null, 2)}
          </pre>
        )}
      </div>
    );
  }

  if (event.type === 'model_response') {
    return (
      <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/5 px-3.5 py-2.5 text-xs">
        <div className="flex items-center justify-between">
          <span className="font-mono font-medium text-indigo-300">
            model {event.model ?? 'response'}
          </span>
          {event.usage && (
            <span className="font-mono text-[10px] text-zinc-500">
              {event.usage.inputTokens} in / {event.usage.outputTokens} out
            </span>
          )}
        </div>
        {event.thought && <p className="mt-1 text-zinc-300">{event.thought}</p>}
      </div>
    );
  }

  if (event.type === 'run_completed') {
    return (
      <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-3 text-xs text-emerald-200">
        <span className="font-semibold">Run Completed</span> — {event.summary}
      </div>
    );
  }

  if (event.type === 'run_failed') {
    return (
      <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-3 text-xs text-rose-200">
        <span className="font-semibold">Run Failed ({event.reason})</span> — {event.message}
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between rounded px-2 py-1 font-mono text-[11px] text-zinc-500">
      <span>
        {event.type}
        {event.type === 'state_changed' ? `: ${event.from} → ${event.to}` : ''}
      </span>
      <span>step {event.step}</span>
    </div>
  );
}
