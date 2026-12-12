import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  LogIn,
  LogOut,
  Settings,
  UserPlus,
  X,
} from 'lucide-react';
import {
  cloud,
  CloudError,
  formatCloudTimestamp,
} from '../services/cloudSync';
import { useAppStore } from '../store/useAppStore';
import {
  mapAuthError,
  useAuthConfig,
  useCountdown,
  validatePassword,
  validatePasswordRequired,
  validateUsername,
} from '../lib/authHelpers';

interface CloudLoginModalProps {
  open: boolean;
  onClose: () => void;
  onGoToSettings: () => void;
}

type AuthMode = 'login' | 'register';

const AUTH_TABS: Array<{ key: AuthMode; label: string }> = [
  { key: 'login', label: '登录' },
  { key: 'register', label: '注册' },
];

export function CloudLoginModal({
  open,
  onClose,
  onGoToSettings,
}: CloudLoginModalProps) {
  const {
    cloudLoggedIn,
    cloudMeta,
    cloudHasConflict,
    setCloudLoggedIn,
    setCloudMeta,
    setCloudHasConflict,
    resetCloudState,
    showToast,
  } = useAppStore();

  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState('');
  const [signedInUser, setSignedInUser] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [countdown, startCountdown] = useCountdown();
  const { cfg, refresh } = useAuthConfig();

  if (!open) return null;

  // 配置拿不到时按「可注册」处理；服务端满了会用 REGISTER_FULL 明确拒绝
  const canRegister = cfg?.register_enabled !== false;

  function switchMode(next: AuthMode) {
    setMode(next);
    setError(null);
    setConfirmPassword('');
    if (next === 'register') refresh();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy || countdown > 0) return;
    setError(null);

    const usernameError =
      mode === 'register'
        ? validateUsername(username, cfg)
        : username.trim()
          ? null
          : '请输入用户名';
    if (usernameError) {
      setError(usernameError);
      return;
    }

    const passwordError =
      mode === 'register' ? validatePassword(password, cfg) : validatePasswordRequired(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    if (mode === 'register' && password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }

    setBusy(true);
    try {
      const res =
        mode === 'register'
          ? await cloud.register(username, password)
          : await cloud.login(username, password);
      setSignedInUser(res.username);
      setCloudLoggedIn(true);
      setPassword('');
      setConfirmPassword('');
      try {
        const meta = await cloud.status();
        setCloudMeta(meta);
        setCloudHasConflict(meta.cloud_rev !== cloud.syncedRev);
        showToast(
          mode === 'register'
            ? `注册成功，已自动登录 · ${res.username}`
            : `登录成功 · 云端 rev ${meta.cloud_rev}`,
        );
      } catch {
        showToast(
          mode === 'register' ? '注册成功，已自动登录' : '登录成功，云端状态将在恢复网络后自动刷新',
        );
      }
    } catch (err) {
      const message = mapAuthError(err, mode);
      setError(message);
      if (err instanceof CloudError && err.code === 'AUTH_RATE_LIMITED') {
        const raw = err.extra?.retry_after_sec;
        startCountdown(typeof raw === 'number' && raw > 0 ? Math.round(raw) : 60);
      } else if (err instanceof CloudError && err.code === 'REGISTER_FULL') {
        refresh();
      } else if (!(err instanceof CloudError)) {
        showToast(message);
      }
    } finally {
      setBusy(false);
    }
  }

  function handleLogout() {
    cloud.logout();
    setSignedInUser(null);
    resetCloudState();
    showToast('已退出云存档登录（本地数据保留）');
  }

  return (
    <div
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
                {cloudLoggedIn ? '云存档已连接' : '云存档'}
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {cloudLoggedIn
                  ? '可前往「设置」上传、恢复快照或解冲突'
                  : '登录后可在手机 / 平板 / 电脑间同步阅读进度'}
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
                  {signedInUser ? `${signedInUser} · 已认证` : '已登录'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>版本状态</span>
                <span className="font-mono">
                  本机 rev {cloud.syncedRev} · 云端 rev {cloudMeta?.cloud_rev ?? '—'}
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
                  检测到云端与本机版本不一致，请前往设置选择「云端覆盖本地」或「上传同步」。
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
            <div
              role="tablist"
              aria-label="登录或注册"
              className="flex p-1 rounded-xl"
              style={{ backgroundColor: 'var(--surface-2)' }}
            >
              {AUTH_TABS.map((tab) => {
                if (tab.key === 'register' && !canRegister) return null;
                const active = mode === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => switchMode(tab.key)}
                    className="flex-1 py-2 rounded-lg text-xs font-medium transition"
                    style={{
                      backgroundColor: active ? 'var(--surface)' : 'transparent',
                      color: active ? 'var(--text)' : 'var(--text-muted)',
                      boxShadow: active ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {mode === 'register' && cfg && (
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                注册名额有限（共 {cfg.max_users ?? 50} 个），先到先得。
              </p>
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
                placeholder="例如 your-name"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none font-mono"
                style={{
                  backgroundColor: 'var(--surface-2)',
                  border: '1px solid var(--line-subtle)',
                }}
              />
              {mode === 'register' && cfg && (
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {cfg.username_min ?? 3}-{cfg.username_max ?? 24} 位，字母、数字或 _ . -
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium block" htmlFor="cloud-password">
                密码
              </label>
              <div className="relative">
                <input
                  id="cloud-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? '至少 8 位' : '请输入密码'}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  className="w-full rounded-xl px-3.5 py-2.5 pr-11 text-sm outline-none font-mono"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--line-subtle)',
                  }}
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
              {mode === 'register' && cfg && (
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {cfg.password_min ?? 8}-{cfg.password_max ?? 128} 位。服务器只保存密码的加密哈希，无法找回，请务必记牢。
                </p>
              )}
              {mode === 'login' && (
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  老的邀请制账号直接输入原邀请码即可，登录成功后会自动升级为密码。
                </p>
              )}
            </div>

            {mode === 'register' && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium block" htmlFor="cloud-password-confirm">
                  确认密码
                </label>
                <input
                  id="cloud-password-confirm"
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="再输入一次"
                  autoComplete="new-password"
                  className="w-full rounded-xl px-3.5 py-2.5 text-sm outline-none font-mono"
                  style={{
                    backgroundColor: 'var(--surface-2)',
                    border: '1px solid var(--line-subtle)',
                  }}
                />
              </div>
            )}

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
              不登录也可完整离线使用本地书架与思考卡片；AI API Key 仅保留在本机，不会上传到云端。
            </p>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={busy || countdown > 0}
                className="btn-primary flex-1 py-2.5 px-4 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                {mode === 'register' ? (
                  <UserPlus className="w-3.5 h-3.5" />
                ) : (
                  <LogIn className="w-3.5 h-3.5" />
                )}
                <span>
                  {busy
                    ? mode === 'register'
                      ? '注册中…'
                      : '登录中…'
                    : countdown > 0
                      ? `请 ${countdown} 秒后重试`
                      : mode === 'register'
                        ? '注册并登录'
                        : '登录云存档'}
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
                暂不登录
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
