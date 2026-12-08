import { useCallback, useEffect, useState } from 'react';
import type { StrataStatus } from '@/src/llm/health';

function StatusBar({ status, onRetry }: { status: StrataStatus | null; onRetry: () => void }) {
  if (!status) return <div data-testid="status" className="text-sm text-gray-500">Checking Strata…</div>;
  if (!status.reachable)
    return (
      <div data-testid="status" data-state="down" className="rounded bg-red-50 p-2 text-sm text-red-800">
        Strata not reachable at {status.endpoint} ({status.error}){' '}
        <button className="ml-2 underline" onClick={onRetry}>Retry</button>
      </div>
    );
  const h = status.health;
  return (
    <div data-testid="status" data-state="up" className="flex flex-wrap gap-x-3 text-xs text-gray-700">
      <span className="font-medium text-green-700">● {h.model}</span>
      <span>context {Math.round(h.max_context / 1024)}K</span>
      <span data-testid="images">images {h.images ? 'on' : 'off'}</span>
      {!h.loaded && <span className="text-amber-700">loading…</span>}
    </div>
  );
}

export default function App() {
  const [status, setStatus] = useState<StrataStatus | null>(null);
  const refresh = useCallback(() => {
    setStatus(null);
    chrome.runtime.sendMessage({ type: 'settings.test' }).then(setStatus);
  }, []);
  useEffect(refresh, [refresh]);

  return (
    <main className="flex h-screen flex-col gap-3 p-3 font-sans">
      <header className="flex items-center justify-between">
        <h1 className="text-base font-semibold">Local Browser Agent</h1>
      </header>
      <StatusBar status={status} onRetry={refresh} />
      <section className="flex-1 rounded border border-dashed border-gray-300 p-3 text-sm text-gray-500">
        Chat arrives in T013 / US1.
      </section>
    </main>
  );
}
