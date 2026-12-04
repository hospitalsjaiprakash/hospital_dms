import React from 'react';
import { WifiOff, Upload, RefreshCw, CheckCircle, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';

/**
 * OfflineBanner
 * -------------
 * A fixed bottom-of-screen notification strip that shows:
 *  - Offline status with a red indicator
 *  - Pending/failed upload count with View Drafts, Retry Now, and Clear actions
 *  - Animated sync spinner when actively syncing
 *
 * Props:
 *   isOnline    : bool
 *   queueCount  : number  — total pending + failed items
 *   failedCount : number  — failed items count
 *   isSyncing   : bool
 *   retryAll    : () => void
 *   clearAll    : () => void
 */
export default function OfflineBanner({ isOnline, queueCount, failedCount = 0, isSyncing, retryAll, clearAll }) {
  // Only render if offline OR there are queued items
  if (isOnline && queueCount === 0) return null;

  const handleClear = () => {
    if (window.confirm('Discard all pending/failed offline items? This cannot be undone.')) {
      clearAll?.();
    }
  };

  return (
    <div
      className="fixed bottom-0 left-0 right-0 z-[9998] flex flex-col"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      {/* Offline indicator — only when no network */}
      {!isOnline && (
        <div className="bg-red-600 text-white px-4 py-2 flex items-center justify-between gap-3 text-sm shadow-lg">
          <div className="flex items-center gap-2 font-semibold">
            <WifiOff size={15} className="flex-shrink-0" />
            <span>No internet connection</span>
          </div>
          <span className="text-red-200 text-xs font-medium">
            GPS coordinates still captured
          </span>
        </div>
      )}

      {/* Queue status bar — only when there are items queued */}
      {queueCount > 0 && (
        <div
          className={`px-4 py-2.5 flex items-center justify-between gap-3 text-sm shadow-lg border-t ${
            isOnline
              ? 'bg-amber-500 border-amber-400 text-white'
              : 'bg-amber-600 border-amber-500 text-white'
          }`}
        >
          <div className="flex items-center gap-2 font-semibold min-w-0">
            {isSyncing ? (
              <RefreshCw size={15} className="flex-shrink-0 animate-spin" />
            ) : (
              <Upload size={15} className="flex-shrink-0" />
            )}
            <span className="truncate">
              {isSyncing
                ? 'Syncing uploads...'
                : failedCount > 0
                  ? `${failedCount} upload${failedCount !== 1 ? 's' : ''} failed`
                  : `${queueCount} upload${queueCount !== 1 ? 's' : ''} pending`}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            <Link
              to="/documents"
              className="flex items-center gap-1 bg-white/10 hover:bg-white/20 text-white font-bold text-xs px-3 py-1.5 rounded-full transition-colors border border-white/20"
            >
              View Drafts ({queueCount})
            </Link>

            {!isSyncing && isOnline && (
              <button
                type="button"
                onClick={retryAll}
                className="flex items-center gap-1.5 bg-white/20 hover:bg-white/30 text-white font-bold text-xs px-3 py-1.5 rounded-full flex-shrink-0 transition-colors border border-white/30"
              >
                <RefreshCw size={11} />
                Retry Now
              </button>
            )}

            {!isSyncing && clearAll && (
              <button
                type="button"
                onClick={handleClear}
                className="flex items-center gap-1 bg-white/10 hover:bg-red-600/80 text-white font-bold text-xs px-2.5 py-1.5 rounded-full flex-shrink-0 transition-colors border border-white/25"
                title="Discard pending/failed items"
              >
                <Trash2 size={11} />
                Clear
              </button>
            )}

            {!isSyncing && !isOnline && (
              <span className="text-amber-100 text-xs font-medium flex-shrink-0">
                Will sync on reconnect
              </span>
            )}
          </div>

          {isSyncing && (
            <span className="text-amber-100 text-xs font-medium flex-shrink-0 flex items-center gap-1">
              <CheckCircle size={11} />
              Auto-syncing...
            </span>
          )}
        </div>
      )}
    </div>
  );
}
