'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Play, Webhook, X } from 'lucide-react';

interface NewRunModalProps {
  open: boolean;
  onClose: () => void;
  onCreated?: () => void;
}

export function NewRunModal({ open, onClose, onCreated }: NewRunModalProps) {
  const router = useRouter();
  const [repo, setRepo] = useState('.');
  const [task, setTask] = useState('');
  const [verifyCommand, setVerifyCommand] = useState('');
  const [sandbox, setSandbox] = useState<'auto' | 'local' | 'docker' | 'e2b'>('auto');
  const [mock, setMock] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repo: repo.trim(),
          task: task.trim(),
          verifyCommand: verifyCommand.trim() || undefined,
          sandbox: sandbox === 'auto' ? undefined : sandbox,
          mock,
        }),
      });
      const data = (await res.json()) as { runId?: string; error?: string };
      if (!res.ok || !data.runId) {
        setError(data.error ?? 'Failed to start run');
        return;
      }
      onCreated?.();
      onClose();
      setTask('');
      setVerifyCommand('');
      router.push(`/runs/${data.runId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSimulateWebhook = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const payload = {
        action: 'labeled',
        label: { name: 'ai-fix' },
        issue: {
          number: Math.floor(Math.random() * 900) + 100,
          title: task.trim() || 'Simulated webhook issue fix',
          body: 'Triggered locally via the Control Plane webhook simulator.',
        },
        repository: {
          clone_url: 'https://github.com/local/simulated-repo.git',
          full_name: 'local/simulated-repo',
        },
      };
      const res = await fetch('/api/webhooks/github', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-github-event': 'issues',
          'x-mock-run': 'true',
          'x-local-repo': repo.trim() || '.',
        },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { runId?: string; error?: string };
      if (!res.ok || !data.runId) {
        setError(data.error ?? 'Webhook simulation failed');
        return;
      }
      onCreated?.();
      onClose();
      router.push(`/runs/${data.runId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-zinc-100">Start New Agent Run</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-300">
              Repository (local path or git URL)
            </label>
            <input
              type="text"
              required
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="/path/to/repo or https://github.com/org/repo.git"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-zinc-300">
              Task Prompt
            </label>
            <textarea
              required
              rows={3}
              value={task}
              onChange={(e) => setTask(e.target.value)}
              placeholder="Describe the change you want the agent to make..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                Verify Command <span className="text-zinc-500">(optional)</span>
              </label>
              <input
                type="text"
                value={verifyCommand}
                onChange={(e) => setVerifyCommand(e.target.value)}
                placeholder="pnpm test"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                Sandbox
              </label>
              <select
                value={sandbox}
                onChange={(e) =>
                  setSandbox(e.target.value as 'auto' | 'local' | 'docker' | 'e2b')
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-indigo-500"
              >
                <option value="auto">Auto (Docker → Local)</option>
                <option value="local">Local Temp</option>
                <option value="docker">Docker</option>
                <option value="e2b">E2B Cloud</option>
              </select>
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5">
            <div>
              <div className="text-xs font-medium text-zinc-200">Mock Mode</div>
              <div className="text-[11px] text-zinc-500">
                Use scripted MockLLMClient without spending API credits
              </div>
            </div>
            <input
              type="checkbox"
              checked={mock}
              onChange={(e) => setMock(e.target.checked)}
              className="h-4 w-4 rounded border-zinc-700 bg-zinc-950 accent-indigo-500"
            />
          </label>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={handleSimulateWebhook}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-60"
            >
              <Webhook className="h-3.5 w-3.5 text-amber-400" />
              Simulate Webhook
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" />
                {submitting ? 'Starting...' : 'Start Run'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
