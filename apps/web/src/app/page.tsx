import { Terminal } from 'lucide-react';

export default function HomePage() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950">
        <Terminal className="h-6 w-6 text-indigo-400" />
      </div>
      <h1 className="mt-4 text-base font-semibold text-zinc-100">
        Agent Harness Control Plane
      </h1>
      <p className="mt-1.5 max-w-sm text-xs text-zinc-400">
        Select a run from the sidebar to inspect its live SSE event timeline and git diff,
        or click <span className="font-medium text-zinc-200">New Run</span> to start one.
      </p>
    </div>
  );
}
