import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  LogIn,
  LogOut,
  Settings,
  X,
} from 'lucide-react';
import {
  cloud,
  CloudError,
  formatCloudErrorMessage,
  formatCloudTimestamp,
} from '../services/cloudSync';
import { autoFirstUploadIfCloudEmpty } from '../services/cloudSync';
import { withCloudSyncLock, broadcastTabEvent } from '../services/storageGuard';
import { db } from '../db/schema';
import { useAppStore } from '../store/useAppStore';
import { useModalA11y } from '../hooks/useModalA11y';
import {
  mapAuthError,
  useCountdown,
  validatePasswordRequired,
} from '../lib/authHelpers';

interface CloudLoginModalProps {
  open: boolean;
  onClose: () => void;
  onGoToSettings: () => void;
}

export function CloudLoginModal({
  open,
  onClose,
  onGoToSettings,
}: CloudLoginModalProps) {
  const {
    cloudLoggedIn,
    cloudMeta,
    cloudHasConflict,
    capabilities,
    setCloudLoggedIn,
    setCloudMeta,
    setCloudHasConflict,
    setCapabilities,
    setUsageMode,
    resetCloudState,
    markCloudSynced,
    showToast,
  } = useAppStore();

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [registerEnabled, setRegisterEnabled] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useModalA11y<HTMLDivElement>(true, onClose);
  const [busy, setBusy] = useState(false);
  const [countdown, startCountdown] = useCountdown();

  useEffect(() => {
    if (!open || cloudLoggedIn) return;
    cloud
      .authConfig()
      .then((cfg) => setRegisterEnabled(Boolean(cfg.register_enabled)))
      .catch(() => setRegisterEnabled(false));
  }, [open, cloudLoggedIn]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy || countdown > 0) return;
    setError(null);

    const cleanUsername = username.trim().toLowerCase();
    if (!cleanUsername) {
      setError('请输入用户名');
      return;
    }

    const passwordError = validatePasswordRequired(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    setBusy(true);
    try {
      if (authMode === 'register' && registerEnabled) {
        await cloud.register(cleanUsername, password);
      } else {
        await cloud.login(cleanUsername, password);
      }
      setCloudLoggedIn(true);
      setUsageMode('cloud');
      setPassword('');
      try {
        const [meta, caps] = await Promise.all([
          cloud.status(),
          cloud.capabilities().catch(() => null),
        ]);
        setCloudMeta(meta);
        if (caps) setCapabilities(caps);
        setCloudHasConflict(meta.cloud_rev !== cloud.syncedRev);

        let firstUploadDone = false;
        // v1.8 P0：云端为空（cloud_rev === 0）且本地有书/笔记 → 立即静默首传，无需手动点「立即同步」
        if (meta.cloud_rev === 0) {
          const [allBooks, puzzleCount] = await Promise.all([
            db.books.toArray(),
            db.puzzles.count(),
          ]);
          const localBooks = allBooks.filter((b) => !b.deletedAt).length;
          if (localBooks > 0 || puzzleCount > 0) {
            showToast(`正在将本机 ${localBooks} 本书与 ${puzzleCount} 块拼图上云…`);
            try {
              // 前台自动同步可能同时持有同步锁：短暂重试，避免首次登录被「跳过」吞掉
              let uploadResult: Awaited<ReturnType<typeof autoFirstUploadIfCloudEmpty>> | null = null;
              let acquired = false;
              for (let attempt = 0; attempt < 6; attempt++) {
                const run = await withCloudSyncLock(async () => autoFirstUploadIfCloudEmpty(meta));
                if (!run.skipped) {
                  uploadResult = run.result ?? null;
                  acquired = true;
                  break;
                }
                await new Promise((r) => setTimeout(r, 250));
              }
              if (!acquired) {
                // 锁被其他页面长期占用时，仍执行首传：expectedRev=0 受乐观锁保护，不会盲覆盖
                uploadResult = await autoFirstUploadIfCloudEmpty(meta);
              }
              if (uploadResult?.uploaded) {
                const latest = await cloud.status().catch(() => ({
                  cloud_rev: uploadResult?.cloudRev ?? meta.cloud_rev,
                  device_name: null,
                  updated_at: null,
                  summary: null,
                }));
                setCloudMeta(latest);
                markCloudSynced(latest);
                broadcastTabEvent('cloud_synced', { cloudRev: latest.cloud_rev });
                firstUploadDone = true;
                const skipped = uploadResult.skippedTooLarge ?? 0;
                showToast(
                  `已自动将本机书架上云${skipped > 0 ? `（${skipped} 本超 50MB 仅同步元数据）` : ''}`,
                );
              } else if (uploadResult?.skippedTooLarge) {
                showToast(`有 ${uploadResult.skippedTooLarge} 本书超过 50MB，将仅同步元数据`);
              }
            } catch (uploadErr) {
              showToast(
                uploadErr instanceof CloudError
                  ? formatCloudErrorMessage(uploadErr)
                  : '已登录，首传将在恢复网络后自动进行',
              );
            }
          }
        }

        if (!firstUploadDone) {
          showToast(
            authMode === 'register'
              ? `注册成功并已开启同步 · ${cleanUsername}`
              : '已连接云端同步',
          );
        }
      } catch {
        showToast('已登录，恢复网络后将自动同步');
      }
      onClose();
    } catch (err) {
      const message = mapAuthError(err);
      setError(message);
      if (err instanceof CloudError && err.code === 'AUTH_RATE_LIMITED') {
        const raw = err.extra?.retry_after_sec;
        startCountdown(typeof raw === 'number' && raw > 0 ? Math.round(raw) : 60);
      } else if (!(err instanceof CloudError)) {
        showToast(message);
      }
    } finally {
      setBusy(false);
    }
  }

  function handleLogout() {
    cloud.logout();
    resetCloudState();
    showToast('已锁定本机云同步（本地数据保留）');
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="cloud-login-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-md"
      style={{
        backgroundColor: 'rgba(15, 23, 42, 0.36)',
        paddingTop: 'max(var(--safe-top), 16px)',
        paddingBottom: 'max(var(--safe-bottom), 16px)',
      }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl p-5 sm:p-6 space-y-5 shadow-2xl max-h-[92dvh] overflow-y-auto"
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--line-subtle)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: cloudLoggedIn
                  ? 'var(--tint-matcha-soft)'
                  : 'var(--tint-sky-soft)',
                color: cloudLoggedIn
                  ? 'var(--tint-matcha-ink)'
                  : 'var(--tint-sky-ink)',
              }}
            >
              {cloudLoggedIn ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <Cloud className="w-4 h-4" />
              )}
            </div>
            <div>
              <h2 className="text-base font-semibold tracking-tight">
                {cloudLoggedIn ? '云端自动同步已开启' : authMode === 'register' ? '注册云端阅读账号' : '登录云端阅读账号'}
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {cloudLoggedIn
                  ? '跨设备自动同步已生效，可前往「设置」导出本地 JSON 备份'
                  : '登录后可多端同步进度与笔记，并使用内置云端 AI 伴读'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full flex items-center justify-center transition-opacity hover:opacity-80"
            style={{
              backgroundColor: 'var(--surface-2)',
              color: 'var(--text-muted)',
            }}
            aria-label="关闭登录弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {cloudLoggedIn ? (
          <div className="space-y-4">
            <div
              className="rounded-2xl p-4 space-y-2 text-xs"
              style={{
                backgroundColor: 'var(--surface-2)',
                border: '1px solid var(--line-subtle)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>当前状态</span>
                <span className="font-mono font-semibold">
                  {capabilities?.username ?? '已登录'} · {capabilities?.role === 'admin' ? '管理员' : '自动同步中'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>版本状态</span>
                <span className="font-mono">
                  已同步到第 {cloud.syncedRev} 版 · 云端最新第 {cloudMeta?.cloud_rev ?? '—'} 版
                </span>
              </div>
              {cloudMeta?.updated_at && (
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--text-muted)' }}>云端最近保存</span>
                  <span>
                    {cloudMeta.device_name ? `${cloudMeta.device_name} · ` : ''}
                    {formatCloudTimestamp(cloudMeta.updated_at)}
                  </span>
                </div>
              )}
              {cloudHasConflict && (
                <div
                  className="mt-2 rounded-xl px-3 py-2 text-[11px] font-medium"
                  style={{
                    backgroundColor: 'var(--tint-coral-soft)',
                    color: 'var(--tint-coral-ink)',
                  }}
                >
                  检测到云端与本机内容不一致，请前往设置选择「云端覆盖本地」或「上传同步」。
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoToSettings();
                }}
                className="btn-primary flex-1 py-2.5 px-4 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5"
              >
                <Settings className="w-3.5 h-3.5" />
                前往设置同步 / 恢复
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="py-2.5 px-4 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--tint-coral-ink)',
                }}
              >
                <LogOut className="w-3.5 h-3.5" />
                退出登录
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
            {registerEnabled && (
              <div
                className="grid grid-cols-2 gap-1 p-1 rounded-xl"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setError(null);
                  }}
                  className="py-1.5 rounded-lg text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: authMode === 'login' ? 'var(--surface)' : 'transparent',
                    color: authMode === 'login' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  登录已有账号
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('register');
                    setError(null);
                  }}
                  className="py-1.5 rounded-lg text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: authMode === 'register' ? 'var(--surface)' : 'transparent',
                    color: authMode === 'register' ? 'var(--text-primary)' : 'var(--text-muted)',
                  }}
                >
                  注册新账号
                </button>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-medium block" htmlFor="cloud-username">
                用户名
              </label>
              <input
                id="cloud-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="3-24 位小写字母、数字、_ . -"
                autoComplete="username"
                autoFocus
                className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none font-mono"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  border: '1px solid var(--line-subtle)',
                }}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium block" htmlFor="cloud-password">
                {authMode === 'register' ? '设置密码（8-128 位）' : '密码'}
              </label>
              <div className="relative">
                <input
                  id="cloud-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={authMode === 'register' ? '请设置 8 位以上密码' : '请输入登录密码'}
                  autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                  className="w-full rounded-xl px-3.5 py-2.5 pr-11 text-sm outline-none font-mono"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--line-subtle)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏口令' : '显示口令'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full inline-flex items-center justify-center"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl px-3 py-2 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--tint-coral-soft)',
                  color: 'var(--tint-coral-ink)',
                }}
              >
                {error}
              </div>
            )}

            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              输一次即可长期记住；解锁后自动同步云端书库与云端内置 AI，随时可在设置中导出本地 JSON 备份。
            </p>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={busy || countdown > 0}
                className="btn-primary flex-1 py-2.5 px-4 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>
                  {busy
                    ? '处理中…'
                    : countdown > 0
                      ? `请 ${countdown} 秒后重试`
                      : authMode === 'register'
                        ? '注册并开启同步'
                        : '登录并同步'}
                </span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="py-2.5 px-4 rounded-xl text-xs font-medium"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  color: 'var(--text-muted)',
                }}
              >
                暂不解锁
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
