import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import api, { documentApi } from '../services/api';
import { useAuth } from '../context/AuthContext';
import * as offlineQueue from '../services/offlineQueue';
import * as actionQueue from '../services/actionQueue';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYNC_STATE_EVENT = 'offline-sync-state';

let globalSyncInProgress = false;

function setGlobalSyncing(value) {
  globalSyncInProgress = value;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { isSyncing: value } }));
  }
}

/**
 * useOfflineSync
 * --------------
 * Global hook that:
 *  - Tracks online/offline status
 *  - Keeps a live count of queued uploads & actions (authenticated users only)
 *  - Automatically syncs pending items when the device comes back online (root instance only)
 *  - Exposes manual retry and discard/clear actions
 *
 * Returns:
 *   { isOnline, queueCount, failedCount, isSyncing, retryAll, clearAll, refreshCount }
 */
export function useOfflineSync({ autoSync = false } = {}) {
  const { user, loading } = useAuth();
  const isAuthenticated = !loading && Boolean(user) && Boolean(localStorage.getItem('hms_token'));

  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [queueCount, setQueueCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(globalSyncInProgress);

  // ── Refresh badge count ───────────────────────────────────────────────────
  const refreshCount = useCallback(async () => {
    if (!isAuthenticated) {
      setQueueCount(0);
      setFailedCount(0);
      return;
    }
    try {
      const [allDocs, allActions] = await Promise.all([
        offlineQueue.getAll(),
        actionQueue.getAllActions(),
      ]);
      const activeDocs = (allDocs || []).filter((i) => i.status !== 'syncing');
      const activeActions = (allActions || []).filter((i) => i.status !== 'syncing');
      setQueueCount(activeDocs.length + activeActions.length);
      setFailedCount(
        activeDocs.filter((i) => i.status === 'failed').length +
        activeActions.filter((i) => i.status === 'failed').length
      );
    } catch {
      // IndexedDB might not be available in some edge cases — ignore
    }
  }, [isAuthenticated]);

  // ── Sync loop ─────────────────────────────────────────────────────────────
  const syncPending = useCallback(async () => {
    if (globalSyncInProgress) return;
    if (!isAuthenticated || !navigator.onLine || !localStorage.getItem('hms_token')) return;

    // Reset any stuck 'syncing' items from a previous crashed session
    await offlineQueue.resetSyncing();
    await actionQueue.resetSyncingActions();

    const pendingDocsInitial = await offlineQueue.getPending();
    const pendingActions = await actionQueue.getPendingActions();
    
    const totalPending = pendingDocsInitial.length + pendingActions.length;
    if (totalPending === 0) {
      await refreshCount();
      return;
    }

    setGlobalSyncing(true);

    const toastId = toast.loading(
      `Syncing ${totalPending} offline item${totalPending > 1 ? 's' : ''}...`,
      { duration: Infinity }
    );

    let successCount = 0;
    let failCount = 0;
    let abortedForAuth = false;
    let lastFailReason = '';

    try {
      // 1. Process Actions (e.g. Patient Create, Discharge, Readmit) first
      for (const action of pendingActions) {
        if (!navigator.onLine || !localStorage.getItem('hms_token')) break;
        try {
          await actionQueue.updateActionStatus(action.id, 'syncing');

          const payload = action.data && typeof action.data === 'object' ? { ...action.data } : action.data;
          const tempId = payload?._tempId;
          if (payload && '_tempId' in payload) {
            delete payload._tempId;
          }

          // Execute the generic API request
          const res = await api({
            url: action.url,
            method: action.method,
            data: payload,
          });

          // Remap queued documents referencing this offline-created patient's temp ID
          if (tempId && res?.data?.id) {
            await offlineQueue.remapPatientId(tempId, res.data.id);
          }

          await actionQueue.removeAction(action.id);
          successCount++;
        } catch (err) {
          console.error('[useOfflineSync] Failed to sync action:', action.id, err);
          if (err?.status === 401) {
            await actionQueue.updateActionStatus(action.id, 'pending');
            abortedForAuth = true;
            break;
          }
          const reason = err?.message || 'Action sync failed';
          await actionQueue.updateActionStatus(action.id, 'failed', reason);
          failCount++;
          lastFailReason = reason;
        }
      }

      // 2. Process Documents next (re-fetched after actions so remapped patientIds are picked up)
      if (!abortedForAuth) {
        const pendingDocs = await offlineQueue.getPending();
        for (const item of pendingDocs) {
          if (!navigator.onLine || !localStorage.getItem('hms_token')) {
            // Network dropped or logged out mid-sync — stop and leave remaining as pending
            break;
          }

          if (!(item.fileBlob instanceof Blob) || item.fileBlob.size === 0) {
            const reason = 'File data is missing or corrupted — please discard and re-upload.';
            await offlineQueue.updateStatus(item.id, 'failed', reason);
            failCount++;
            lastFailReason = reason;
            continue;
          }

          const pid = String(item.patientId || '');
          if (pid.startsWith('temp_')) {
            const reason = 'Waiting for patient creation to succeed before uploading document.';
            await offlineQueue.updateStatus(item.id, 'failed', reason);
            failCount++;
            lastFailReason = reason;
            continue;
          }

          if (!UUID_REGEX.test(pid)) {
            const reason = 'Missing valid patient ID — please discard and re-upload from the patient page.';
            await offlineQueue.updateStatus(item.id, 'failed', reason);
            failCount++;
            lastFailReason = reason;
            continue;
          }

          try {
            await offlineQueue.updateStatus(item.id, 'syncing');

            const formData = new FormData();
            formData.append('file', item.fileBlob, item.fileName || 'document.jpg');
            formData.append('patient_id', pid);
            formData.append('doc_type', item.docType || 'other');
            if (item.notes) formData.append('notes', item.notes);

            await documentApi.upload(formData);
            await offlineQueue.remove(item.id);
            successCount++;
          } catch (err) {
            console.error('[useOfflineSync] Failed to sync item:', item.id, err);
            if (err?.status === 401) {
              await offlineQueue.updateStatus(item.id, 'pending');
              abortedForAuth = true;
              break;
            }
            const reason = err?.message || 'Upload failed';
            await offlineQueue.updateStatus(item.id, 'failed', reason);
            failCount++;
            lastFailReason = reason;
          }
        }
      }
    } finally {
      toast.dismiss(toastId);

      if (!abortedForAuth) {
        if (successCount > 0) {
          toast.success(
            `✅ ${successCount} offline item${successCount > 1 ? 's' : ''} synced successfully!`,
            { duration: 5000 }
          );
          window.dispatchEvent(new CustomEvent('offline-sync-complete', { detail: { successCount } }));
        }
        if (failCount > 0) {
          toast.error(
            `⚠️ ${failCount} item${failCount > 1 ? 's' : ''} failed to sync${lastFailReason ? `: ${lastFailReason}` : ''}. Open "View Drafts" to inspect or discard.`,
            { duration: 8000 }
          );
        }
      }

      setGlobalSyncing(false);
      await refreshCount();
    }
  }, [isAuthenticated, refreshCount]);

  // ── Online/offline & queue listeners ──────────────────────────────────────
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (autoSync && isAuthenticated) {
        syncPending();
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleQueueUpdated = () => {
      refreshCount();
    };
    const handleSyncState = (e) => {
      setIsSyncing(Boolean(e?.detail?.isSyncing));
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(offlineQueue.OFFLINE_QUEUE_UPDATED_EVENT, handleQueueUpdated);
    window.addEventListener(SYNC_STATE_EVENT, handleSyncState);

    if (isAuthenticated) {
      Promise.all([
        offlineQueue.resetSyncing(),
        actionQueue.resetSyncingActions(),
      ]).then(() => refreshCount()).catch(() => refreshCount());
    } else {
      setQueueCount(0);
      setFailedCount(0);
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(offlineQueue.OFFLINE_QUEUE_UPDATED_EVENT, handleQueueUpdated);
      window.removeEventListener(SYNC_STATE_EVENT, handleSyncState);
    };
  }, [autoSync, isAuthenticated, syncPending, refreshCount]);

  // ── Manual retry of failed items ──────────────────────────────────────────
  const retryAll = useCallback(async () => {
    if (!isAuthenticated || !navigator.onLine) return;
    await offlineQueue.retryFailed();
    await actionQueue.retryFailedActions();

    const [pendingDocs, pendingActions] = await Promise.all([
      offlineQueue.getPending(),
      actionQueue.getPendingActions(),
    ]);

    if (pendingDocs.length === 0 && pendingActions.length === 0) {
      const drafts = await offlineQueue.getDrafts();
      if (drafts.length > 0) {
        toast.error('Unassigned browser drafts cannot be auto-uploaded. Open "View Drafts" to inspect or discard them.');
      }
      await refreshCount();
      return;
    }

    await refreshCount();
    await syncPending();
  }, [isAuthenticated, syncPending, refreshCount]);

  // ── Discard all queued drafts & actions ───────────────────────────────────
  const clearAll = useCallback(async () => {
    await offlineQueue.clearAll();
    await actionQueue.clearAllActions();
    await refreshCount();
    toast.success('Pending drafts cleared');
  }, [refreshCount]);

  return { isOnline, queueCount, failedCount, isSyncing, retryAll, clearAll, refreshCount };
}
