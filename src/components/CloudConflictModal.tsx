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
  hydrateCloudBooksAfterPull,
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
  { key: 'dominoDays', label: '打卡天数', unit: '天' },
  { key: 'notes', label: '笔记条数', unit: '条' },
  { key: 'chars', label: '阅读字数', unit: '字' },
];

/**
 * T1: Manual two-way choice only.
 * Zero auto-merge, zero "智能合并" button, plain 10-year-old language.
 */
export function CloudConflictModal({
  conflict,
  onCancel,
  onResolved,
}: CloudConflictModalProps) {
  const {
    readingSkills,
    aiConfig,
    showToast,
    markCloudSynced,
    resetCloudState,
    setCloudOverBudget,
    setIndexingStatus,
    applySyncedSettings,
  } = useAppStore();
  const [busyAction, setBusyAction] = useState<'pull' | 'push' | null>(null);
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

  const suggested: 'pull' | 'push' =
    remoteOnly.length > 0 && localOnly.length === 0
      ? 'pull'
      : localOnly.length > 0 && remoteOnly.length === 0
        ? 'push'
        : Number(remoteSummary.books ?? 0) + Number(remoteSummary.puzzles ?? 0) >=
            Number(conflict.local.books ?? 0) + Number(conflict.local.puzzles ?? 0)
          ? 'pull'
          : 'push';

  const humanSummary =
    remoteOnly.length > 0 && localOnly.length === 0
      ? `云端的内容更多（${remoteOnly.join('、')}），建议用云端覆盖本机。`
      : localOnly.length > 0 && remoteOnly.length === 0
        ? `这台设备的内容更多（${localOnly.join('、')}），建议用本机覆盖云端。`
        : remoteOnly.length === 0 && localOnly.length === 0
          ? '两边内容数量差不多，请选你要保留的那一份。'
          : `两边各有新内容：本机${localOnly.join('、') || '无新增'}；云端${remoteOnly.join('、') || '无新增'}。请选你要保留哪一份。`;

  async function handleUseCloud() {
    if (busyAction) return;
    setBusyAction('pull');
    setHydrateHint(null);
    try {
      const lockRun = await withCloudSyncLock(async () => {
        const snap = await downloadAndApplyCloudSnapshot();
        if (!snap) return null;
        if (snap.syncedSettings) {
          applySyncedSettings(snap.syncedSettings);
        }
        await hydrateCloudBooksAfterPull(
          (done, total, title) => {
            setHydrateHint(`正在下载正文 (${done}/${total})《${title}》`);
          },
          (done, total, title) => {
            setIndexingStatus(done < total ? { active: true, done, total, title } : null);
          },
        );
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
        showToast('另一个窗口正在同步，请稍等一下再点');
        setBusyAction(null);
        setHydrateHint(null);
        return;
      }
      const snap = lockRun.result;
      if (!snap) {
        showToast('云端还没有保存过内容');
        setBusyAction(null);
        setHydrateHint(null);
        return;
      }
      showToast('已换成云端内容，马上刷新…');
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
        const prepared = await buildPreparedCloudSnapshot({
          readingSkills,
          dailyGoal: aiConfig.dailyGoal,
        });
        if (prepared.overBudget) {
          return { overBudget: true as const };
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
        showToast('另一个窗口正在同步，请稍等一下再点');
        setBusyAction(null);
        return;
      }
      if (lockRun.result?.overBudget) {
        setCloudOverBudget(true);
        showToast('这次内容太多，没能上传。请到设置里点「清理大图片」再试试');
        setBusyAction(null);
        return;
      }
      await onResolved();
      showToast('已把本机内容保存到云端');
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
        className="panel w-full max-w-xl rounded-[28px] p-5 sm:p-6 space-y-5 my-auto modal-sheet-in"
        style={{
          boxShadow: '0 24px 64px -16px rgba(0, 0, 0, 0.35)',
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 mt-0.5"
              style={{
                backgroundColor: 'var(--brand-soft)',
                color: 'var(--brand)',
              }}
            >
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="space-y-1 min-w-0">
              <h3 id="cloud-conflict-title" className="font-editorial text-lg font-semibold tracking-tight">
                这台设备和云端的内容不一样
              </h3>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                为了不弄丢你的书和笔记，系统不会擅自替换。请看看下面哪一份是你想要的，点一个按钮就行：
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
          className="rounded-2xl px-4 py-3 text-xs leading-relaxed border"
          style={{
            backgroundColor: 'var(--brand-soft)',
            borderColor: 'var(--brand-border)',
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
            style={{
              borderColor: suggested === 'push' ? 'var(--brand)' : 'var(--border)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Laptop className="w-4 h-4" style={{ color: 'var(--tint-matcha)' }} />
                <span>本机里的内容</span>
              </div>
              {suggested === 'push' && (
                <span
                  className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--brand)', color: 'var(--brand-ink)' }}
                >
                  推荐
                </span>
              )}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              当前设备（{localDevice}）
            </div>
            <dl className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
              {METRICS.map((m) => {
                const val = Number(conflict.local[m.key] ?? 0);
                return (
                  <div key={m.key} className="flex items-center justify-between text-xs">
                    <dt style={{ color: 'var(--text-muted)' }}>{m.label}</dt>
                    <dd className="font-mono tabular-nums font-semibold">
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
            style={{
              borderColor: suggested === 'pull' ? 'var(--brand)' : 'var(--border)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Smartphone className="w-4 h-4" style={{ color: 'var(--tint-sky)' }} />
                <span>云端存的内容</span>
              </div>
              {suggested === 'pull' && (
                <span
                  className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--brand)', color: 'var(--brand-ink)' }}
                >
                  推荐
                </span>
              )}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              来自 {conflict.remote.device_name || '其他设备'} · {formatCloudTimestamp(conflict.remote.updated_at)}
            </div>
            <dl className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
              {METRICS.map((m) => {
                const val = Number(remoteSummary[m.key] ?? 0);
                return (
                  <div key={m.key} className="flex items-center justify-between text-xs">
                    <dt style={{ color: 'var(--text-muted)' }}>{m.label}</dt>
                    <dd className="font-mono tabular-nums font-semibold">
                      {val.toLocaleString()} {m.unit}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        </div>

        {/* Plain-language consequence + 2 explicit choices + cancel */}
        <div className="space-y-2.5 pt-1">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleUseCloud()}
              className={`${suggested === 'pull' ? 'btn-brand' : 'btn-ghost'} px-4 py-3 rounded-2xl text-left transition flex flex-col gap-0.5 disabled:opacity-60`}
            >
              <span className="text-xs font-semibold inline-flex items-center gap-1.5">
                <CloudDownload className="w-4 h-4 shrink-0" />
                {busyAction === 'pull' ? hydrateHint || '正在换成云端内容…' : '用云端覆盖本机'}
              </span>
              <span
                className="text-[11px] opacity-80"
                style={{ color: suggested === 'pull' ? 'var(--brand-ink)' : 'var(--text-muted)' }}
              >
                这台设备现在的数据会被替换成云端这份
              </span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleForceUploadLocal()}
              className={`${suggested === 'push' ? 'btn-brand' : 'btn-ghost'} px-4 py-3 rounded-2xl text-left transition flex flex-col gap-0.5 disabled:opacity-60`}
            >
              <span className="text-xs font-semibold inline-flex items-center gap-1.5">
                <CloudUpload className="w-4 h-4 shrink-0" />
                {busyAction === 'push' ? '正在替换云端…' : '用本机覆盖云端'}
              </span>
              <span
                className="text-[11px] opacity-80"
                style={{ color: suggested === 'push' ? 'var(--brand-ink)' : 'var(--text-muted)' }}
              >
                云端现在的数据会被替换成这台设备这份
              </span>
            </button>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onCancel}
              className="btn-ghost px-4 py-2 rounded-xl text-xs font-medium"
            >
              先不选，稍后再说
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
