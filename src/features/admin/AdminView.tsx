import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  KeyRound,
  RefreshCw,
  Save,
  ScrollText,
  Search,
  Settings,
  Shield,
  Trash2,
  Users,
} from 'lucide-react';
import {
  cloud,
  CloudError,
  type AdminAuditLog,
  type AdminSettings,
  type AdminStats,
  type AdminUserRow,
} from '../../lib/domino-cloud';
import { formatBytesCompact } from '../../services/storageGuard';
import { formatDateTime } from '../../utils/date';
import { useAppStore } from '../../store/useAppStore';
import { useModalA11y } from '../../hooks/useModalA11y';

type AdminTab = 'stats' | 'users' | 'settings' | 'audit';

const AUDIT_ACTION_LABELS: Record<string, string> = {
  update_user: '更新用户',
  update_settings: '修改全局配置',
  reset_password: '重置密码',
  delete_user: '删除用户',
  delete_account: '自助注销',
  create_user: '新建用户',
};

export function AdminView() {
  const { capabilities, setTab, showToast } = useAppStore();
  const isAdmin = Boolean(capabilities?.features?.is_admin);

  const [activeTab, setActiveTab] = useState<AdminTab>('stats');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const [editingUser, setEditingUser] = useState<AdminUserRow | null>(null);
  const [quotaMbDraft, setQuotaMbDraft] = useState('');
  const [aiLimitDraft, setAiLimitDraft] = useState('');
  const [resetPwUser, setResetPwUser] = useState<AdminUserRow | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [deleteUserTarget, setDeleteUserTarget] = useState<AdminUserRow | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);
  const editQuotaDialogRef = useModalA11y<HTMLDivElement>(!!editingUser, () => setEditingUser(null));
  const resetPwDialogRef = useModalA11y<HTMLDivElement>(!!resetPwUser, () => setResetPwUser(null));
  const deleteUserDialogRef = useModalA11y<HTMLDivElement>(!!deleteUserTarget, () => {
    if (!deletingUser) setDeleteUserTarget(null);
  });
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);
  const [allowedModelsDraft, setAllowedModelsDraft] = useState('');

  const loadAll = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const [s, u, cfg, audit] = await Promise.all([
        cloud.adminStats(),
        cloud.adminListUsers(query, 50, 0),
        cloud.adminGetSettings(),
        cloud.adminAuditLogs(100).catch(() => ({ logs: [] as AdminAuditLog[] })),
      ]);
      setStats(s);
      setUsers(u.users);
      setUsersTotal(u.total);
      setSettings(cfg);
      setAllowedModelsDraft((cfg.allowed_models ?? []).join(', '));
      setAuditLogs(audit.logs ?? []);
    } catch (err) {
      const msg = err instanceof CloudError ? err.message : '加载管理数据失败';
      showToast(msg);
    } finally {
      setLoading(false);
    }
  }, [isAdmin, query, showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!isAdmin) {
    return (
      <div className="max-w-xl mx-auto px-4 py-12 text-center space-y-4">
        <Shield className="w-10 h-10 mx-auto opacity-60" />
        <h2 className="text-lg font-semibold">需要管理员权限</h2>
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
          当前账号无权访问管理后台。
        </p>
        <button
          type="button"
          onClick={() => setTab('bookshelf')}
          className="btn-primary px-4 py-2 rounded-xl text-xs font-medium"
        >
          返回书架
        </button>
      </div>
    );
  }

  async function handleToggleActive(u: AdminUserRow) {
    try {
      await cloud.adminUpdateUser(u.id, { is_active: !u.is_active });
      showToast(u.is_active ? `已停用 ${u.username}` : `已启用 ${u.username}`);
      await loadAll();
    } catch (err) {
      showToast(err instanceof CloudError ? err.message : '操作失败');
    }
  }

  async function handleToggleRole(u: AdminUserRow) {
    const nextRole = u.role === 'admin' ? 'user' : 'admin';
    try {
      await cloud.adminUpdateUser(u.id, { role: nextRole });
      showToast(`已将 ${u.username} 设为 ${nextRole}`);
      await loadAll();
    } catch (err) {
      showToast(err instanceof CloudError ? err.message : '操作失败');
    }
  }

  async function handleSaveUserQuota() {
    if (!editingUser) return;
    const maxBytes =
      quotaMbDraft.trim() === ''
        ? null
        : Math.max(0, Math.round(Number(quotaMbDraft) * 1024 * 1024));
    const aiLimit =
      aiLimitDraft.trim() === '' ? null : Math.max(0, Math.round(Number(aiLimitDraft)));
    if (
      (maxBytes !== null && Number.isNaN(maxBytes)) ||
      (aiLimit !== null && Number.isNaN(aiLimit))
    ) {
      showToast('请输入有效的数字（留空表示沿用全局默认）');
      return;
    }
    try {
      await cloud.adminUpdateUser(editingUser.id, {
        max_content_bytes: maxBytes,
        ai_daily_limit: aiLimit,
      });
      showToast(`已更新 ${editingUser.username} 的配额`);
      setEditingUser(null);
      await loadAll();
    } catch (err) {
      showToast(err instanceof CloudError ? err.message : '更新配额失败');
    }
  }

  async function handleResetPassword() {
    if (!resetPwUser) return;
    if (newPassword.length < 8 || newPassword.length > 128) {
      showToast('新密码长度需 8-128 位');
      return;
    }
    try {
      await cloud.adminResetPassword(resetPwUser.id, newPassword);
      showToast(`已重置 ${resetPwUser.username} 的密码并吊销旧登录态`);
      setResetPwUser(null);
      setNewPassword('');
    } catch (err) {
      showToast(err instanceof CloudError ? err.message : '重置失败');
    }
  }

  async function handleSaveSettings() {
    if (!settings) return;
    const allowedModels = allowedModelsDraft
      .split(/[,\n，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowedModels.length === 0 || allowedModels.length > 12) {
      showToast('请填写 1-12 个允许的模型 ID（逗号分隔）');
      return;
    }
    setSavingSettings(true);
    try {
      const updated = await cloud.adminPutSettings({
        ...settings,
        allowed_models: allowedModels,
      });
      setSettings(updated);
      setAllowedModelsDraft((updated.allowed_models ?? []).join(', '));
      showToast('全局配置已保存并立即生效');
      await loadAll();
    } catch (err) {
      showToast(err instanceof CloudError ? err.message : '保存配置失败');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleDeleteUser() {
    if (!deleteUserTarget) return;
    setDeletingUser(true);
    try {
      const res = await cloud.adminDeleteUser(deleteUserTarget.id);
      showToast(`已删除用户 ${res.username ?? deleteUserTarget.username} 并清理云端数据`);
      setDeleteUserTarget(null);
      await loadAll();
    } catch (err) {
      showToast(err instanceof CloudError ? err.message : '删除用户失败');
    } finally {
      setDeletingUser(false);
    }
  }

  return (
    <div
      className="max-w-4xl mx-auto px-4 sm:px-6 py-6 space-y-6 pb-28"
      style={{ paddingTop: 'max(var(--safe-top), 20px)' }}
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setTab('settings')}
            className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{
              backgroundColor: 'var(--surface)',
              border: '1px solid var(--line-subtle)',
            }}
            aria-label="返回设置"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-lg font-semibold tracking-tight flex items-center gap-2">
              <Shield className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <span>DominoRead 管理后台</span>
            </h1>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              用户权限、配额控制与全局系统配置
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
          style={{
            backgroundColor: 'var(--surface)',
            border: '1px solid var(--line-subtle)',
          }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>刷新</span>
        </button>
      </div>

      <div
        className="inline-flex p-1 rounded-2xl gap-1"
        style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--line-subtle)' }}
      >
        {(
          [
            { key: 'stats', label: '数据看板', icon: Activity },
            { key: 'users', label: `用户管理 (${usersTotal})`, icon: Users },
            { key: 'settings', label: '全局配置', icon: Settings },
            { key: 'audit', label: '审计日志', icon: ScrollText },
          ] as const
        ).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            className="px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            style={{
              backgroundColor: activeTab === key ? 'var(--accent)' : 'transparent',
              color: activeTab === key ? '#fff' : 'var(--text-muted)',
            }}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {activeTab === 'stats' && stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: '总用户数', value: String(stats.total_users), sub: `启用 ${stats.active_users}` },
            { label: '全站正文占用', value: formatBytesCompact(stats.total_storage_bytes), sub: 'book_contents' },
            { label: '云端快照数', value: String(stats.total_snapshots), sub: 'cloud_snapshots' },
            { label: '今日 AI 调用', value: String(stats.ai_calls_today), sub: '全站累计' },
          ].map((card) => (
            <div
              key={card.label}
              className="rounded-2xl p-4 space-y-1"
              style={{
                backgroundColor: 'var(--surface)',
                border: '1px solid var(--line-subtle)',
              }}
            >
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {card.label}
              </div>
              <div className="text-xl font-semibold font-mono">{card.value}</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {card.sub}
              </div>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'users' && (
        <div className="space-y-4">
          <div className="relative">
            <Search
              className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索用户名…"
              className="w-full rounded-xl pl-10 pr-4 py-2.5 text-sm outline-none"
              style={{
                backgroundColor: 'var(--surface)',
                border: '1px solid var(--line-subtle)',
              }}
            />
          </div>

          <div className="space-y-2.5">
            {users.map((u) => (
              <div
                key={u.id}
                className="rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                style={{
                  backgroundColor: 'var(--surface)',
                  border: '1px solid var(--line-subtle)',
                }}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold text-sm">{u.username}</span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-medium"
                      style={{
                        backgroundColor:
                          u.role === 'admin' ? 'var(--tint-sky-soft)' : 'var(--bg-subtle)',
                        color: u.role === 'admin' ? 'var(--tint-sky-ink)' : 'var(--text-muted)',
                      }}
                    >
                      {u.role === 'admin' ? '管理员' : '普通用户'}
                    </span>
                    {!u.is_active && (
                      <span
                        className="px-2 py-0.5 rounded-full text-[10px] font-medium"
                        style={{
                          backgroundColor: 'var(--tint-coral-soft)',
                          color: 'var(--tint-coral-ink)',
                        }}
                      >
                        已停用
                      </span>
                    )}
                  </div>
                  <div className="text-xs flex flex-wrap gap-3" style={{ color: 'var(--text-muted)' }}>
                    <span>
                      存储：{formatBytesCompact(u.used_bytes)} /{' '}
                      {u.max_content_bytes === null
                        ? '默认'
                        : u.max_content_bytes === 0
                          ? '不限'
                          : formatBytesCompact(u.max_content_bytes)}
                    </span>
                    <span>
                      今日 AI：{u.ai_today} /{' '}
                      {u.ai_daily_limit === null
                        ? '默认'
                        : u.ai_daily_limit === 0
                          ? '不限'
                          : u.ai_daily_limit}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingUser(u);
                      setQuotaMbDraft(
                        u.max_content_bytes === null
                          ? ''
                          : String(Math.round(u.max_content_bytes / (1024 * 1024))),
                      );
                      setAiLimitDraft(u.ai_daily_limit === null ? '' : String(u.ai_daily_limit));
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    调整配额
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetPwUser(u);
                      setNewPassword('');
                    }}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <KeyRound className="w-3 h-3" />
                    <span>重置密码</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleRole(u)}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    {u.role === 'admin' ? '设为普通用户' : '设为管理员'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleActive(u)}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-medium"
                    style={{
                      backgroundColor: u.is_active
                        ? 'var(--tint-coral-soft)'
                        : 'var(--tint-matcha-soft)',
                      color: u.is_active ? 'var(--tint-coral-ink)' : 'var(--tint-matcha-ink)',
                    }}
                  >
                    {u.is_active ? '停用' : '启用'}
                  </button>
                  {u.id !== capabilities?.user_id && (
                    <button
                      type="button"
                      onClick={() => setDeleteUserTarget(u)}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1"
                      style={{
                        backgroundColor: 'var(--tint-coral-soft)',
                        color: 'var(--tint-coral-ink)',
                      }}
                      title="永久删除该用户及其云端快照/正文/Token"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>删除</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'audit' && (
        <div
          className="rounded-2xl p-4 space-y-2"
          style={{
            backgroundColor: 'var(--surface)',
            border: '1px solid var(--line-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-medium">管理操作审计日志（最近 100 条，只读）</div>
            <span className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
              {auditLogs.length} 条
            </span>
          </div>
          {auditLogs.length === 0 ? (
            <p className="text-xs py-4 text-center" style={{ color: 'var(--text-muted)' }}>
              暂无管理操作记录
            </p>
          ) : (
            <div className="space-y-1.5">
              {auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-xl px-3 py-2 text-xs"
                  style={{ backgroundColor: 'var(--bg-subtle)' }}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {formatDateTime(log.created_at * 1000, true)}
                    </span>
                    <span className="font-medium">{log.admin_name || '管理员'}</span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-mono"
                      style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }}
                    >
                      {AUDIT_ACTION_LABELS[log.action] ?? log.action}
                    </span>
                    {log.target_name && (
                      <span style={{ color: 'var(--text-muted)' }}>→ {log.target_name}</span>
                    )}
                  </div>
                  <div className="mt-1 leading-relaxed">{log.summary}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'settings' && settings && (
        <div
          className="rounded-2xl p-5 space-y-4"
          style={{
            backgroundColor: 'var(--surface)',
            border: '1px solid var(--line-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium">开放公开注册</div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                开启后登录弹窗将显示注册标签页
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.register_enabled}
              onChange={(e) =>
                setSettings({ ...settings, register_enabled: e.target.checked })
              }
              className="w-4 h-4"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium">允许普通用户使用 BYOK（自带密钥）</div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                关闭时仅管理员可在设置页配置第三方 Base URL 与 API Key
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.allow_byok}
              onChange={(e) => setSettings({ ...settings, allow_byok: e.target.checked })}
              className="w-4 h-4"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
            <label className="space-y-1 text-xs">
              <span className="font-medium block">最大用户数上限（0 = 不限）</span>
              <input
                type="number"
                min={0}
                value={settings.max_users}
                onChange={(e) =>
                  setSettings({ ...settings, max_users: Math.max(0, Number(e.target.value) || 0) })
                }
                className="w-full rounded-xl px-3 py-2 text-sm font-mono"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--line-subtle)',
                }}
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium block">普通用户默认每日 AI 次数（0 = 不限）</span>
              <input
                type="number"
                min={0}
                value={settings.default_ai_daily_limit}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    default_ai_daily_limit: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full rounded-xl px-3 py-2 text-sm font-mono"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--line-subtle)',
                }}
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium block">普通用户默认存储上限（MB，0 = 不限）</span>
              <input
                type="number"
                min={0}
                value={Math.round(settings.default_max_content_bytes / (1024 * 1024))}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    default_max_content_bytes:
                      Math.max(0, Number(e.target.value) || 0) * 1024 * 1024,
                  })
                }
                className="w-full rounded-xl px-3 py-2 text-sm font-mono"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--line-subtle)',
                }}
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium block">全局默认云端 AI 模型</span>
              <input
                type="text"
                value={settings.default_ai_model}
                onChange={(e) =>
                  setSettings({ ...settings, default_ai_model: e.target.value })
                }
                className="w-full rounded-xl px-3 py-2 text-sm font-mono"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--line-subtle)',
                }}
              />
            </label>
          </div>

          <div className="space-y-1 text-xs">
            <span className="font-medium block">
              普通用户允许的云端模型白名单（逗号分隔，1-12 个模型 ID）
            </span>
            <input
              type="text"
              value={allowedModelsDraft}
              onChange={(e) => setAllowedModelsDraft(e.target.value)}
              placeholder="auto/deepseek-flash, auto/glm-5.3, auto/kimi-k3"
              className="w-full rounded-xl px-3 py-2 text-sm font-mono"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                border: '1px solid var(--line-subtle)',
              }}
            />
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              普通用户只能在白名单内切换云端模型；默认模型会自动纳入可用列表并排在最前。
            </p>
          </div>

          <div className="pt-2">
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => void handleSaveSettings()}
              className="btn-primary px-5 py-2.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingSettings ? '保存中…' : '保存全局配置'}</span>
            </button>
          </div>
        </div>
      )}

      {editingUser && (
        <div
          ref={editQuotaDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-quota-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"
        >
          <div
            className="w-full max-w-sm rounded-2xl p-5 space-y-4 shadow-xl"
            style={{
              backgroundColor: 'var(--surface)',
              border: '1px solid var(--line-subtle)',
            }}
          >
            <h3 id="admin-quota-title" className="text-sm font-semibold">
              调整 {editingUser.username} 配额
            </h3>
            <label className="block space-y-1 text-xs">
              <span>存储上限（MB，留空=默认，0=不限）</span>
              <input
                type="number"
                min={0}
                value={quotaMbDraft}
                onChange={(e) => setQuotaMbDraft(e.target.value)}
                placeholder="留空沿用全局默认"
                className="w-full rounded-xl px-3 py-2 text-sm font-mono"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--line-subtle)',
                }}
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span>每日 AI 次数（留空=默认，0=不限）</span>
              <input
                type="number"
                min={0}
                value={aiLimitDraft}
                onChange={(e) => setAiLimitDraft(e.target.value)}
                placeholder="留空沿用全局默认"
                className="w-full rounded-xl px-3 py-2 text-sm font-mono"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--line-subtle)',
                }}
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="px-3.5 py-2 rounded-xl text-xs"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleSaveUserQuota()}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {resetPwUser && (
        <div
          ref={resetPwDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-resetpw-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"
        >
          <div
            className="w-full max-w-sm rounded-2xl p-5 space-y-4 shadow-xl"
            style={{
              backgroundColor: 'var(--surface)',
              border: '1px solid var(--line-subtle)',
            }}
          >
            <h3 id="admin-resetpw-title" className="text-sm font-semibold">
              重置 {resetPwUser.username} 密码
            </h3>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="输入新密码（8-128 位）"
              className="w-full rounded-xl px-3 py-2 text-sm font-mono"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                border: '1px solid var(--line-subtle)',
              }}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetPwUser(null)}
                className="px-3.5 py-2 rounded-xl text-xs"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleResetPassword()}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium"
              >
                确认重置
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteUserTarget && (
        <div
          ref={deleteUserDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-delete-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"
        >
          <div
            className="w-full max-w-sm rounded-2xl p-5 space-y-4 shadow-xl"
            style={{
              backgroundColor: 'var(--surface)',
              border: '1px solid var(--line-subtle)',
            }}
          >
            <h3 id="admin-delete-title" className="text-sm font-semibold">
              删除用户 {deleteUserTarget.username}
            </h3>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              将级联删除该用户的云端快照、书籍正文、AI 用量记录与全部登录 Token，操作不可恢复。
              对方设备本地 IndexedDB 书库不会被清除，仍可离线阅读与导出。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deletingUser}
                onClick={() => setDeleteUserTarget(null)}
                className="px-3.5 py-2 rounded-xl text-xs"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              >
                取消
              </button>
              <button
                type="button"
                disabled={deletingUser}
                onClick={() => void handleDeleteUser()}
                className="px-4 py-2 rounded-xl text-xs font-medium text-white disabled:opacity-60"
                style={{ backgroundColor: '#b54949' }}
              >
                {deletingUser ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
