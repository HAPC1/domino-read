import { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  Cloud,
  CloudOff,
  Download,
  LogOut,
  Plus,
  Puzzle as PuzzleIcon,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { CloudConflictModal } from '../../components/CloudConflictModal';
import {
  CURATED_READING_SKILLS,
  READING_SKILL_CATEGORIES,
  type ReadingSkillCategory,
} from '../../data/readingSkills';
import { clearAllLocalData, ensureSeedData, seedPublicDomainBooks } from '../../db/repository';
import { db } from '../../db/schema';
import { requestChatCompletion } from '../../services/ai';
import {
  buildPreparedCloudSnapshot,
  cloud,
  CloudError,
  computeLocalCloudSummary,
  type ConflictState,
  deviceName,
  formatCloudErrorMessage,
  formatCloudTimestamp,
  syncPendingBookContents,
} from '../../services/cloudSync';
import { DEFAULT_READING_SKILLS, useAppStore } from '../../store/useAppStore';
import type { BackupPayload } from '../../types/domino';
import {
  downloadBackupFile,
  exportLocalBackup,
  getDaysSinceLastBackup,
  importLocalBackup,
} from '../../utils/backup';

interface SettingsViewProps {
  onDataChanged: () => Promise<void>;
}

export function SettingsView({ onDataChanged }: SettingsViewProps) {
  const {
    aiConfig,
    setAIConfig,
    readingSkills,
    addReadingSkill,
    toggleCuratedSkill,
    removeReadingSkill,
    setReadingSkills,
    resetLocalPreferences,
    showToast,
    cloudLoggedIn,
    cloudMeta,
    cloudHasConflict,
    cloudPending,
    setCloudLoggedIn,
    setCloudMeta,
    setCloudHasConflict,
    setCloudPending,
    markCloudSynced,
    resetCloudState,
  } = useAppStore();

  const [baseUrl, setBaseUrl] = useState(aiConfig.baseUrl);
  const [apiKey, setApiKey] = useState(aiConfig.apiKey);
  const [model, setModel] = useState(aiConfig.model);
  const [embeddingModel, setEmbeddingModel] = useState(aiConfig.embeddingModel || '');
  const [dailyGoal, setDailyGoal] = useState(aiConfig.dailyGoal);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');

  const [cloudUser, setCloudUser] = useState('');
  const [cloudInvite, setCloudInvite] = useState('');
  const [cloudBusy, setCloudBusy] = useState(false);
  const [conflictState, setConflictState] = useState<ConflictState | null>(null);

  const [skillName, setSkillName] = useState('');
  const [skillPrompt, setSkillPrompt] = useState('');
  const [skillCategory, setSkillCategory] = useState<'全部' | ReadingSkillCategory>('全部');
  const [confirmClear, setConfirmClear] = useState(false);
  const [daysSinceBackup, setDaysSinceBackup] = useState<number | null>(() =>
    getDaysSinceLastBackup(),
  );
  const [localStats, setLocalStats] = useState({ books: 0, puzzles: 0 });

  const refreshStats = async () => {
    const [allBooks, puzzleCount] = await Promise.all([
      db.books.toArray(),
      db.puzzles.count(),
    ]);
    setLocalStats({
      books: allBooks.filter((b) => !b.deletedAt).length,
      puzzles: puzzleCount,
    });
  };

  useEffect(() => {
    void refreshStats();
  }, [daysSinceBackup]);

  useEffect(() => {
    if (!cloud.loggedIn) return;
    let active = true;
    void cloud
      .status()
      .then((meta) => {
        if (!active) return;
        setCloudLoggedIn(true);
        setCloudMeta(meta);
        if (meta.cloud_rev !== cloud.syncedRev) {
          setCloudHasConflict(true);
        }
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof CloudError && err.status === 401) {
          resetCloudState();
        }
      });
    return () => {
      active = false;
    };
  }, [cloudLoggedIn, resetCloudState, setCloudHasConflict, setCloudLoggedIn, setCloudMeta]);

  function handleSaveAI(e: React.FormEvent) {
    e.preventDefault();
    setAIConfig({
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      model: model.trim(),
      embeddingModel: embeddingModel.trim(),
      dailyGoal: Math.max(100, Number(dailyGoal) || 1500),
    });
    showToast('AI 与阅读配置已保存');
  }

  async function handleTestAI() {
    if (!apiKey.trim() && !cloud.loggedIn) {
      showToast('请先填写 API Key，或登录云存档使用公共测试 AI');
      return;
    }
    showToast(apiKey.trim() ? '正在测试连接...' : '正在测试公共 AI 网关...');
    try {
      const reply = await requestChatCompletion(
        {
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          dailyGoal,
        },
        [{ role: 'user', content: '回复 OK' }],
      );
      showToast(`连接成功：${(reply || 'OK').slice(0, 24)}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '连接失败');
    }
  }

  async function handleCloudLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!cloudUser.trim() || !cloudInvite.trim()) {
      showToast('请输入用户名和邀请码');
      return;
    }
    setCloudBusy(true);
    try {
      await cloud.login(cloudUser, cloudInvite);
      const meta = await cloud.status();
      setCloudLoggedIn(true);
      setCloudMeta(meta);
      setCloudInvite('');
      if (meta.cloud_rev !== cloud.syncedRev) {
        setCloudHasConflict(true);
      } else {
        setCloudHasConflict(false);
      }
      showToast(`登录成功 · 云端 rev ${meta.cloud_rev}`);
    } catch (err) {
      if (err instanceof CloudError && err.status === 401) {
        showToast(err.message || '用户名或邀请码无效');
      } else {
        showToast(formatCloudErrorMessage(err));
      }
    } finally {
      setCloudBusy(false);
    }
  }

  async function handleCloudRefreshStatus() {
    if (!cloud.loggedIn || cloudBusy) return;
    setCloudBusy(true);
    try {
      const meta = await cloud.status();
      setCloudMeta(meta);
      if (meta.cloud_rev !== cloud.syncedRev) {
        setCloudHasConflict(true);
        showToast(`发现云端版本 rev ${meta.cloud_rev}（本机基准 ${cloud.syncedRev}）`);
      } else {
        setCloudHasConflict(false);
        showToast(`云端已是最新 · rev ${meta.cloud_rev}`);
      }
    } catch (err) {
      if (err instanceof CloudError && err.status === 401) {
        cloud.logout();
        resetCloudState();
        showToast('登录已失效，请重新登录');
      } else {
        showToast(formatCloudErrorMessage(err));
      }
    } finally {
      setCloudBusy(false);
    }
  }

  async function handleCloudSync() {
    if (!cloud.loggedIn || cloudBusy) return;
    setCloudBusy(true);
    let localSummary = await computeLocalCloudSummary();
    try {
      const remote = await cloud.status();
      setCloudMeta(remote);

      if (remote.cloud_rev !== cloud.syncedRev) {
        setCloudHasConflict(true);
        setConflictState({ local: localSummary, remote });
        return;
      }

      const contentRes = await syncPendingBookContents();
      if (contentRes.skippedTooLarge > 0) {
        showToast(`有 ${contentRes.skippedTooLarge} 本书超过 15MB，将仅同步元数据`);
      }

      const prepared = await buildPreparedCloudSnapshot();
      localSummary = prepared.summary;
      if (prepared.overBudget) {
        showToast(
          `存档仍有 ${(prepared.bytes / 1048576).toFixed(1)} MB（上限 8MB），请先精简数据`,
        );
        return;
      }

      const res = await cloud.upload({
        payload: prepared.payload,
        summary: prepared.summary,
        expectedRev: cloud.syncedRev,
      });
      const latest = await cloud.status().catch(() => ({
        cloud_rev: res.cloud_rev,
        device_name: deviceName(),
        updated_at: res.updated_at,
        summary: prepared.summary,
      }));
      markCloudSynced(latest);
      await refreshStats();
      showToast(`已上传 · rev ${res.cloud_rev}`);
    } catch (err) {
      if (err instanceof CloudError && err.code === 'CONFLICT_REV' && err.cloud) {
        setCloudMeta(err.cloud);
        setCloudHasConflict(true);
        setConflictState({ local: localSummary, remote: err.cloud });
      } else if (err instanceof CloudError && err.status === 413) {
        showToast(err.message || '存档超过服务端 8MB 上限');
      } else if (err instanceof CloudError && err.status === 401) {
        showToast('登录已失效，请重新登录');
        cloud.logout();
        resetCloudState();
      } else {
        setCloudPending(true);
        showToast('网络异常，稍后重试');
      }
    } finally {
      setCloudBusy(false);
    }
  }

  function handleCloudLogout() {
    cloud.logout();
    resetCloudState();
    setConflictState(null);
    showToast('已退出云存档（本地数据完好保留）');
  }

  async function handleForceRefreshCache() {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
      }
    } finally {
      window.location.reload();
    }
  }

  function handleAddSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!skillName.trim() || !skillPrompt.trim()) {
      showToast('请填写技能名称和提示词');
      return;
    }
    addReadingSkill({ name: skillName, prompt: skillPrompt });
    setSkillName('');
    setSkillPrompt('');
    showToast('已添加阅读快捷技能');
  }

  async function handleExport() {
    const payload = await exportLocalBackup(readingSkills);
    downloadBackupFile(payload);
    setDaysSinceBackup(0);
    showToast('本地 JSON 备份包已导出');
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const payload = JSON.parse(await file.text()) as BackupPayload;
      const res = await importLocalBackup(payload, importMode);
      if (res.readingSkills?.length) {
        setReadingSkills(res.readingSkills);
      }
      await onDataChanged();
      await refreshStats();
      showToast(
        importMode === 'replace'
          ? '已覆盖恢复本地备份（含书目与思考卡片）'
          : '已合并恢复本地备份',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入失败');
    } finally {
      e.target.value = '';
    }
  }

  async function handleClearAll() {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    await clearAllLocalData();
    resetLocalPreferences();
    setBaseUrl('https://api.openai.com/v1');
    setApiKey('');
    setModel('gpt-4o-mini');
    setEmbeddingModel('');
    setDailyGoal(1500);
    setConfirmClear(false);
    await onDataChanged();
    await refreshStats();
    showToast('已清空本地 IndexedDB 与偏好设置');
  }

  async function handleRestoreSample() {
    await ensureSeedData();
    await seedPublicDomainBooks(true);
    await onDataChanged();
    await refreshStats();
    showToast('已恢复内置示例书与 6 本公版经典');
  }

  const needsBackupNudge = daysSinceBackup === null || daysSinceBackup >= 7;

  return (
    <section className="space-y-5 max-w-2xl">
      <div className="space-y-1">
        <h2 className="text-xl font-semibold tracking-tight">设置与本地备份</h2>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          纯本地运行，BYOK 模型密钥与备份数据完全归你掌控
        </p>
      </div>

      {/* Local Data Status Pill Card (Hardcover × Tiimo) */}
      <div className="panel rounded-[24px] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full font-mono tabular-nums"
            style={{ backgroundColor: 'var(--surface-2)' }}
          >
            <BookOpen className="w-3.5 h-3.5" style={{ color: 'var(--tint-sky)' }} />
            <span>{localStats.books} 本藏书</span>
          </span>
          <span
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full font-mono tabular-nums"
            style={{ backgroundColor: 'var(--surface-2)' }}
          >
            <PuzzleIcon className="w-3.5 h-3.5" style={{ color: 'var(--tint-lilac)' }} />
            <span>{localStats.puzzles} 块拼图</span>
          </span>
        </div>

        <span
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium"
          style={{
            backgroundColor: needsBackupNudge
              ? 'var(--tint-butter-soft)'
              : 'var(--tint-matcha-soft)',
            color: needsBackupNudge
              ? 'var(--tint-butter-ink)'
              : 'var(--tint-matcha-ink)',
          }}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>
            {daysSinceBackup === null
              ? '建议导出首次备份'
              : daysSinceBackup === 0
                ? '今日已备份'
                : `距上次备份 ${daysSinceBackup} 天`}
          </span>
        </span>
      </div>

      {/* BYOK AI Config */}
      <form onSubmit={handleSaveAI} className="panel rounded-[24px] p-5 sm:p-6 space-y-4">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold">BYOK AI 接口</h3>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            直连 OpenAI / DeepSeek / Gemini 等兼容端点；留空时保持本地体验模式。
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            Base URL
          </label>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.openai.com/v1"
            className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            API Key
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="sk-..."
            className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1.5">
            <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              模型名称
            </label>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gpt-4o-mini / deepseek-chat"
              className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              每日阅读目标（字）
            </label>
            <input
              type="number"
              min={100}
              step={100}
              value={dailyGoal}
              onChange={(e) => setDailyGoal(Number(e.target.value) || 1500)}
              className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            向量 Embedding 模型（可选，用于混合语义检索）
          </label>
          <input
            value={embeddingModel}
            onChange={(e) => setEmbeddingModel(e.target.value)}
            placeholder="留空则使用纯本地 BM25；可填 text-embedding-3-small"
            className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
          />
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <button type="submit" className="btn-primary px-4 py-2 rounded-xl text-xs font-medium">
            保存设置
          </button>
          <button
            type="button"
            onClick={() => void handleTestAI()}
            className="btn-ghost px-3.5 py-2 rounded-xl text-xs"
          >
            测试连接
          </button>
        </div>
      </form>

      {/* Cloud Sync Section */}
      <div className="panel rounded-[24px] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Cloud className="w-4 h-4" style={{ color: 'var(--tint-sky)' }} />
              <h3 className="text-sm font-semibold">云存档与多设备同步</h3>
              {cloudLoggedIn && cloudHasConflict && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium"
                  style={{
                    backgroundColor: 'var(--tint-coral-soft, rgba(212, 122, 122, 0.16))',
                    color: 'var(--tint-coral-ink, #c94a4a)',
                  }}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-current" />
                  版本冲突待处理
                </span>
              )}
              {cloudLoggedIn && !cloudHasConflict && cloudPending && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium"
                  style={{
                    backgroundColor: 'var(--tint-butter-soft)',
                    color: 'var(--tint-butter-ink)',
                  }}
                >
                  待同步
                </span>
              )}
            </div>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {cloudLoggedIn
                ? `本机设备：${deviceName()} · 整体快照 + 冲突人工二选一，绝不自动覆盖`
                : '登录后可在多台设备间同步（数据仍以本机为准）'}
            </p>
          </div>
          {cloudLoggedIn && (
            <button
              type="button"
              onClick={handleCloudLogout}
              className="btn-ghost px-2.5 py-1.5 rounded-lg text-[11px] inline-flex items-center gap-1 shrink-0"
            >
              <LogOut className="w-3 h-3" />
              <span>退出登录</span>
            </button>
          )}
        </div>

        {!cloudLoggedIn ? (
          <form onSubmit={(e) => void handleCloudLogin(e)} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  用户名
                </label>
                <input
                  value={cloudUser}
                  onChange={(e) => setCloudUser(e.target.value)}
                  placeholder="例如 yubai"
                  autoComplete="username"
                  className="input-field w-full px-3 py-2 rounded-xl text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  邀请码
                </label>
                <input
                  type="password"
                  value={cloudInvite}
                  onChange={(e) => setCloudInvite(e.target.value)}
                  placeholder="请输入邀请码"
                  autoComplete="current-password"
                  className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={cloudBusy}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>{cloudBusy ? '登录中...' : '登录云存档'}</span>
              </button>
              <span className="text-[11px] inline-flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                <CloudOff className="w-3 h-3" />
                <span>未登录仍 100% 纯本地运行</span>
              </span>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <div
              className="panel-subtle rounded-xl px-3.5 py-2.5 text-xs leading-relaxed flex items-start gap-2"
              style={{ color: 'var(--text-main)' }}
            >
              {cloudHasConflict ? (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: '#c94a4a' }} />
              ) : (
                <Cloud className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-sky)' }} />
              )}
              <span className="font-mono text-[11px] break-all">
                {cloudMeta
                  ? cloudMeta.cloud_rev === 0 && !cloudMeta.updated_at
                    ? `云端 rev 0 · 尚无云端存档，点击「立即同步」上传本机数据（本机基准 rev ${cloud.syncedRev}）`
                    : `云端 rev ${cloudMeta.cloud_rev} · 由 ${cloudMeta.device_name || '未知设备'} 于 ${formatCloudTimestamp(cloudMeta.updated_at)} 上传 · ${cloudMeta.summary?.books ?? 0} 本书 / ${cloudMeta.summary?.puzzles ?? 0} 拼图 / ${cloudMeta.summary?.dominoDays ?? 0} 天`
                  : `正在获取云端状态…（本机基准 rev ${cloud.syncedRev}）`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={cloudBusy}
                onClick={() => void handleCloudSync()}
                className="btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${cloudBusy ? 'animate-spin' : ''}`} />
                <span>
                  {cloudBusy
                    ? '同步中...'
                    : cloudHasConflict
                      ? '处理冲突 / 同步'
                      : '立即同步'}
                </span>
              </button>
              <button
                type="button"
                disabled={cloudBusy}
                onClick={() => void handleCloudRefreshStatus()}
                className="btn-ghost px-3.5 py-2 rounded-xl text-xs"
              >
                检查更新
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Reading Skills */}
      <div className="panel rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold">阅读快捷技能（Reading Skills）</h3>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              在阅读器 AI 面板一键触发的精读指令，支持自定义扩充。
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setReadingSkills(DEFAULT_READING_SKILLS);
              showToast('已恢复默认技能');
            }}
            className="btn-ghost px-2.5 py-1.5 rounded-lg text-[11px] inline-flex items-center gap-1 shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>恢复默认</span>
          </button>
        </div>

        <div className="space-y-2">
          {readingSkills.map((skill) => (
            <div
              key={skill.id}
              className="panel-subtle rounded-xl px-3.5 py-2.5 flex items-start justify-between gap-3"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold">{skill.name}</span>
                  {skill.category && (
                    <span
                      className="px-1.5 py-0.5 rounded-md text-[10px]"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      {skill.category}
                    </span>
                  )}
                </div>
                <div
                  className="text-[11px] leading-relaxed"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {skill.prompt}
                </div>
              </div>
              <button
                type="button"
                onClick={() => removeReadingSkill(skill.id)}
                className="p-1.5 rounded-lg text-xs shrink-0 hover:opacity-80"
                style={{ color: 'var(--text-muted)' }}
                title="移除技能"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Curated Reading Skill Library */}
        <div className="pt-2 border-t space-y-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>精选阅读技能库</span>
              <span className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>
                （点击一键启用或停用，共 {CURATED_READING_SKILLS.length} 个）
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {(['全部', ...READING_SKILL_CATEGORIES] as const).map((cat) => {
              const active = skillCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSkillCategory(cat)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 border transition"
                  style={{
                    backgroundColor: active ? 'var(--accent)' : 'var(--surface-2)',
                    color: active ? 'var(--accent-fg)' : 'var(--text-muted)',
                    borderColor: active ? 'var(--accent)' : 'var(--border)',
                  }}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {CURATED_READING_SKILLS.filter(
              (item) => skillCategory === '全部' || item.category === skillCategory,
            ).map((item) => {
              const enabled = readingSkills.some((s) => s.id === item.id);
              return (
                <div
                  key={item.id}
                  className="panel-subtle rounded-xl p-3 flex flex-col justify-between gap-2.5 border"
                  style={{
                    borderColor: enabled ? 'var(--accent)' : 'var(--border)',
                  }}
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{item.name}</span>
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] shrink-0"
                        style={{
                          backgroundColor: 'var(--surface-2)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        {item.category}
                      </span>
                    </div>
                    <p className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                      {item.description}
                    </p>
                  </div>
                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        if (enabled && readingSkills.length <= 1) {
                          showToast('至少保留 1 个阅读技能');
                          return;
                        }
                        const added = toggleCuratedSkill(item);
                        showToast(added ? `已启用「${item.name}」` : `已停用「${item.name}」`);
                      }}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition"
                      style={{
                        backgroundColor: enabled ? 'var(--accent)' : 'var(--surface-2)',
                        color: enabled ? 'var(--accent-fg)' : 'var(--text-main)',
                      }}
                    >
                      {enabled ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>已启用</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-3 h-3" />
                          <span>启用</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <form onSubmit={handleAddSkill} className="space-y-2.5 pt-1">
          <div className="grid grid-cols-1 sm:grid-cols-[140px_minmax(0,1fr)] gap-2">
            <input
              value={skillName}
              onChange={(e) => setSkillName(e.target.value)}
              placeholder="技能名称（如：金句提炼）"
              className="input-field px-3 py-2 rounded-xl text-xs"
            />
            <input
              value={skillPrompt}
              onChange={(e) => setSkillPrompt(e.target.value)}
              placeholder="输入触发提示词..."
              className="input-field px-3 py-2 rounded-xl text-xs"
            />
          </div>
          <button
            type="submit"
            className="btn-ghost px-3.5 py-2 rounded-xl text-xs inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新增技能</span>
          </button>
        </form>
      </div>

      {/* Backup & Data Management */}
      <div className="panel rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">本地 JSON 备份包与数据管理</h3>
            <span
              className="text-[11px] px-2.5 py-0.5 rounded-full font-mono"
              style={{
                backgroundColor:
                  daysSinceBackup === null || daysSinceBackup >= 7
                    ? 'var(--accent-soft)'
                    : 'var(--sage-soft)',
                color:
                  daysSinceBackup === null || daysSinceBackup >= 7
                    ? 'var(--accent)'
                    : 'var(--sage)',
              }}
            >
              {daysSinceBackup === null
                ? '尚未导出备份'
                : daysSinceBackup === 0
                  ? '今日已备份'
                  : `距上次备份 ${daysSinceBackup} 天`}
            </span>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            iOS Safari 建议将应用「添加到主屏幕」并每周导出一次备份包，防系统清理缓存。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleExport()}
            className="btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出备份</span>
          </button>
          <select
            value={importMode}
            onChange={(e) => setImportMode(e.target.value as 'merge' | 'replace')}
            className="input-field px-3 py-2 rounded-xl text-xs"
          >
            <option value="merge">导入模式：合并</option>
            <option value="replace">导入模式：覆盖</option>
          </select>
          <label className="btn-ghost px-3.5 py-2 rounded-xl text-xs inline-flex items-center gap-1.5 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            <span>导入恢复</span>
            <input
              type="file"
              accept=".json"
              onChange={(e) => void handleImport(e)}
              className="hidden"
            />
          </label>
        </div>

        <div
          className="pt-3 border-t flex flex-wrap items-center justify-between gap-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleClearAll()}
              className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1.5"
              style={{
                color: confirmClear ? '#ffffff' : '#d47a7a',
                backgroundColor: confirmClear ? '#b54949' : undefined,
                borderColor: confirmClear ? '#b54949' : undefined,
              }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{confirmClear ? '确认清空所有本地数据' : '清空本地数据'}</span>
            </button>
            {confirmClear && (
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs"
              >
                取消
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleForceRefreshCache()}
              className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              <span>强制刷新缓存</span>
            </button>
            <button
              type="button"
              onClick={() => void handleRestoreSample()}
              className="btn-ghost px-3 py-1.5 rounded-xl text-xs"
            >
              恢复示例书
            </button>
          </div>
        </div>
      </div>

      {conflictState && (
        <CloudConflictModal
          conflict={conflictState}
          onCancel={() => setConflictState(null)}
          onResolved={async () => {
            setConflictState(null);
            await onDataChanged();
            await refreshStats();
          }}
        />
      )}
    </section>
  );
}
