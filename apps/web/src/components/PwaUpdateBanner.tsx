import { useRegisterSW } from 'virtual:pwa-register/react';
import { RefreshCw, X } from 'lucide-react';

export function PwaUpdateBanner() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 right-4 z-50 flex max-w-sm items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-950 px-4 py-3 text-white shadow-lg"
    >
      <div className="flex-1 text-xs">
        <p className="font-semibold">App update available</p>
        <p className="mt-0.5 text-indigo-200">Reload to use the latest NKPS Suite version.</p>
      </div>
      <button
        type="button"
        onClick={() => void updateServiceWorker(true)}
        className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-indigo-950 hover:bg-indigo-50"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        Update
      </button>
      <button
        type="button"
        onClick={() => setNeedRefresh(false)}
        aria-label="Dismiss update notification"
        className="rounded p-1 text-indigo-200 hover:bg-indigo-900 hover:text-white"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
