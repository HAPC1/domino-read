import { useState } from 'react';
import { AlertTriangle, CloudDownload, CloudUpload, GitMerge, Laptop, Smartphone, X } from 'lucide-react';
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
  hydrateCloudBooksAfterPull,
  mergeCloudAndLocalAndUpload,
  syncPendingBookContents,
} from '../services/cloudSync';
import { broadcastTabEvent, withCloudSyncLock } from '../services/storageGuard';
import { useModalA11y } from '../hooks/useModalA11y';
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
  const [busyAction, setBusyAction] = useState<'pull' | 'push' | 'merge' | null>(null);
  const [hydrateHint, setHydrateHint] = useState<string | null>(null);

  const localDevice = deviceName();
  const remoteSummary = conflict.remote.summary ?? {};
  const dialogRef = useModalA11y<HTMLDivElement>(true, () => {
    if (busyAction === null) onCancel();
  });

  const localOnly: string[] = [];
  const remoteOnly: string[] = [];
  for (const m of METRICS) {
    const l = Number(conflict.local[m.key] ?? 0);
    const r = Number(remoteSummary[m.key] ?? 0);
    const diff = r - l;
    if (diff > 0) remoteOnly.push(`${m.label}多 ${diff.toLocaleString()} ${m.unit}`);
    else if (diff < 0) localOnly.push(`${m.label}多 ${(-diff).toLocaleString()} ${m.unit}`);
  }
  const suggested: 'pull' | 'push' | 'merge' =
    remoteOnly.length > 0 && localOnly.length === 0
      ? 'pull'
      : localOnly.length > 0 && remoteOnly.length === 0
        ? 'push'
        : 'merge';
  const humanSummary =
    suggested === 'pull'
      ? `另一台设备（${conflict.remote.device_name || '其他设备'}）的内容比本机新：${remoteOnly.join('、')}。建议选择「云端覆盖本地」。`
      : suggested === 'push'
        ? `本机内容比云端新：${localOnly.join('、')}。建议选择「本地覆盖云端」。`
        : remoteOnly.length === 0 && localOnly.length === 0
          ? '两端内容量基本一致，建议「智能合并双方」。'
          : `两端各有新增：本机${localOnly.join('、') || '无更多'}；云端${remoteOnly.join('、')}。推荐「智能合并双方」。`;

  async function handleSmartMerge() {
    if (busyAction) return;
    setBusyAction('merge');
    setHydrateHint(null);
    try {
      const lockRun = await withCloudSyncLock(async () => {
        const res = await mergeCloudAndLocalAndUpload((label) => setHydrateHint(label));
        if (!res) return null;
        markCloudSynced({
          cloud_rev: res.cloudRev,
          device_name: localDevice,
          updated_at: res.updatedAt,
          summary: res.summary,
        });
        broadcastTabEvent('cloud_synced', {
          cloudRev: res.cloudRev,
          pulled: true,
        });
        return res;
      });
      if (lockRun.skipped) {
        showToast('另一标签页正在同步中，请稍后再试');
        setBusyAction(null);
        setHydrateHint(null);
        return;
      }
      if (!lockRun.result) {
        showToast('云端暂无可合并的存档');
        setBusyAction(null);
        setHydrateHint(null);
        return;
      }
      showToast('已智能合并双端数据并同步，正在刷新...');
      window.location.reload();
    } catch (err) {
      if (err instanceof CloudError && err.status === 401) {
        cloud.logout();
        resetCloudState();
      }
      showToast(formatCloudErrorMessage(err));
      setBusyAction(null);
      setHydrateHint(null);
    }
  }

  async function handleUseCloud() {
    if (busyAction) return;
    setBusyAction('pull');
    setHydrateHint(null);
    try {
      const lockRun = await withCloudSyncLock(async () => {
        const snap = await downloadAndApplyCloudSnapshot();
        if (!snap) return null;
        await hydrateCloudBooksAfterPull((done, total, title) => {
          setHydrateHint(`正在拉取正文 (${done}/${total})《${title}》`);
        });
        markCloudSynced({
          cloud_rev: snap.cloud_rev,
          device_name: snap.device_name,
          updated_at: snap.updated_at,
          summary: snap.summary,
        });
        broadcastTabEvent('cloud_synced', {
          cloudRev: snap.cloud_rev,
          pulled: true,
        });
        return snap;
      });
      if (lockRun.skipped) {
        showToast('另一标签页正在同步中，请稍后再试');
        setBusyAction(null);
        setHydrateHint(null);
        return;
      }
      const snap = lockRun.result;
      if (!snap) {
        showToast('云端暂无可恢复的快照');
        setBusyAction(null);
        setHydrateHint(null);
        return;
      }
      showToast('已从云端恢复本地数据，正在刷新...');
      window.location.reload();
    } catch (err) {
      if (err instanceof CloudError && err.status === 401) {
        cloud.logout();
        resetCloudState();
      }
      showToast(formatCloudErrorMessage(err));
      setBusyAction(null);
      setHydrateHint(null);
    }
  }

  async function handleForceUploadLocal() {
    if (busyAction) return;
    setBusyAction('push');
    try {
      const lockRun = await withCloudSyncLock(async () => {
        await syncPendingBookContents();
        const prepared = await buildPreparedCloudSnapshot();
        if (prepared.overBudget) {
          return { overBudget: true as const, bytes: prepared.bytes };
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
        return { overBudget: false as const, cloudRev: res.cloud_rev };
      });
      if (lockRun.skipped) {
        showToast('另一标签页正在同步中，请稍后再试');
        setBusyAction(null);
        return;
      }
      if (lockRun.result?.overBudget) {
        showToast(
          `存档仍有 ${(lockRun.result.bytes / 1048576).toFixed(1)} MB，请精简后再覆盖云端`,
        );
        setBusyAction(null);
        return;
      }
      await onResolved();
      showToast('已用本机覆盖云端');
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
      ref={dialogRef}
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

        <div
          className="rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed border"
          style={{
            backgroundColor: 'var(--tint-butter-soft)',
            borderColor: 'var(--tint-butter-ink)',
            color: 'var(--text)',
          }}
        >
          {humanSummary}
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
              本机当前 · 已同步到 {cloud.syncedRev} 版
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
              第 {conflict.remote.cloud_rev} 版 · {formatCloudTimestamp(conflict.remote.updated_at)}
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

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={onCancel}
            className="btn-ghost px-3.5 py-2.5 rounded-xl text-xs font-medium order-4 sm:order-1"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleForceUploadLocal()}
            className={`${suggested === 'push' ? 'btn-primary' : 'btn-ghost'} px-3.5 py-2.5 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 order-3 sm:order-2`}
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
            className={`${suggested === 'pull' ? 'btn-primary' : 'btn-ghost'} px-3.5 py-2.5 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 order-2 sm:order-3`}
          >
            <CloudDownload className="w-3.5 h-3.5" />
            <span>
              {busyAction === 'pull' ? hydrateHint || '正在恢复本地...' : '云端覆盖本地'}
            </span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleSmartMerge()}
            className={`${suggested === 'merge' ? 'btn-primary' : 'btn-ghost'} px-4 py-2.5 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 order-1 sm:order-4`}
          >
            <GitMerge className="w-3.5 h-3.5" />
            <span>
              {busyAction === 'merge' ? hydrateHint || '正在智能合并...' : '智能合并双方（推荐）'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
