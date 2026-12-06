import { useState } from 'react';
import { AlertTriangle, CloudDownload, CloudUpload, Laptop, Smartphone, X } from 'lucide-react';
import {
  buildPreparedCloudSnapshot,
  cloud,
  CloudError,
  type CloudSummary,
  type ConflictState,
  deviceName,
  downloadAndApplyCloudSnapshot,
  formatCloudErrorMessage,
  formatCloudTimestamp,
  syncPendingBookContents,
} from '../services/cloudSync';
import { broadcastTabEvent } from '../services/storageGuard';
import { useAppStore } from '../store/useAppStore';

interface CloudConflictModalProps {
  conflict: ConflictState;
  onCancel: () => void;
  onResolved: () => Promise<void> | void;
}

const METRICS: Array<{ key: keyof CloudSummary; label: string; unit: string }> = [
  { key: 'books', label: '书架藏书', unit: '本' },
  { key: 'puzzles', label: '思考拼图', unit: '块' },
  { key: 'dominoDays', label: '多米诺天数', unit: '天' },
  { key: 'notes', label: '笔记条数', unit: '条' },
  { key: 'chars', label: '阅读字数', unit: '字' },
];

export function CloudConflictModal({
  conflict,
  onCancel,
  onResolved,
}: CloudConflictModalProps) {
  const { showToast, markCloudSynced, resetCloudState } = useAppStore();
  const [busyAction, setBusyAction] = useState<'pull' | 'push' | null>(null);

  const localDevice = deviceName();
  const remoteSummary = conflict.remote.summary ?? {};

  async function handleUseCloud() {
    if (busyAction) return;
    setBusyAction('pull');
    try {
      const snap = await downloadAndApplyCloudSnapshot();
      if (!snap) {
        showToast('云端暂无可恢复的快照');
        setBusyAction(null);
        return;
      }
      markCloudSynced(conflict.remote);
      broadcastTabEvent('cloud_synced', { cloudRev: snap.cloud_rev });
      showToast(`已从云端 rev ${snap.cloud_rev} 恢复本地数据，正在刷新...`);
      window.location.reload();
    } catch (err) {
      if (err instanceof CloudError && err.status === 401) {
        cloud.logout();
        resetCloudState();
      }
      showToast(formatCloudErrorMessage(err));
      setBusyAction(null);
    }
  }

  async function handleForceUploadLocal() {
    if (busyAction) return;
    setBusyAction('push');
    try {
      await syncPendingBookContents();
      const prepared = await buildPreparedCloudSnapshot();
      if (prepared.overBudget) {
        showToast(
          `存档仍有 ${(prepared.bytes / 1048576).toFixed(1)} MB，请精简后再覆盖云端`,
        );
        setBusyAction(null);
        return;
      }
      const res = await cloud.upload({
        payload: prepared.payload,
        summary: prepared.summary,
        expectedRev: 0,
        force: true,
      });
      const latest = await cloud.status().catch(() => ({
        cloud_rev: res.cloud_rev,
        device_name: localDevice,
        updated_at: res.updated_at,
        summary: prepared.summary,
      }));
      markCloudSynced(latest);
      broadcastTabEvent('cloud_synced', { cloudRev: res.cloud_rev });
      await onResolved();
      showToast(`已用本机覆盖云端 · rev ${res.cloud_rev}`);
    } catch (err) {
      if (err instanceof CloudError && err.status === 401) {
        cloud.logout();
        resetCloudState();
      }
      showToast(formatCloudErrorMessage(err));
      setBusyAction(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cloud-conflict-title"
    >
      <div
        className="panel w-full max-w-xl rounded-[26px] p-5 sm:p-6 space-y-5 my-auto"
        style={{
          boxShadow: '0 24px 64px -16px rgba(0, 0, 0, 0.35)',
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 mt-0.5"
              style={{
                backgroundColor: 'var(--tint-butter-soft)',
                color: 'var(--tint-butter-ink)',
              }}
            >
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="space-y-1 min-w-0">
              <h3 id="cloud-conflict-title" className="text-base font-semibold tracking-tight">
                发现云端与本机版本不一致
              </h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                为防止误删任何一条笔记或拼图，系统不会自动覆盖。请对比以下摘要后手动二选一：
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={onCancel}
            aria-label="取消并关闭"
            className="w-8 h-8 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)] shrink-0 transition"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Two-column comparison */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {/* Local card */}
          <div
            className="panel-subtle rounded-2xl p-4 space-y-3 border"
            style={{ borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Laptop className="w-3.5 h-3.5" style={{ color: 'var(--tint-matcha)' }} />
                <span>本机当前数据</span>
              </div>
              <span
                className="text-[10px] font-mono px-2 py-0.5 rounded-full truncate max-w-[120px]"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--text-muted)',
                }}
              >
                {localDevice}
              </span>
            </div>
            <div className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
              已同步基准 rev {cloud.syncedRev} · 此时此刻
            </div>
            <dl className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
              {METRICS.map((m) => {
                const val = Number(conflict.local[m.key] ?? 0);
                return (
                  <div key={m.key} className="flex items-center justify-between text-xs">
                    <dt style={{ color: 'var(--text-muted)' }}>{m.label}</dt>
                    <dd className="font-mono tabular-nums font-medium">
                      {val.toLocaleString()} {m.unit}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>

          {/* Cloud card */}
          <div
            className="panel-subtle rounded-2xl p-4 space-y-3 border"
            style={{ borderColor: 'var(--tint-sky)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--tint-sky)' }} />
                <span>云端最新存档</span>
              </div>
              <span
                className="text-[10px] font-mono px-2 py-0.5 rounded-full truncate max-w-[120px]"
                style={{
                  backgroundColor: 'var(--tint-sky-soft, var(--surface-2))',
                  color: 'var(--tint-sky-ink, var(--text))',
                }}
              >
                {conflict.remote.device_name || '其他设备'}
              </span>
            </div>
            <div className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
              云端 rev {conflict.remote.cloud_rev} · {formatCloudTimestamp(conflict.remote.updated_at)}
            </div>
            <dl className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
              {METRICS.map((m) => {
                const val = Number(remoteSummary[m.key] ?? 0);
                return (
                  <div key={m.key} className="flex items-center justify-between text-xs">
                    <dt style={{ color: 'var(--text-muted)' }}>{m.label}</dt>
                    <dd className="font-mono tabular-nums font-medium">
                      {val.toLocaleString()} {m.unit}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={onCancel}
            className="btn-ghost px-4 py-2.5 rounded-xl text-xs font-medium order-3 sm:order-1"
          >
            取消（暂不覆盖）
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleForceUploadLocal()}
            className="btn-ghost px-4 py-2.5 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 order-2"
            style={{
              borderColor: 'var(--tint-coral)',
              color: 'var(--tint-coral-ink, #c94a4a)',
            }}
          >
            <CloudUpload className="w-3.5 h-3.5" />
            <span>{busyAction === 'push' ? '正在覆盖云端...' : '本地覆盖云端'}</span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleUseCloud()}
            className="btn-primary px-4 py-2.5 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 order-1 sm:order-3"
          >
            <CloudDownload className="w-3.5 h-3.5" />
            <span>{busyAction === 'pull' ? '正在恢复本地...' : '云端覆盖本地'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
