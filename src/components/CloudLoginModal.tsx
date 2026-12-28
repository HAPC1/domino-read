import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  Lock,
  LogIn,
  LogOut,
  Settings,
  X,
} from 'lucide-react';
import {
  autoFirstUploadIfCloudEmpty,
  cloud,
  CloudError,
  formatCloudErrorMessage,
  formatCloudTimestamp,
  isLocalDatabaseEmpty,
} from '../services/cloudSync';
import { broadcastTabEvent, withCloudSyncLock } from '../services/storageGuard';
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
    readingSkills,
    aiConfig,
    setCloudLoggedIn,
    setCloudMeta,
    setCloudHasConflict,
    setCloudOverBudget,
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
  const [busy, setBusy] = useState(false);
  const handleSafeClose = () => {
    if (!busy) onClose();
  };
  const dialogRef = useModalA11y<HTMLDivElement>(open, handleSafeClose);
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
        const [meta, caps, localEmpty] = await Promise.all([
          cloud.status(),
          cloud.capabilities().catch(() => null),
          isLocalDatabaseEmpty(),
        ]);
        setCloudMeta(meta);
        if (caps) setCapabilities(caps);

        // T2: If local device already has data AND cloud account already has saved content,
        // NEVER silently pull/overwrite — flag conflict so the two-choice modal pops up immediately!
        if (meta.cloud_rev > cloud.syncedRev && !localEmpty) {
          setCloudHasConflict(true);
          showToast('这台设备和云端都有内容，请选保留哪一份');
          onClose();
          return;
        }

        let firstUploadDone = false;
        // First-time upload ONLY when cloud account is empty (cloud_rev === 0) and local has data
        if (meta.cloud_rev === 0 && !localEmpty) {
          showToast('正在把这台设备的书和笔记存到云端…');
          try {
            let uploadResult: Awaited<ReturnType<typeof autoFirstUploadIfCloudEmpty>> | null = null;
            let acquired = false;
            for (let attempt = 0; attempt < 6; attempt++) {
              const run = await withCloudSyncLock(async () =>
                autoFirstUploadIfCloudEmpty(meta, {
                  readingSkills,
                  dailyGoal: aiConfig.dailyGoal,
                }),
              );
              if (!run.skipped) {
                uploadResult = run.result ?? null;
                acquired = true;
                break;
              }
              await new Promise((r) => setTimeout(r, 250));
            }
            if (!acquired) {
              // Another tab/foreground sync holds the lock; defer cleanly instead of bypassing lock
              useAppStore.getState().setCloudPending(true);
              firstUploadDone = true;
            }
            if (uploadResult?.overBudget) {
              setCloudOverBudget(true);
              showToast('这次内容太多，没能上传。可以去设置里点「清理大图片」');
              firstUploadDone = true;
            } else if (uploadResult?.uploaded) {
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
                skipped > 0
                  ? `书架已同步到云端（有 ${skipped} 本大文件书仅同步目录信息）`
                  : '书架和笔记已同步到云端',
              );
            } else if (uploadResult?.skippedTooLarge) {
              showToast(`有 ${uploadResult.skippedTooLarge} 本书太大，仅同步书名和进度`);
            }
          } catch (uploadErr) {
            showToast(
              uploadErr instanceof CloudError
                ? formatCloudErrorMessage(uploadErr)
                : '已登录，连上网后会自动同步',
            );
          }
        }

        if (!firstUploadDone) {
          showToast(
            authMode === 'register'
              ? `欢迎加入，${cleanUsername}`
              : '已连上云端账号',
          );
        }
      } catch {
        showToast('已登录，连上网后会自动同步');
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
    showToast('已退出云端账号（本机里的书和笔记都还在）');
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="cloud-login-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-md"
      style={{
        backgroundColor: 'rgba(20, 18, 16, 0.42)',
        paddingTop: 'max(var(--safe-top), 16px)',
        paddingBottom: 'max(var(--safe-bottom), 16px)',
      }}
      onClick={handleSafeClose}
    >
      <div
        className="w-full max-w-md rounded-[28px] p-5 sm:p-6 space-y-5 shadow-2xl max-h-[92dvh] overflow-y-auto modal-sheet-in"
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: cloudLoggedIn ? 'var(--tint-matcha-soft)' : 'var(--brand-soft)',
                color: cloudLoggedIn ? 'var(--tint-matcha-ink)' : 'var(--brand)',
              }}
            >
              {cloudLoggedIn ? <CheckCircle2 className="w-5 h-5" /> : <Cloud className="w-5 h-5" />}
            </div>
            <div>
              <h2 id="cloud-login-title" className="font-editorial text-lg font-semibold tracking-tight">
                {cloudLoggedIn
                  ? '云端同步已开启'
                  : authMode === 'register'
                    ? '注册一个新账号'
                    : '登录云端账号'}
              </h2>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {cloudLoggedIn
                  ? '换设备也能接着读，本机随时可以导出备份'
                  : '登录后自动同步书架、笔记，并开启云端 AI 伴读'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleSafeClose}
            className="w-8 h-8 rounded-full flex items-center justify-center transition-opacity hover:opacity-80 disabled:opacity-40"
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
              className="rounded-2xl p-4 space-y-2.5 text-xs"
              style={{
                backgroundColor: 'var(--surface-2)',
                border: '1px solid var(--border)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>当前账号</span>
                <span className="font-semibold">
                  {capabilities?.username ?? '已登录'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>同步状态</span>
                <span style={{ color: cloudHasConflict ? 'var(--semantic-danger)' : 'var(--tint-matcha-ink)' }}>
                  {cloudHasConflict ? '发现两边内容不同，待你二选一' : '已连接 · 自动同步中'}
                </span>
              </div>
              {cloudMeta?.updated_at && (
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--text-muted)' }}>最近同步</span>
                  <span>
                    {cloudMeta.device_name ? `${cloudMeta.device_name} · ` : ''}
                    {formatCloudTimestamp(cloudMeta.updated_at)}
                  </span>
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
                className="btn-brand flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Settings className="w-3.5 h-3.5" />
                去设置管理同步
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
                  className="py-2 rounded-lg text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: authMode === 'login' ? 'var(--surface)' : 'transparent',
                    color: authMode === 'login' ? 'var(--text)' : 'var(--text-muted)',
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
                  className="py-2 rounded-lg text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: authMode === 'register' ? 'var(--surface)' : 'transparent',
                    color: authMode === 'register' ? 'var(--text)' : 'var(--text-muted)',
                  }}
                >
                  注册新账号
                </button>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-semibold block" htmlFor="cloud-username">
                用户名
              </label>
              <input
                id="cloud-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="输入你的名字（字母或数字）"
                autoComplete="username"
                autoFocus
                className="input-field w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold block" htmlFor="cloud-password">
                {authMode === 'register' ? '设置密码（至少 8 位）' : '密码'}
              </label>
              <div className="relative">
                <input
                  id="cloud-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={authMode === 'register' ? '请设置 8 位以上密码' : '输入登录密码'}
                  autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
                  className="input-field w-full rounded-xl px-3.5 py-2.5 pr-11 text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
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
                className="rounded-xl px-3.5 py-2.5 text-xs font-medium"
                style={{
                  backgroundColor: 'var(--tint-coral-soft)',
                  color: 'var(--tint-coral-ink)',
                }}
              >
                {error}
              </div>
            )}

            {/* T11: Privacy disclosure */}
            <div
              className="rounded-2xl p-3 flex items-start gap-2 text-[11px] leading-relaxed"
              style={{
                backgroundColor: 'var(--surface-2)',
                color: 'var(--text-muted)',
              }}
            >
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--tint-matcha)' }} />
              <p>
                云端模式下，书正文与对话会存到云端服务器，并发送给云端 AI 用于回答；不会用于训练。
              </p>
            </div>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={busy || countdown > 0}
                className="btn-brand flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <LogIn className="w-4 h-4" />
                <span>
                  {busy
                    ? '正在连接…'
                    : countdown > 0
                      ? `请等 ${countdown} 秒`
                      : authMode === 'register'
                        ? '注册并开始使用'
                        : '登录并同步'}
                </span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="btn-ghost py-2.5 px-4 rounded-xl text-xs font-medium"
              >
                先不登录
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
