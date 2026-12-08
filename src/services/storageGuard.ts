export interface StoragePersistenceStatus {
  supported: boolean;
  persisted: boolean;
}

export interface StorageQuotaInfo {
  supported: boolean;
  usageBytes: number;
  quotaBytes: number;
  ratio: number;
  nearLimit: boolean;
}

export interface DiagnosticEntry {
  at: number;
  level: 'info' | 'warn' | 'error';
  scope: string;
  message: string;
}

export type TabSyncEventType = 'data_changed' | 'cloud_synced';

export interface TabSyncEvent {
  type: TabSyncEventType;
  tabId: string;
  at: number;
  cloudRev?: number;
  pulled?: boolean;
}

const DIAG_KEY = 'domino_read_diag_log_v1';
const MAX_DIAG_ENTRIES = 60;
const CHANNEL_NAME = 'domino-read-sync-channel-v1';

const TAB_ID = `tab_${Math.random().toString(36).slice(2, 10)}`;

function sanitizeMessage(raw: string): string {
  // Never persist secrets, bearer tokens, Google API keys, or query-string secrets in local diagnostics
  return String(raw)
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{6,}/g, 'sk-[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{12,}/g, 'AIza[REDACTED]')
    .replace(/([?&](?:api_?key|key|token|access_token|secret)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .slice(0, 320);
}

export function clearDiagnostics(): void {
  try {
    localStorage.removeItem(DIAG_KEY);
  } catch {
    // ignore
  }
}

export function recordDiagnostic(
  level: DiagnosticEntry['level'],
  scope: string,
  message: string,
): void {
  const entry: DiagnosticEntry = {
    at: Date.now(),
    level,
    scope: scope.slice(0, 48),
    message: sanitizeMessage(message),
  };
  try {
    const existingRaw = localStorage.getItem(DIAG_KEY);
    const list: DiagnosticEntry[] = existingRaw ? JSON.parse(existingRaw) : [];
    const next = [...list, entry].slice(-MAX_DIAG_ENTRIES);
    localStorage.setItem(DIAG_KEY, JSON.stringify(next));
  } catch {
    // ignore storage failures during diagnostic logging
  }
}

export function getDiagnosticEntries(): DiagnosticEntry[] {
  try {
    const raw = localStorage.getItem(DIAG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function ensurePersistentStorage(): Promise<StoragePersistenceStatus> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return { supported: false, persisted: false };
  }
  try {
    const already =
      typeof navigator.storage.persisted === 'function'
        ? await navigator.storage.persisted()
        : false;
    if (already) return { supported: true, persisted: true };
    if (typeof navigator.storage.persist === 'function') {
      const granted = await navigator.storage.persist();
      recordDiagnostic(
        granted ? 'info' : 'warn',
        'storage',
        granted ? 'Persistent storage granted' : 'Persistent storage not granted by browser',
      );
      return { supported: true, persisted: granted };
    }
    return { supported: false, persisted: false };
  } catch (err) {
    recordDiagnostic(
      'warn',
      'storage',
      err instanceof Error ? err.message : 'persist() check failed',
    );
    return { supported: false, persisted: false };
  }
}

export async function getStorageQuotaInfo(): Promise<StorageQuotaInfo> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage ||
    typeof navigator.storage.estimate !== 'function'
  ) {
    return {
      supported: false,
      usageBytes: 0,
      quotaBytes: 0,
      ratio: 0,
      nearLimit: false,
    };
  }
  try {
    const est = await navigator.storage.estimate();
    const usageBytes = est.usage ?? 0;
    const quotaBytes = est.quota ?? 0;
    const ratio = quotaBytes > 0 ? usageBytes / quotaBytes : 0;
    const remaining = quotaBytes > 0 ? quotaBytes - usageBytes : Infinity;
    const nearLimit =
      quotaBytes > 0 && (ratio >= 0.8 || remaining < 20 * 1024 * 1024);
    return {
      supported: true,
      usageBytes,
      quotaBytes,
      ratio,
      nearLimit,
    };
  } catch {
    return {
      supported: false,
      usageBytes: 0,
      quotaBytes: 0,
      ratio: 0,
      nearLimit: false,
    };
  }
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function buildDiagnosticReport(): Promise<string> {
  const [quota, persisted] = await Promise.all([
    getStorageQuotaInfo(),
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.persisted === 'function'
      ? navigator.storage.persisted().catch(() => false)
      : Promise.resolve(false),
  ]);
  const swActive =
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? Boolean(navigator.serviceWorker.controller)
      : false;

  const summary = {
    app: 'DominoRead',
    exportedAt: new Date().toISOString(),
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    swActive,
    persisted,
    storageUsage: formatBytesCompact(quota.usageBytes),
    storageQuota: formatBytesCompact(quota.quotaBytes),
    storageRatio: `${Math.round(quota.ratio * 100)}%`,
    viewport:
      typeof window !== 'undefined'
        ? `${window.innerWidth}x${window.innerHeight}`
        : 'unknown',
    recentLogs: getDiagnosticEntries().slice(-25),
  };
  return JSON.stringify(summary, null, 2);
}

/** Coordinate cloud sync across multiple open tabs using Web Locks API when available */
export async function withCloudSyncLock<T>(
  task: () => Promise<T>,
): Promise<{ skipped: boolean; result?: T }> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const locks = (nav as (Navigator & {
    locks?: {
      request: <R>(
        name: string,
        options: { ifAvailable?: boolean },
        cb: (lock: unknown | null) => Promise<R> | R,
      ) => Promise<R>;
    };
  }) | undefined)?.locks;

  if (!locks || typeof locks.request !== 'function') {
    const result = await task();
    return { skipped: false, result };
  }

  let lockAcquired = false;
  try {
    return await locks.request(
      'domino-read-cloud-sync-lock',
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          return { skipped: true };
        }
        lockAcquired = true;
        const result = await task();
        return { skipped: false, result };
      },
    );
  } catch (err) {
    // Only fall back to unlocked execution if the Web Locks API itself threw;
    // NEVER re-execute task() when task() threw (e.g. 409/401/413/network error).
    if (lockAcquired) {
      throw err;
    }
    const result = await task();
    return { skipped: false, result };
  }
}

export function broadcastTabEvent(
  type: TabSyncEventType,
  extra?: { cloudRev?: number; pulled?: boolean },
): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    const payload: TabSyncEvent = {
      type,
      tabId: TAB_ID,
      at: Date.now(),
      ...extra,
    };
    ch.postMessage(payload);
    ch.close();
  } catch {
    // ignore environments restricting BroadcastChannel
  }
}

export function subscribeTabEvents(
  handler: (event: TabSyncEvent) => void,
): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  try {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.onmessage = (msg: MessageEvent<TabSyncEvent>) => {
      const data = msg.data;
      if (!data || data.tabId === TAB_ID) return;
      handler(data);
    };
    return () => {
      try {
        ch.close();
      } catch {
        // ignore
      }
    };
  } catch {
    return () => {};
  }
}
