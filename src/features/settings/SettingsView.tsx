import { lazy, Suspense, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  Download,
  FileText,
  FlaskConical,
  HardDrive,
  Lock,
  LogOut,
  Plus,
  Puzzle as PuzzleIcon,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import {
  CURATED_READING_SKILLS,
  READING_SKILL_CATEGORIES,
  type ReadingSkillCategory,
} from '../../data/readingSkills';
import {
  clearAllLocalData,
  emptyTrash,
  ensureSeedData,
  listTrashItems,
  purgeBookPermanently,
  purgeHighlightPermanently,
  purgePlanPermanently,
  purgePuzzlePermanently,
  purgeSnapshotPermanently,
  restoreTrashItem,
  seedPublicDomainBooks,
  type TrashItemKind,
  type TrashSummary,
} from '../../db/repository';
import { db } from '../../db/schema';
import { useModalA11y } from '../../hooks/useModalA11y';
import { testAIConnectionWithMetrics } from '../../services/ai';
import type { EvalRunRecord } from '../../services/aiEvalCore';

const AIEvalLabModal = lazy(() =>
  import('../../components/AIEvalLabModal').then((m) => ({
    default: m.AIEvalLabModal,
  })),
);
const CloudConflictModal = lazy(() =>
  import('../../components/CloudConflictModal').then((m) => ({
    default: m.CloudConflictModal,
  })),
);

function readLatestEvalRecord(): EvalRunRecord | null {
  try {
    const raw = localStorage.getItem('domino_read_eval_history_v1');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? (parsed[0] as EvalRunRecord)
      : null;
  } catch {
    return null;
  }
}
import {
  AI_PROVIDER_PRESETS,
  COMPANION_PERSONAS,
  REPLY_LENGTH_OPTIONS,
} from '../../services/aiPrompts';
import {
  buildPreparedCloudSnapshot,
  cleanupLargeLocalImages,
  cloud,
  CloudError,
  computeLocalCloudSummary,
  type ConflictState,
  deviceName,
  downloadAndApplyCloudSnapshot,
  evaluateSyncResolution,
  formatCloudErrorMessage,
  formatCloudTimestamp,
  hydrateCloudBooksAfterPull,
  isLocalDatabaseEmpty,
  syncPendingBookContents,
} from '../../services/cloudSync';
import {
  broadcastTabEvent,
  buildDiagnosticReport,
  clearDiagnostics,
  ensurePersistentStorage,
  formatBytesCompact,
  getStorageQuotaInfo,
  recordDiagnostic,
  withCloudSyncLock,
  type StorageQuotaInfo,
} from '../../services/storageGuard';
import { parseSafeJson, validateAIBaseUrl } from '../../utils/sanitize';
import {
  DEFAULT_BYOK_MODEL,
  DEFAULT_DAILY_GOAL,
  DEFAULT_READING_SKILLS,
  useAppStore,
} from '../../store/useAppStore';
import type {
  AICompanionPersona,
  AIConfig,
  AIModelProfile,
  AIReplyLength,
  BackupPayload,
} from '../../types/domino';
import {
  downloadBackupFile,
  exportLocalBackup,
  getDaysSinceLastBackup,
  importLocalBackup,
} from '../../services/backup';
import { copyTextSafely } from '../../utils/clipboard';
import { createId, formatDateKey } from '../../utils/date';
import {
  buildReadingNotesMarkdown,
  downloadMarkdownFile,
} from '../../utils/markdownExport';

// v1.8 P0：本地单机模式下「藏书>3 且 7 天未备份」的温和提醒，展示一次后记住不再打扰
const LOCAL_BACKUP_REMINDER_KEY = 'domino_read_local_backup_reminder_dismissed_v1';

interface SettingsViewProps {
  onDataChanged: () => Promise<void>;
  onOpenCloudLogin?: () => void;
}

export function SettingsView({ onDataChanged, onOpenCloudLogin }: SettingsViewProps) {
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
    cloudOverBudget,
    indexingStatus,
    capabilities,
    realtimeConnected,
    usageMode,
    darkMode,
    toggleDarkMode,
    lowPowerMode,
    toggleLowPowerMode,
    fontSize,
    setFontSize,
    fontStyle,
    toggleFontStyle,
    lineHeight,
    setLineHeight,
    paragraphGap,
    setParagraphGap,
    setCloudLoggedIn,
    setCloudMeta,
    setCloudHasConflict,
    setCloudPending,
    setCloudOverBudget,
    markCloudSynced,
    resetCloudState,
  } = useAppStore();

  const isAdmin = Boolean(capabilities?.features?.is_admin);
  const allowByok = isAdmin || Boolean(capabilities?.features?.allow_byok);
  const allowEvalLab = isAdmin || Boolean(capabilities?.features?.allow_eval_lab);

  const [baseUrl, setBaseUrl] = useState(aiConfig.baseUrl);
  const [apiKey, setApiKey] = useState(aiConfig.apiKey);
  const [model, setModel] = useState(aiConfig.model);
  const [fastModel, setFastModel] = useState(aiConfig.fastModel || '');
  const [embeddingModel, setEmbeddingModel] = useState(aiConfig.embeddingModel || '');
  const [cloudModel, setCloudModel] = useState(aiConfig.cloudModel || '');
  const [cloudFastModel, setCloudFastModel] = useState(aiConfig.cloudFastModel || '');
  const [cloudModelsList, setCloudModelsList] = useState<Array<{ id: string; name: string }>>([]);
  const [cloudDefaultModel, setCloudDefaultModel] = useState<string>('');
  const [loadingCloudModels, setLoadingCloudModels] = useState(false);
  const [dailyGoal, setDailyGoal] = useState(aiConfig.dailyGoal);
  const [persona, setPersona] = useState<AICompanionPersona>(aiConfig.persona ?? 'editor');
  const [replyLength, setReplyLength] = useState<AIReplyLength>(
    aiConfig.replyLength ?? 'standard',
  );
  const [antiSpoiler, setAntiSpoiler] = useState<boolean>(aiConfig.antiSpoiler !== false);
  const [antiSlop, setAntiSlop] = useState<boolean>(aiConfig.antiSlop !== false);
  const [socraticGuard, setSocraticGuard] = useState<boolean>(
    Boolean(aiConfig.socraticGuard),
  );
  const [collapseReasoning, setCollapseReasoning] = useState<boolean>(
    aiConfig.collapseReasoning !== false,
  );
  const [chatTemperature, setChatTemperature] = useState<number>(
    aiConfig.chatTemperature ?? 0.55,
  );
  const [extractionTemperature, setExtractionTemperature] = useState<number>(
    aiConfig.extractionTemperature ?? 0.2,
  );
  const [customSystemAddon, setCustomSystemAddon] = useState<string>(
    aiConfig.customSystemAddon ?? '',
  );
  const [profiles, setProfiles] = useState<AIModelProfile[]>(aiConfig.profiles ?? []);
  const [activeProfileId, setActiveProfileId] = useState<string | undefined>(
    aiConfig.activeProfileId,
  );
  const [profileNameDraft, setProfileNameDraft] = useState('');
  const [showAdvancedAI, setShowAdvancedAI] = useState(false);
  const [testingAI, setTestingAI] = useState(false);
  const [evalModalOpen, setEvalModalOpen] = useState(false);
  const [evalAutoMode, setEvalAutoMode] = useState<'quick' | 'full' | null>(null);
  const [latestEval, setLatestEval] = useState<EvalRunRecord | null>(
    () => readLatestEvalRecord(),
  );
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');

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
  const [trash, setTrash] = useState<TrashSummary>({
    books: [],
    puzzles: [],
    plans: [],
    snapshots: [],
    highlights: [],
  });
  const [trashBusy, setTrashBusy] = useState(false);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [cleaningImages, setCleaningImages] = useState(false);
  const [serverVersion, setServerVersion] = useState<string>('v2.0.0');
  const [storagePersisted, setStoragePersisted] = useState<boolean | null>(null);
  const [storageQuota, setStorageQuota] = useState<StorageQuotaInfo | null>(null);
  const [backupReminderDismissed, setBackupReminderDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LOCAL_BACKUP_REMINDER_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [deleteAccountPassword, setDeleteAccountPassword] = useState('');
  const [deleteAccountBusy, setDeleteAccountBusy] = useState(false);
  const deleteAccountDialogRef = useModalA11y<HTMLDivElement>(deleteAccountOpen, () => {
    if (!deleteAccountBusy) setDeleteAccountOpen(false);
  });

  const refreshStats = async () => {
    const [allBooks, allPuzzles, trashSummary, persistStatus, quota] = await Promise.all([
      db.books.toArray(),
      db.puzzles.toArray(),
      listTrashItems(),
      ensurePersistentStorage(),
      getStorageQuotaInfo(),
    ]);
    setLocalStats({
      books: allBooks.filter((b) => !b.deletedAt).length,
      puzzles: allPuzzles.filter((p) => !p.deletedAt).length,
    });
    setTrash(trashSummary);
    setStoragePersisted(persistStatus.supported ? persistStatus.persisted : null);
    setStorageQuota(quota.supported ? quota : null);
  };

  useEffect(() => {
    void refreshStats();
  }, [daysSinceBackup]);

  useEffect(() => {
    void cloud
      .health()
      .then((h) => {
        if (h?.version) setServerVersion(h.version);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!cloud.loggedIn) return;
    let active = true;
    void cloud
      .status()
      .then(async (meta) => {
        if (!active) return;
        setCloudLoggedIn(true);
        setCloudMeta(meta);
        if (meta.cloud_rev !== cloud.syncedRev) {
          const localEmpty = await isLocalDatabaseEmpty();
          if (!active) return;
          const decision = evaluateSyncResolution({
            remoteRev: meta.cloud_rev,
            syncedRev: cloud.syncedRev,
            localEmpty,
            cloudPending: useAppStore.getState().cloudPending,
          });
          if (decision === 'conflict') {
            setCloudHasConflict(true);
          }
        }
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof CloudError && err.status === 401) {
          resetCloudState();
        }
      });
    cloud
      .aiModels()
      .then((res) => {
        if (!active) return;
        setCloudDefaultModel(res.default_model || '');
        setCloudModelsList(Array.isArray(res.models) ? res.models : []);
      })
      .catch(() => {
        // ignore model list error when offline
      });
    return () => {
      active = false;
    };
  }, [cloudLoggedIn, resetCloudState, setCloudHasConflict, setCloudLoggedIn, setCloudMeta]);

  async function handleRefreshCloudModels() {
    if (!cloud.loggedIn || loadingCloudModels) return;
    setLoadingCloudModels(true);
    try {
      const res = await cloud.aiModels();
      setCloudDefaultModel(res.default_model || '');
      setCloudModelsList(Array.isArray(res.models) ? res.models : []);
      showToast(`已刷新本机模型列表（共 ${res.models.length} 个）`);
    } catch (err) {
      showToast(formatCloudErrorMessage(err));
    } finally {
      setLoadingCloudModels(false);
    }
  }

  function buildDraftAIConfig(): AIConfig {
    return {
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      model: model.trim(),
      fastModel: fastModel.trim(),
      cloudModel: cloudModel.trim() || undefined,
      cloudFastModel: cloudFastModel.trim() || undefined,
      embeddingModel: embeddingModel.trim(),
      dailyGoal: Math.max(100, Number(dailyGoal) || DEFAULT_DAILY_GOAL),
      persona,
      replyLength,
      antiSpoiler,
      antiSlop,
      socraticGuard,
      collapseReasoning,
      chatTemperature,
      extractionTemperature,
      customSystemAddon: customSystemAddon.trim(),
      profiles,
      activeProfileId,
    };
  }

  function handleSaveAI(e: React.FormEvent) {
    e.preventDefault();
    const draft = buildDraftAIConfig();
    if (draft.baseUrl) {
      const check = validateAIBaseUrl(draft.baseUrl, window.location.origin);
      if (!check.valid) {
        showToast(check.reason || '模型接口地址无效');
        return;
      }
      draft.baseUrl = check.normalized!;
      setBaseUrl(check.normalized!);
    }
    setAIConfig(draft);
    showToast('AI 伴读与路由配置已保存');
  }

  function handleApplyPreset(presetId: string) {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setBaseUrl(preset.baseUrl);
    setModel(preset.defaultModel);
    setFastModel(preset.defaultFastModel);
    showToast(`已填充 ${preset.label} 端点与推荐双模型`);
  }

  function handleSaveCurrentProfile() {
    const label =
      profileNameDraft.trim() || model.trim() || `配置槽 ${profiles.length + 1}`;
    const nextProfile: AIModelProfile = {
      id: createId('aiprof'),
      name: label,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      model: model.trim(),
      fastModel: fastModel.trim() || undefined,
      embeddingModel: embeddingModel.trim() || undefined,
    };
    const nextList = [nextProfile, ...profiles].slice(0, 8);
    setProfiles(nextList);
    setActiveProfileId(nextProfile.id);
    setProfileNameDraft('');
    setAIConfig({ ...buildDraftAIConfig(), profiles: nextList, activeProfileId: nextProfile.id });
    showToast(`已保存模型配置槽「${label}」`);
  }

  function handleSwitchProfile(p: AIModelProfile) {
    setBaseUrl(p.baseUrl);
    setApiKey(p.apiKey);
    setModel(p.model);
    setFastModel(p.fastModel || '');
    setEmbeddingModel(p.embeddingModel || '');
    setActiveProfileId(p.id);
    setAIConfig({
      ...buildDraftAIConfig(),
      baseUrl: p.baseUrl,
      apiKey: p.apiKey,
      model: p.model,
      fastModel: p.fastModel || '',
      embeddingModel: p.embeddingModel || '',
      activeProfileId: p.id,
    });
    showToast(`已切换至「${p.name}」`);
  }

  function handleDeleteProfile(id: string) {
    const nextList = profiles.filter((p) => p.id !== id);
    const nextActive = activeProfileId === id ? undefined : activeProfileId;
    setProfiles(nextList);
    setActiveProfileId(nextActive);
    setAIConfig({ ...buildDraftAIConfig(), profiles: nextList, activeProfileId: nextActive });
  }

  async function handleTestAI() {
    if (!apiKey.trim() && !cloud.loggedIn) {
      showToast('请先填写 API Key，或登录云存档使用云端内置 AI');
      return;
    }
    if (testingAI) return;
    setTestingAI(true);
    try {
      const res = await testAIConnectionWithMetrics(buildDraftAIConfig());
      showToast(
        `${res.modelUsed} 连接成功 · 首字 ${res.ttftMs}ms · ${
          res.streamingSupported ? '支持流式 SSE' : '非流式 JSON'
        }`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '连接失败');
    } finally {
      setTestingAI(false);
    }
  }

  async function handleCloudRefreshStatus() {
    if (!cloud.loggedIn || cloudBusy) return;
    setCloudBusy(true);
    try {
      const meta = await cloud.status();
      setCloudMeta(meta);
      const localEmpty = await isLocalDatabaseEmpty();
      const decision = evaluateSyncResolution({
        remoteRev: meta.cloud_rev,
        syncedRev: cloud.syncedRev,
        localEmpty,
        cloudPending: useAppStore.getState().cloudPending,
      });
      if (decision === 'conflict') {
        setCloudHasConflict(true);
        showToast('发现云端和本机内容不一样，请点「处理冲突」二选一');
      } else if (decision === 'auto_pull') {
        showToast('本机为空，正在从云端同步你的书和笔记…');
        const pulled = await downloadAndApplyCloudSnapshot();
        if (pulled) {
          if (pulled.syncedSettings) {
            useAppStore.getState().applySyncedSettings(pulled.syncedSettings);
          }
          markCloudSynced(pulled);
          void hydrateCloudBooksAfterPull().catch(() => undefined);
          await onDataChanged();
          await refreshStats();
          showToast('已从云端同步最新书架与笔记');
        }
      } else {
        setCloudHasConflict(false);
        showToast('两边已经是同步的最新状态啦');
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
      const lockRun = await withCloudSyncLock(async () => {
        const remote = await cloud.status();
        setCloudMeta(remote);

        const localEmpty = await isLocalDatabaseEmpty();
        const decision = evaluateSyncResolution({
          remoteRev: remote.cloud_rev,
          syncedRev: cloud.syncedRev,
          localEmpty,
          cloudPending: useAppStore.getState().cloudPending,
        });
        if (decision === 'conflict') {
          setCloudHasConflict(true);
          setConflictState({ local: localSummary, remote });
          return { status: 'conflict' as const };
        }
        if (decision === 'auto_pull') {
          const pulled = await downloadAndApplyCloudSnapshot();
          if (pulled) {
            if (pulled.syncedSettings) {
              useAppStore.getState().applySyncedSettings(pulled.syncedSettings);
            }
            markCloudSynced(pulled);
            void hydrateCloudBooksAfterPull().catch(() => undefined);
            await onDataChanged();
            await refreshStats();
            showToast('已从云端同步最新书架与笔记');
          }
          return { status: 'pulled' as const };
        }

        const contentRes = await syncPendingBookContents();
        if (contentRes.skippedTooLarge > 0) {
          showToast(`有 ${contentRes.skippedTooLarge} 本大文件书仅同步书名和进度`);
        }

        const prepared = await buildPreparedCloudSnapshot({
          readingSkills,
          dailyGoal: aiConfig.dailyGoal,
        });
        localSummary = prepared.summary;
        if (prepared.overBudget) {
          setCloudOverBudget(true);
          showToast('这次内容太多，没能上传。点一下「清理大图片」就能解决');
          return { status: 'over_budget' as const };
        }
        setCloudOverBudget(false);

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
        broadcastTabEvent('cloud_synced', { cloudRev: res.cloud_rev });
        return { status: 'uploaded' as const, cloudRev: res.cloud_rev };
      });
      if (lockRun.skipped) {
        showToast('另一标签页正在同步中，请稍后再试');
        return;
      }
      if (lockRun.result?.status === 'uploaded') {
        await refreshStats();
        showToast('已上传到云端');
      }
    } catch (err) {
      if (err instanceof CloudError && err.code === 'CONFLICT_REV' && err.cloud) {
        setCloudMeta(err.cloud);
        setCloudHasConflict(true);
        setConflictState({ local: localSummary, remote: err.cloud });
      } else if (err instanceof CloudError && err.status === 413) {
        showToast(formatCloudErrorMessage(err));
      } else if (err instanceof CloudError && err.status === 429) {
        showToast(formatCloudErrorMessage(err));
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
        await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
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
    const payload = await exportLocalBackup(readingSkills, aiConfig.dailyGoal);
    downloadBackupFile(payload);
    setDaysSinceBackup(0);
    showToast('本地备份文件已导出');
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const payload = parseSafeJson<BackupPayload>(await file.text());
      const res = await importLocalBackup(payload, importMode);
      if (res.readingSkills?.length) {
        setReadingSkills(res.readingSkills);
      }
      if (typeof res.dailyGoal === 'number' && res.dailyGoal >= 100) {
        setDailyGoal(res.dailyGoal);
        setAIConfig({ ...aiConfig, dailyGoal: res.dailyGoal });
      }
      if (cloud.loggedIn) {
        setCloudPending(true);
      }
      broadcastTabEvent('data_changed', { pulled: importMode === 'replace' });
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

  async function handleCleanupLargeImages() {
    if (cleaningImages) return;
    setCleaningImages(true);
    try {
      const res = await cleanupLargeLocalImages();
      setCloudOverBudget(false);
      await refreshStats();
      showToast(
        res.cleanedCount > 0
          ? `已清理 ${res.cleanedCount} 张大图片，可以重新同步啦`
          : '没有发现多余的大图片，可以尝试重新同步',
      );
      if (cloud.loggedIn) {
        await handleCloudSync();
      }
    } finally {
      setCleaningImages(false);
    }
  }

  async function handleRestoreTrashItem(kind: TrashItemKind, id: string, label: string) {
    if (trashBusy) return;
    setTrashBusy(true);
    try {
      await restoreTrashItem(kind, id);
      await onDataChanged();
      await refreshStats();
      showToast(`已恢复「${label}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '恢复失败，请重试');
    } finally {
      setTrashBusy(false);
    }
  }

  async function handlePurgeTrashItem(kind: TrashItemKind, id: string, label: string) {
    if (trashBusy) return;
    setTrashBusy(true);
    try {
      const deleteCloudContent = cloud.loggedIn
        ? async (cloudKey: string) => {
            await cloud.deleteContent(cloudKey);
          }
        : undefined;
      if (kind === 'book') {
        await purgeBookPermanently(id, { deleteCloudContent });
      } else if (kind === 'puzzle') {
        await purgePuzzlePermanently(id);
      } else if (kind === 'plan') {
        await purgePlanPermanently(id);
      } else if (kind === 'snapshot') {
        await purgeSnapshotPermanently(id);
      } else if (kind === 'highlight') {
        await purgeHighlightPermanently(id);
      }
      await onDataChanged();
      await refreshStats();
      showToast(`已彻底清理「${label}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '彻底清理失败，请重试');
    } finally {
      setTrashBusy(false);
    }
  }

  async function handleEmptyTrash() {
    if (!confirmEmptyTrash) {
      setConfirmEmptyTrash(true);
      return;
    }
    if (trashBusy) return;
    setTrashBusy(true);
    try {
      const deleteCloudContent = cloud.loggedIn
        ? async (cloudKey: string) => {
            await cloud.deleteContent(cloudKey);
          }
        : undefined;
      const res = await emptyTrash({ deleteCloudContent });
      setConfirmEmptyTrash(false);
      await onDataChanged();
      await refreshStats();
      showToast(`已清空回收站（彻底清理 ${res.purgedCount} 项）`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '清空回收站失败，请重试');
    } finally {
      setTrashBusy(false);
    }
  }

  async function handleClearAll() {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    await clearAllLocalData();
    cloud.logout();
    resetCloudState();
    clearDiagnostics();
    resetLocalPreferences();
    setConflictState(null);
    setBaseUrl('https://api.openai.com/v1');
    setApiKey('');
    setModel(DEFAULT_BYOK_MODEL);
    setFastModel('');
    setEmbeddingModel('');
    setDailyGoal(DEFAULT_DAILY_GOAL);
    setPersona('editor');
    setReplyLength('standard');
    setAntiSpoiler(true);
    setAntiSlop(true);
    setSocraticGuard(false);
    setCollapseReasoning(true);
    setChatTemperature(0.55);
    setExtractionTemperature(0.2);
    setCustomSystemAddon('');
    setProfiles([]);
    setActiveProfileId(undefined);
    setLatestEval(null);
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
  const showLocalBackupReminder =
    !cloudLoggedIn &&
    usageMode === 'local' &&
    localStats.books > 3 &&
    needsBackupNudge &&
    !backupReminderDismissed;

  function dismissBackupReminder() {
    try {
      localStorage.setItem(LOCAL_BACKUP_REMINDER_KEY, '1');
    } catch (err) {
      recordDiagnostic(
        'warn',
        'settings.storage',
        `Failed to dismiss backup reminder: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
    setBackupReminderDismissed(true);
  }

  async function handleDeleteAccount() {
    if (!deleteAccountPassword.trim()) {
      showToast('请输入当前密码确认注销');
      return;
    }
    setDeleteAccountBusy(true);
    try {
      await cloud.deleteMyAccount(deleteAccountPassword);
      cloud.logout();
      resetCloudState();
      setDeleteAccountOpen(false);
      setDeleteAccountPassword('');
      showToast('云端账号已注销，云端数据已清空；本机书库完好保留');
    } catch (err) {
      showToast(err instanceof CloudError ? err.message : '注销失败，请重试');
    } finally {
      setDeleteAccountBusy(false);
    }
  }
  const trashTotalCount =
    trash.books.length +
    trash.puzzles.length +
    trash.plans.length +
    trash.snapshots.length +
    trash.highlights.length;

  const [mobileSection, setMobileSection] = useState<
    'reading' | 'cloud' | 'ai' | 'skills' | 'backup' | 'trash' | 'all'
  >('ai');

  const sectionVisibility = (key: 'reading' | 'cloud' | 'ai' | 'skills' | 'backup' | 'trash') =>
    mobileSection === 'all' || mobileSection === key ? '' : 'hidden sm:block';

  return (
    <section className="space-y-5 sm:space-y-6 max-w-2xl mx-auto pb-8">
      <div className="space-y-1">
        <h2 className="font-editorial text-2xl font-semibold tracking-tight">设置</h2>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          书和笔记都优先存在本机，随时可以导出备份或开启云端同步
        </p>
      </div>

      {/* Mobile Compact Section Tabs */}
      <div
        className="sm:hidden flex items-center gap-1.5 p-1 rounded-2xl border overflow-x-auto no-scrollbar"
        style={{
          backgroundColor: 'var(--surface-2)',
          borderColor: 'var(--border)',
        }}
      >
        {(
          [
            { k: 'ai', l: 'AI 伴读' },
            { k: 'reading', l: '外观' },
            { k: 'cloud', l: '云同步' },
            { k: 'backup', l: '备份' },
            { k: 'trash', l: trashTotalCount > 0 ? `回收站(${trashTotalCount})` : '回收站' },
            { k: 'skills', l: '技能' },
            { k: 'all', l: '全部' },
          ] as const
        ).map((tab) => {
          const active = mobileSection === tab.k;
          return (
            <button
              key={tab.k}
              type="button"
              onClick={() => setMobileSection(tab.k)}
              className="flex-1 min-w-[62px] py-2 px-2.5 rounded-xl text-xs font-medium whitespace-nowrap transition"
              style={
                active
                  ? {
                      backgroundColor: 'var(--surface)',
                      color: 'var(--text)',
                      boxShadow: '0 2px 6px rgba(0,0,0,0.06)',
                    }
                  : { color: 'var(--text-muted)' }
              }
            >
              {tab.l}
            </button>
          );
        })}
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
          {storageQuota && (
            <span
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full"
              style={{
                backgroundColor: storageQuota.nearLimit
                  ? 'var(--tint-coral-soft)'
                  : 'var(--surface-2)',
                color: storageQuota.nearLimit ? 'var(--tint-coral-ink)' : undefined,
              }}
              title={
                `${storagePersisted ? '已开启持久存储保护' : '建议定期导出备份或开启云端同步'}（已用 ${formatBytesCompact(storageQuota.usageBytes)}）`
              }
            >
              <HardDrive className="w-3.5 h-3.5" style={{ color: 'var(--tint-matcha)' }} />
              <span>
                {storageQuota.nearLimit ? '本地空间偏紧' : '本地空间充足'}
                {storagePersisted ? ' · 持久保护' : ''}
              </span>
            </span>
          )}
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
        {showLocalBackupReminder && (
          <div
            className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-3 mt-1 border-t"
            style={{ borderColor: 'var(--border)' }}
          >
            <div className="flex items-start gap-2 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-butter-ink)' }} />
              <span style={{ color: 'var(--text-muted)' }}>
                仅本地单机模式下已藏书 {localStats.books} 本且 7 天未备份，建议导出一份 JSON 备份防丢失。
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  void handleExport().then(() => dismissBackupReminder());
                }}
                className="btn-primary px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出 JSON 备份</span>
              </button>
              <button
                type="button"
                onClick={dismissBackupReminder}
                className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs"
              >
                不再提示
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 阅读与外观（仅本机保存，不跨设备覆盖；含省电降级开关） */}
      <div className={`panel rounded-[24px] p-5 sm:p-6 space-y-4 ${sectionVisibility('reading')}`}>
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold">阅读与外观</h3>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            调成你最舒服的样子，这些外观偏好只保存在当前这台设备上
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium">深色模式</div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              晚上看书更柔和护眼
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={darkMode}
            onClick={toggleDarkMode}
            className="w-11 h-6 rounded-full p-0.5 transition flex items-center"
            style={{
              backgroundColor: darkMode ? 'var(--brand)' : 'var(--border-strong)',
              justifyContent: darkMode ? 'flex-end' : 'flex-start',
            }}
          >
            <span className="w-5 h-5 rounded-full bg-white shadow-sm" />
          </button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
          <div>
            <div className="text-xs font-medium inline-flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5" style={{ color: 'var(--brand)' }} />
              <span>省电模式（跳过 3D 动效）</span>
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              旧手机或电量低时开启，界面更轻更快
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={lowPowerMode}
            onClick={toggleLowPowerMode}
            className="w-11 h-6 rounded-full p-0.5 transition flex items-center"
            style={{
              backgroundColor: lowPowerMode ? 'var(--brand)' : 'var(--border-strong)',
              justifyContent: lowPowerMode ? 'flex-end' : 'flex-start',
            }}
          >
            <span className="w-5 h-5 rounded-full bg-white shadow-sm" />
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span style={{ color: 'var(--text-muted)' }}>字号</span>
              <span className="font-mono tabular-nums">{fontSize.toFixed(1)}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setFontSize(fontSize - 0.5)}
                className="btn-ghost px-2.5 py-1 rounded-lg"
                aria-label="减小字号"
              >
                A−
              </button>
              <input
                type="range"
                min={13.5}
                max={24}
                step={0.5}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-full"
              />
              <button
                type="button"
                onClick={() => setFontSize(fontSize + 0.5)}
                className="btn-ghost px-2.5 py-1 rounded-lg"
                aria-label="增大字号"
              >
                A+
              </button>
            </div>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span style={{ color: 'var(--text-muted)' }}>字体</span>
            </div>
            <div className="inline-flex p-0.5 rounded-lg" style={{ backgroundColor: 'var(--surface-2)' }}>
              {(['serif', 'sans'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => {
                    if (fontStyle !== f) toggleFontStyle();
                  }}
                  className="px-3 py-1 rounded-md"
                  style={{
                    backgroundColor: fontStyle === f ? 'var(--surface)' : 'transparent',
                    color: fontStyle === f ? 'var(--text)' : 'var(--text-muted)',
                  }}
                >
                  {f === 'serif' ? '衬线' : '无衬线'}
                </button>
              ))}
            </div>
          </div>
          <label className="space-y-1 block">
            <div className="flex items-center justify-between">
              <span style={{ color: 'var(--text-muted)' }}>行距</span>
              <span className="font-mono tabular-nums">{lineHeight.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={1.4}
              max={2.4}
              step={0.05}
              value={lineHeight}
              onChange={(e) => setLineHeight(Number(e.target.value))}
              className="w-full"
            />
          </label>
          <label className="space-y-1 block">
            <div className="flex items-center justify-between">
              <span style={{ color: 'var(--text-muted)' }}>段距</span>
              <span className="font-mono tabular-nums">{paragraphGap.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.4}
              max={2}
              step={0.1}
              value={paragraphGap}
              onChange={(e) => setParagraphGap(Number(e.target.value))}
              className="w-full"
            />
          </label>
        </div>
      </div>

      {/* 3-Layer BYOK AI Architecture (Routing & Profiles -> Companion Guardrails -> Eval Lab) */}
      <form onSubmit={handleSaveAI} className={`panel rounded-[24px] p-5 sm:p-6 space-y-5 ${sectionVisibility('ai')}`}>
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">
              {allowByok ? 'AI 伴读引擎与 BYOK 路由' : 'AI 伴读与阅读目标'}
            </h3>
            {allowByok && (
              <span
                className="text-[10.5px] font-mono px-2.5 py-0.5 rounded-full"
                style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }}
              >
                密钥仅留本机 · 不上云
              </span>
            )}
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {allowByok
              ? '支持一键填充主流厂商端点、主/提炼双模型分流、多配置槽切换与内置伴读质量评测。'
              : '设置你的每日阅读目标与 AI 伴侣风格；云端内置 AI 由系统统一调度。'}
          </p>
        </div>

        {!allowByok && (
          <div
            className="rounded-2xl p-3.5 text-xs space-y-1 border"
            style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
          >
            <div className="font-medium">
              {cloudLoggedIn ? '云端内置 AI 已就绪' : '当前为本地单机模式'}
            </div>
            <div style={{ color: 'var(--text-muted)' }}>
              {cloudLoggedIn
                ? capabilities
                  ? `${capabilities.ai.daily_limit > 0 ? `今日剩余 ${Math.max(0, capabilities.ai.daily_limit - capabilities.ai.daily_used)} 次（上限 ${capabilities.ai.daily_limit} 次）` : '云端 AI 不限次数'} · 默认模型 ${capabilities.ai.default_model}`
                  : '已连接云端 AI 服务，可在阅读页直接使用。'
                : '登录云端账号后即可在阅读页直接使用内置 AI 伴读。'}
            </div>
            {cloudLoggedIn && capabilities && capabilities.ai.allowed_models.length > 1 && (
              <div className="pt-2 space-y-1.5">
                <div className="text-[11px] font-medium">
                  选择云端模型（管理员开放 {capabilities.ai.allowed_models.length} 个）
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {capabilities.ai.allowed_models.map((mid) => {
                    const activeModel = capabilities.ai.allowed_models.includes(cloudModel.trim())
                      ? cloudModel.trim()
                      : capabilities.ai.default_model;
                    const active = activeModel === mid;
                    const modelMeta = cloudModelsList.find((m) => m.id === mid);
                    const label =
                      modelMeta && modelMeta.name && modelMeta.name !== mid ? modelMeta.name : mid;
                    return (
                      <button
                        key={mid}
                        type="button"
                        title={mid}
                        onClick={() => {
                          setCloudModel(mid);
                          setAIConfig({ ...buildDraftAIConfig(), cloudModel: mid });
                          showToast(`已切换云端模型：${label}`);
                        }}
                        className="px-2.5 py-1 rounded-full text-[11px] border transition text-left"
                        style={{
                          backgroundColor: active ? 'var(--text)' : 'var(--surface)',
                          color: active ? 'var(--surface)' : 'var(--text)',
                          borderColor: active ? 'var(--text)' : 'var(--border)',
                        }}
                      >
                        <span className="block leading-tight">{label}</span>
                        {label !== mid && (
                          <span className="block font-mono text-[9px] opacity-65 leading-tight">
                            {mid}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  普通账号仅可从管理员允许的模型中选择。
                </p>
              </div>
            )}
          </div>
        )}

        {/* Layer 1: Provider Presets + Profiles + Dual-Model Routing (Admin / BYOK only) */}
        {allowByok && (
        <div className="space-y-3.5">
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
              1. 一键厂商预设（自动补全 /v1 与双模型）
            </div>
            <div className="flex flex-wrap gap-1.5">
              {AI_PROVIDER_PRESETS.map((preset) => {
                const matched = baseUrl.trim().replace(/\/$/, '') === preset.baseUrl;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset.id)}
                    className="px-2.5 py-1 rounded-full text-[11px] font-medium border transition"
                    style={{
                      backgroundColor: matched ? 'var(--text)' : 'var(--surface-2)',
                      color: matched ? 'var(--surface)' : 'var(--text)',
                      borderColor: matched ? 'var(--text)' : 'var(--border)',
                    }}
                    title={preset.corsHint}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Saved Model Profiles */}
          <div
            className="rounded-2xl p-3 space-y-2 border"
            style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                多模型配置槽（一键切换 & Eval Lab 对比）
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  value={profileNameDraft}
                  onChange={(e) => setProfileNameDraft(e.target.value)}
                  placeholder="槽位名（如 DeepSeek 日常）"
                  className="input-field px-2.5 py-1 rounded-lg text-[11px] w-36 sm:w-44"
                  style={{ backgroundColor: 'var(--surface)' }}
                />
                <button
                  type="button"
                  onClick={handleSaveCurrentProfile}
                  className="btn-ghost px-2.5 py-1 rounded-lg text-[11px] inline-flex items-center gap-1"
                >
                  <Save className="w-3 h-3" />
                  <span>存槽位</span>
                </button>
              </div>
            </div>
            {profiles.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {profiles.map((p) => {
                  const isActive = activeProfileId === p.id;
                  return (
                    <div
                      key={p.id}
                      className="inline-flex items-center rounded-full border pl-2.5 pr-1 py-0.5 text-[11px] gap-1"
                      style={{
                        backgroundColor: isActive ? 'var(--text)' : 'var(--surface)',
                        color: isActive ? 'var(--surface)' : 'var(--text)',
                        borderColor: isActive ? 'var(--text)' : 'var(--border)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => handleSwitchProfile(p)}
                        className="font-medium truncate max-w-[140px]"
                        title={`${p.model}${p.fastModel ? ` / 提炼: ${p.fastModel}` : ''}`}
                      >
                        {p.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteProfile(p.id)}
                        className="p-0.5 rounded-full opacity-60 hover:opacity-100"
                        title="删除配置槽"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                暂无已存槽位。填好下方密钥与模型后点「存槽位」，即可在多模型间秒切。
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Base URL
              </label>
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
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
                placeholder="sk-...（留空时直接使用已登录的云端内置 AI）"
                className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
              />
            </div>
          </div>

          {cloudLoggedIn && !apiKey.trim() && (
            <div
              className="rounded-2xl p-3.5 space-y-3 border"
              style={{
                backgroundColor: 'var(--tint-sky-soft)',
                borderColor: 'var(--line-subtle)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold">云端内置 AI</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    开箱即用，自动为你选好合适的阅读伴读模型
                    {cloudDefaultModel ? `（默认：${cloudDefaultModel}）` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRefreshCloudModels()}
                  disabled={loadingCloudModels}
                  className="btn-ghost px-2.5 py-1.5 rounded-lg text-[11px] inline-flex items-center gap-1 shrink-0 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingCloudModels ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    云端主伴读模型（对话精读 / 书末总结）
                  </label>
                  <select
                    value={cloudModel}
                    onChange={(e) => {
                      const next = e.target.value;
                      setCloudModel(next);
                      setAIConfig({
                        ...buildDraftAIConfig(),
                        cloudModel: next.trim() || undefined,
                      });
                    }}
                    className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                  >
                    <option value="">
                      默认（{cloudDefaultModel || '服务端默认'}）
                    </option>
                    {cloudModelsList.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name === m.id ? m.id : `${m.name} (${m.id})`}
                      </option>
                    ))}
                    {cloudModel && !cloudModelsList.some((m) => m.id === cloudModel) && (
                      <option value={cloudModel}>{cloudModel}</option>
                    )}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    云端轻量模型（拼图 / 摘要 / 画像分流）
                  </label>
                  <select
                    value={cloudFastModel}
                    onChange={(e) => {
                      const next = e.target.value;
                      setCloudFastModel(next);
                      setAIConfig({
                        ...buildDraftAIConfig(),
                        cloudFastModel: next.trim() || undefined,
                      });
                    }}
                    className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
                  >
                    <option value="">同云端主模型</option>
                    {cloudModelsList.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name === m.id ? m.id : `${m.name} (${m.id})`}
                      </option>
                    ))}
                    {cloudFastModel && !cloudModelsList.some((m) => m.id === cloudFastModel) && (
                      <option value={cloudFastModel}>{cloudFastModel}</option>
                    )}
                  </select>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                主伴读模型（对话精读 / 书末总结）
              </label>
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="deepseek-chat / gpt-4o / claude-3.7-sonnet"
                className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                轻量提炼模型（可选，拼图/摘要/画像分流）
              </label>
              <input
                value={fastModel}
                onChange={(e) => setFastModel(e.target.value)}
                placeholder="留空同主模型；可填 gpt-4o-mini / gemini-2.5-flash"
                className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                向量 Embedding 模型（可选）
              </label>
              <input
                value={embeddingModel}
                onChange={(e) => setEmbeddingModel(e.target.value)}
                placeholder="留空用纯本地 BM25；可填 text-embedding-3-small"
                className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
              />
            </div>
          </div>
        </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1.5">
            <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              每日阅读目标（字）
            </label>
            <input
              type="number"
              min={100}
              step={100}
              value={dailyGoal}
              onChange={(e) => setDailyGoal(Number(e.target.value) || DEFAULT_DAILY_GOAL)}
              className="input-field w-full px-3 py-2 rounded-xl text-xs font-mono"
            />
          </div>
        </div>

        {/* Layer 2: Companion Persona & Reading Guardrails */}
        <div className="pt-4 border-t space-y-3.5" style={{ borderColor: 'var(--border)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            2. 伴读人格与阅读护栏
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {COMPANION_PERSONAS.map((p) => {
              const active = persona === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setPersona(p.id);
                    if (p.forceAntiSpoiler) setAntiSpoiler(true);
                  }}
                  className="rounded-2xl p-3 text-left border transition space-y-1"
                  style={{
                    backgroundColor: active ? 'var(--tint-sky-soft)' : 'var(--surface-2)',
                    borderColor: active ? 'var(--semantic-focus)' : 'var(--border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold">{p.name}</span>
                    {active && (
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--semantic-focus)' }} />
                    )}
                  </div>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {p.tagline}
                  </p>
                  <p className="text-[10.5px] opacity-80 leading-relaxed line-clamp-2">
                    {p.preview}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Reply Length + 4 Guardrail Toggles */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                回复篇幅
              </span>
              <div
                className="inline-flex p-0.5 rounded-full"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                {REPLY_LENGTH_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setReplyLength(opt.id)}
                    className="px-2.5 py-1 rounded-full text-[11px] font-medium transition"
                    style={
                      replyLength === opt.id
                        ? { backgroundColor: 'var(--text)', color: 'var(--surface)' }
                        : { color: 'var(--text-muted)' }
                    }
                    title={opt.hint}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(
              [
                {
                  label: '防剧透护栏',
                  desc: 'RAG 严格屏蔽未读章节，严禁提及后续反转',
                  checked: antiSpoiler,
                  onToggle: () => setAntiSpoiler((v) => !v),
                },
                {
                  label: '反八股与反讨好',
                  desc: '禁用「综上所述 / 好问题」等 AI 套话与编造引文',
                  checked: antiSlop,
                  onToggle: () => setAntiSlop((v) => !v),
                },
                {
                  label: '苏格拉底防代劳',
                  desc: '先追问启发，防止 AI 直接总结替你跳过阅读',
                  checked: socraticGuard,
                  onToggle: () => setSocraticGuard((v) => !v),
                },
                {
                  label: '自动折叠思考链',
                  desc: '收纳 DeepSeek-R1 / QwQ 等模型的推理过程',
                  checked: collapseReasoning,
                  onToggle: () => setCollapseReasoning((v) => !v),
                },
              ] as const
            ).map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={item.onToggle}
                className="rounded-xl px-3 py-2.5 border text-left flex items-start justify-between gap-2.5 transition"
                style={{
                  backgroundColor: item.checked ? 'var(--surface)' : 'var(--surface-2)',
                  borderColor: item.checked ? 'var(--border-strong)' : 'var(--border)',
                }}
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium">{item.label}</div>
                  <div className="text-[10.5px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                    {item.desc}
                  </div>
                </div>
                <span
                  className="mt-0.5 w-8 h-4.5 rounded-full p-0.5 transition flex items-center shrink-0"
                  style={{
                    backgroundColor: item.checked ? '#4f8c66' : 'var(--border-strong)',
                    justifyContent: item.checked ? 'flex-end' : 'flex-start',
                  }}
                >
                  <span className="w-3.5 h-3.5 rounded-full bg-white shadow-xs" />
                </span>
              </button>
            ))}
          </div>

          {/* Collapsible Advanced Tuning (Admin only) */}
          {isAdmin && (
          <div>
            <button
              type="button"
              onClick={() => setShowAdvancedAI((v) => !v)}
              className="text-[11px] font-medium inline-flex items-center gap-1 hover:opacity-80"
              style={{ color: 'var(--text-muted)' }}
            >
              {showAdvancedAI ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>高级参数微调（温度与自定义附加指令）</span>
            </button>
            {showAdvancedAI && (
              <div
                className="mt-2.5 rounded-2xl p-3.5 space-y-3 border"
                style={{ backgroundColor: 'var(--surface-2)', borderColor: 'var(--border)' }}
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
                  <label className="space-y-1 block">
                    <div className="flex items-center justify-between">
                      <span style={{ color: 'var(--text-muted)' }}>伴读对话温度</span>
                      <span className="font-mono tabular-nums">{chatTemperature.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={1.0}
                      step={0.05}
                      value={chatTemperature}
                      onChange={(e) => setChatTemperature(Number(e.target.value))}
                      className="w-full"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <div className="flex items-center justify-between">
                      <span style={{ color: 'var(--text-muted)' }}>拼图提炼温度（低温度更稳）</span>
                      <span className="font-mono tabular-nums">
                        {extractionTemperature.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.0}
                      max={0.6}
                      step={0.05}
                      value={extractionTemperature}
                      onChange={(e) => setExtractionTemperature(Number(e.target.value))}
                      className="w-full"
                    />
                  </label>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    自定义附加系统规则（可选）
                  </label>
                  <textarea
                    rows={2}
                    value={customSystemAddon}
                    onChange={(e) => setCustomSystemAddon(e.target.value)}
                    placeholder="例如：优先结合心理学与历史背景对照；避免使用英文夹杂。"
                    className="input-field w-full px-3 py-2 rounded-xl text-xs resize-none"
                    style={{ backgroundColor: 'var(--surface)' }}
                  />
                </div>
              </div>
            )}
          </div>
          )}
        </div>

        {/* Layer 3: Save + Connection Telemetry + Eval Lab */}
        <div className="pt-4 border-t space-y-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="btn-primary px-4 py-2 rounded-xl text-xs font-medium">
              {allowByok ? '保存 AI 配置' : '保存个性化设置'}
            </button>
            {allowByok && (
              <button
                type="button"
                disabled={testingAI}
                onClick={() => void handleTestAI()}
                className="btn-ghost px-3.5 py-2 rounded-xl text-xs disabled:opacity-60"
              >
                {testingAI ? '测速连接中…' : '测试连接（含首字测速）'}
              </button>
            )}
            {allowEvalLab && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAIConfig(buildDraftAIConfig());
                    setEvalAutoMode('quick');
                    setEvalModalOpen(true);
                  }}
                  className="btn-ghost px-3.5 py-2 rounded-xl text-xs inline-flex items-center gap-1.5"
                  style={{ color: 'var(--tint-lilac-ink)' }}
                >
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>4 题快速体检</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAIConfig(buildDraftAIConfig());
                    setEvalAutoMode(null);
                    setEvalModalOpen(true);
                  }}
                  className="btn-ghost px-3 py-2 rounded-xl text-xs"
                >
                  打开 Eval Lab
                </button>
              </>
            )}
          </div>

          {allowEvalLab && latestEval && (
            <div
              className="rounded-xl px-3.5 py-2.5 text-[11px] font-mono flex flex-wrap items-center justify-between gap-2"
              style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }}
            >
              <span>
                最近评测：{latestEval.modelLabel} · 综合{' '}
                <strong style={{ color: 'var(--text)' }}>
                  {latestEval.overallScore}分 ({latestEval.grade})
                </strong>{' '}
                · 首字 {latestEval.avgTtftMs}ms · 保真 {latestEval.dimensions.grounding} · 去AI味{' '}
                {latestEval.dimensions.antiSlop}
              </span>
              <button
                type="button"
                onClick={() => {
                  setEvalAutoMode(null);
                  setEvalModalOpen(true);
                }}
                className="underline hover:opacity-80"
                style={{ color: 'var(--semantic-focus)' }}
              >
                查看对比
              </button>
            </div>
          )}
        </div>
      </form>

      {/* Cloud Sync Section */}
      <div className={`panel rounded-[24px] p-5 sm:p-6 space-y-4 ${sectionVisibility('cloud')}`}>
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
              {cloudLoggedIn && !cloudHasConflict && cloudOverBudget && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold"
                  style={{
                    backgroundColor: 'var(--tint-coral-soft)',
                    color: 'var(--tint-coral-ink)',
                  }}
                >
                  内容太多暂未上传
                </span>
              )}
              {cloudLoggedIn && !cloudHasConflict && !cloudOverBudget && cloudPending && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium"
                  style={{
                    backgroundColor: 'var(--tint-butter-soft)',
                    color: 'var(--tint-butter-ink)',
                  }}
                >
                  等待同步
                </span>
              )}
            </div>
            <p className="text-xs flex flex-wrap items-center gap-x-2 gap-y-1" style={{ color: 'var(--text-muted)' }}>
              {cloudLoggedIn ? (
                <>
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="w-1.5 h-1.5 rounded-full inline-block"
                      style={{
                        backgroundColor: realtimeConnected
                          ? 'var(--tint-matcha)'
                          : 'var(--tint-butter-ink)',
                      }}
                    />
                    {realtimeConnected ? '实时同步已连接' : '正在连接同步…'}
                  </span>
                  <span>· 当前设备：{deviceName()} · 两边不同时会让你手动二选一</span>
                </>
              ) : (
                '登录后可以在手机、平板和电脑之间自动同步书架、笔记和每日目标'
              )}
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

        {/* Plain-Language Local vs Cloud Sync Quick Guide (10yo UX clarity) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] leading-relaxed">
          {cloudLoggedIn ? (
            <>
              <div
                className="rounded-xl p-2.5 space-y-0.5"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div className="font-semibold">会自动同步</div>
                <p style={{ color: 'var(--text-muted)' }}>
                  藏书、划线、拼图、骨牌、画布、每日目标与阅读技能
                </p>
              </div>
              <div
                className="rounded-xl p-2.5 space-y-0.5"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div className="font-semibold">只留在这台设备</div>
                <p style={{ color: 'var(--text-muted)' }}>
                  字号、行距、深浅外观与个人自定义接口
                </p>
              </div>
              <div
                className="rounded-xl p-2.5 space-y-0.5"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div className="font-semibold">两边不一样时</div>
                <p style={{ color: 'var(--text-muted)' }}>
                  绝不偷偷覆盖，会弹出二选一由你决定保留哪份
                </p>
              </div>
            </>
          ) : (
            <>
              <div
                className="rounded-xl p-2.5 space-y-0.5"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div className="font-semibold">1. 离线直接用</div>
                <p style={{ color: 'var(--text-muted)' }}>
                  不登录也能正常读电子书、划线、做画布和打卡
                </p>
              </div>
              <div
                className="rounded-xl p-2.5 space-y-0.5"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div className="font-semibold">2. 偶尔导出备份</div>
                <p style={{ color: 'var(--text-muted)' }}>
                  数据只在本机，建议定期点下方导出备份防清理
                </p>
              </div>
              <div
                className="rounded-xl p-2.5 space-y-0.5"
                style={{ backgroundColor: 'var(--surface-2)' }}
              >
                <div className="font-semibold">3. 随时升级云端</div>
                <p style={{ color: 'var(--text-muted)' }}>
                  以后登录云端账号时，本机书和笔记不会丢失
                </p>
              </div>
            </>
          )}
        </div>

        {/* T11: Plain-language privacy notice */}
        <div
          className="rounded-2xl p-3 flex items-start gap-2 text-[11px] leading-relaxed"
          style={{
            backgroundColor: 'var(--surface-2)',
            color: 'var(--text-muted)',
          }}
        >
          <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--tint-matcha)' }} />
          <p>
            <strong style={{ color: 'var(--text)' }}>隐私说明：</strong>
            云端模式下，书正文与对话会存到云端服务器，并发送给云端 AI 用于回答；不会用于训练。
          </p>
        </div>

        {!cloudLoggedIn ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenCloudLogin?.()}
                className="btn-brand px-4 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>登录 / 注册云端账号</span>
              </button>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                不登录也能离线使用全部阅读和笔记功能
              </span>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div
              className="panel-subtle rounded-xl px-3.5 py-2.5 text-xs leading-relaxed flex items-start gap-2"
              style={{ color: 'var(--text)' }}
            >
              {cloudHasConflict || cloudOverBudget ? (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--brand)' }} />
              ) : (
                <Cloud className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--tint-sky)' }} />
              )}
              <span className="text-[11px] break-all">
                {cloudOverBudget
                  ? '这次内容太多，没能上传。点下方「清理大图片」后会自动重新同步，你的文字和笔记都不会丢。'
                  : cloudMeta
                    ? cloudMeta.cloud_rev === 0 && !cloudMeta.updated_at
                      ? '云端还是空的，点「立即同步」把本机的书和笔记传上去吧。'
                      : `最近一次云端同步：${cloudMeta.device_name || '其他设备'} 于 ${formatCloudTimestamp(cloudMeta.updated_at)} 保存 · ${cloudMeta.summary?.books ?? 0} 本书 · ${cloudMeta.summary?.puzzles ?? 0} 块拼图 · ${cloudMeta.summary?.dominoDays ?? 0} 天打卡`
                    : '正在查看云端同步状态…'}
              </span>
            </div>

            {indexingStatus?.active && (
              <div
                className="rounded-xl px-3.5 py-2 text-[11px] flex items-center gap-2"
                style={{
                  backgroundColor: 'var(--brand-soft)',
                  color: 'var(--text)',
                }}
              >
                <Sparkles className="w-3.5 h-3.5 animate-pulse shrink-0" style={{ color: 'var(--brand)' }} />
                <span>
                  正在整理书内搜索 ({indexingStatus.done}/{indexingStatus.total})：《{indexingStatus.title}》
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={cloudBusy}
                onClick={() => void handleCloudSync()}
                className="btn-brand px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${cloudBusy ? 'animate-spin' : ''}`} />
                <span>
                  {cloudBusy
                    ? '同步中…'
                    : cloudHasConflict
                      ? '处理两边冲突'
                      : '立即同步'}
                </span>
              </button>
              {cloudOverBudget && (
                <button
                  type="button"
                  disabled={cleaningImages}
                  onClick={() => void handleCleanupLargeImages()}
                  className="btn-primary px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{cleaningImages ? '清理中…' : '清理大图片'}</span>
                </button>
              )}
              <button
                type="button"
                disabled={cloudBusy}
                onClick={() => void handleCloudRefreshStatus()}
                className="btn-ghost px-3.5 py-2 rounded-xl text-xs"
              >
                检查更新
              </button>
            </div>

            {!isAdmin && (
              <div className="pt-3 border-t flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border)' }}>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteAccountOpen(true);
                    setDeleteAccountPassword('');
                  }}
                  className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1.5"
                  style={{ color: 'var(--tint-coral-ink)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>申请注销并清空云端数据</span>
                </button>
                <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  仅清空云端账号与数据，本机书库完好保留
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Reading Skills */}
      <div className={`panel rounded-2xl p-5 sm:p-6 space-y-4 ${sectionVisibility('skills')}`}>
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
                    color: active ? 'var(--accent-ink)' : 'var(--text-muted)',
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
                        color: enabled ? 'var(--accent-ink)' : 'var(--text)',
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
      <div className={`panel rounded-2xl p-5 sm:p-6 space-y-4 ${sectionVisibility('backup')}`}>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">本地 JSON 备份包与数据管理</h3>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            iOS Safari 建议将应用「添加到主屏幕」并每周导出一次备份包，防系统清理缓存。JSON 备份用于完整恢复；Markdown 导出为可读摘录（可拖入 Obsidian / Notion）。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleExport()}
            className="btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 JSON 备份</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void Promise.all([
                db.books.toArray(),
                db.puzzles.toArray(),
                db.dailyThoughtSnapshots.toArray(),
                db.highlights.toArray(),
              ])
                .then(([books, puzzles, snapshots, highlights]) => {
                  const activeBooks = books.filter((b) => !b.deletedAt);
                  const md = buildReadingNotesMarkdown({
                    books: activeBooks,
                    puzzles,
                    snapshots,
                    highlights,
                  });
                  downloadMarkdownFile(`domino-read-notes-${formatDateKey()}.md`, md);
                  showToast('已导出 Markdown 精读笔记');
                })
                .catch(() => showToast('导出 Markdown 失败，请重试'));
            }}
            className="btn-ghost px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
            title="导出人类可读的 Markdown 笔记，直接拖入 Obsidian 或 Notion"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>导出 Markdown</span>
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
                color: confirmClear ? 'var(--semantic-danger-ink)' : 'var(--tint-coral-ink)',
                backgroundColor: confirmClear ? 'var(--semantic-danger)' : undefined,
                borderColor: confirmClear ? 'var(--semantic-danger)' : undefined,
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
              onClick={() => {
                void buildDiagnosticReport()
                  .then((report) => copyTextSafely(report))
                  .then((ok) =>
                    showToast(
                      ok
                        ? '已复制脱敏诊断报告到剪贴板'
                        : '当前浏览器禁止写入剪贴板，请在 HTTPS 或本地地址重试',
                    ),
                  )
                  .catch(() => showToast('复制诊断报告失败，请检查剪贴板权限'));
              }}
              className="btn-ghost px-3 py-1.5 rounded-xl text-xs inline-flex items-center gap-1"
              title="复制不含密钥和书稿内容的运行状态日志，便于排查问题"
            >
              <Copy className="w-3 h-3" />
              <span>复制诊断报告</span>
            </button>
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
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.removeItem('domino_read_reader_coach_v1');
                  localStorage.removeItem('domino_read_canvas_coach_v1');
                } catch {
                  // ignore
                }
                showToast('已重置阅读与画布小贴士，下次打开时将重新引导');
              }}
              className="btn-ghost px-3 py-1.5 rounded-xl text-xs"
            >
              重看功能引导
            </button>
          </div>
        </div>
      </div>

      {/* T4: Recycle Bin (回收站) — Recover or Permanently Purge Soft-Deleted Items */}
      <div className={`panel rounded-[24px] p-5 sm:p-6 space-y-4 ${sectionVisibility('trash')}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Trash2 className="w-4 h-4" style={{ color: 'var(--brand)' }} />
              <h3 className="text-sm font-semibold">回收站</h3>
              <span
                className="text-[11px] font-mono px-2 py-0.5 rounded-full"
                style={{ backgroundColor: 'var(--surface-2)', color: 'var(--text-muted)' }}
              >
                {trashTotalCount} 项
              </span>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              删掉的书、拼图、计划、卡片和划线会先放在这里，点一下就能恢复；彻底清理后才会真正删掉（同时清掉云端书正文）。
            </p>
          </div>
          {trashTotalCount > 0 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={trashBusy}
                onClick={() => void handleEmptyTrash()}
                className="btn-ghost px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1"
                style={
                  confirmEmptyTrash
                    ? { backgroundColor: 'var(--semantic-danger)', color: '#fff', borderColor: 'transparent' }
                    : { color: 'var(--tint-coral-ink)' }
                }
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{confirmEmptyTrash ? '确认清空回收站' : '清空回收站'}</span>
              </button>
              {confirmEmptyTrash && (
                <button
                  type="button"
                  onClick={() => setConfirmEmptyTrash(false)}
                  className="btn-ghost px-2.5 py-1.5 rounded-xl text-xs"
                >
                  取消
                </button>
              )}
            </div>
          )}
        </div>

        {trashTotalCount === 0 ? (
          <div
            className="panel-subtle rounded-2xl p-5 text-center text-xs"
            style={{ color: 'var(--text-muted)' }}
          >
            回收站是空的，删掉的东西都会先安全留在这里。
          </div>
        ) : (
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {trash.books.map((b) => (
              <div
                key={`trash-book-${b.id}`}
                className="panel-subtle rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">书 · 《{b.title}》</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    彻底清理会一并删除这本书的拼图、划线和云端正文
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handleRestoreTrashItem('book', b.id, b.title)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                  >
                    恢复
                  </button>
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handlePurgeTrashItem('book', b.id, b.title)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                    style={{ color: 'var(--tint-coral-ink)' }}
                  >
                    彻底删除
                  </button>
                </div>
              </div>
            ))}
            {trash.puzzles.map((p) => (
              <div
                key={`trash-puzzle-${p.id}`}
                className="panel-subtle rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">拼图 · {p.topicTitle}</div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                    来自《{p.bookTitle}》
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handleRestoreTrashItem('puzzle', p.id, p.topicTitle)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                  >
                    恢复
                  </button>
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handlePurgeTrashItem('puzzle', p.id, p.topicTitle)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                    style={{ color: 'var(--tint-coral-ink)' }}
                  >
                    彻底删除
                  </button>
                </div>
              </div>
            ))}
            {trash.plans.map((pl) => (
              <div
                key={`trash-plan-${pl.id}`}
                className="panel-subtle rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">打卡计划 · {pl.title}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    共 {pl.totalTiles} 天
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handleRestoreTrashItem('plan', pl.id, pl.title)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                  >
                    恢复
                  </button>
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handlePurgeTrashItem('plan', pl.id, pl.title)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                    style={{ color: 'var(--tint-coral-ink)' }}
                  >
                    彻底删除
                  </button>
                </div>
              </div>
            ))}
            {trash.snapshots.map((s) => (
              <div
                key={`trash-snap-${s.id}`}
                className="panel-subtle rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">
                    每日卡片 · {s.dateKey} {s.headline}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handleRestoreTrashItem('snapshot', s.id, s.dateKey)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                  >
                    恢复
                  </button>
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handlePurgeTrashItem('snapshot', s.id, s.dateKey)}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                    style={{ color: 'var(--tint-coral-ink)' }}
                  >
                    彻底删除
                  </button>
                </div>
              </div>
            ))}
            {trash.highlights.map((h) => (
              <div
                key={`trash-hl-${h.id}`}
                className="panel-subtle rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium truncate">划线 · “{h.text}”</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    《{h.bookTitle}》 · {h.dateKey}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handleRestoreTrashItem('highlight', h.id, '划线')}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                  >
                    恢复
                  </button>
                  <button
                    type="button"
                    disabled={trashBusy}
                    onClick={() => void handlePurgeTrashItem('highlight', h.id, '划线')}
                    className="btn-ghost px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
                    style={{ color: 'var(--tint-coral-ink)' }}
                  >
                    彻底删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer Version (single source from /api/v1/health with v2.0.0 fallback) */}
      <div className="text-center text-[11px] pt-1 pb-2" style={{ color: 'var(--text-muted)' }}>
        DominoRead · {serverVersion}
      </div>

      {deleteAccountOpen && (
        <div
          ref={deleteAccountDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-account-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-md"
          style={{ backgroundColor: 'rgba(15, 23, 42, 0.36)' }}
          onClick={() => {
            if (!deleteAccountBusy) setDeleteAccountOpen(false);
          }}
        >
          <div
            className="w-full max-w-sm rounded-3xl p-5 space-y-4 shadow-2xl"
            style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--line-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="delete-account-title" className="text-sm font-semibold">
              注销云端账号并清空云端数据
            </h3>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              这将永久删除你的云端账号、云端快照、书籍正文与登录态，不可恢复。本机 IndexedDB 中的书库、笔记与拼图不会被删除，仍可离线阅读与导出。
            </p>
            <input
              type="password"
              value={deleteAccountPassword}
              onChange={(e) => setDeleteAccountPassword(e.target.value)}
              placeholder="输入当前密码确认"
              autoComplete="current-password"
              className="w-full rounded-xl px-3 py-2 text-sm font-mono outline-none"
              style={{ backgroundColor: 'var(--surface-2)', border: '1px solid var(--line-subtle)' }}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleteAccountBusy}
                onClick={() => setDeleteAccountOpen(false)}
                className="btn-ghost px-3.5 py-2 rounded-xl text-xs"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleteAccountBusy || !deleteAccountPassword.trim()}
                onClick={() => void handleDeleteAccount()}
                className="px-4 py-2 rounded-xl text-xs font-medium disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--semantic-danger)',
                  color: 'var(--semantic-danger-ink)',
                }}
              >
                {deleteAccountBusy ? '注销中…' : '确认注销并清空云端'}
              </button>
            </div>
          </div>
        </div>
      )}

      {conflictState && (
        <Suspense fallback={null}>
          <CloudConflictModal
            conflict={conflictState}
            onCancel={() => setConflictState(null)}
            onResolved={async () => {
              setConflictState(null);
              await onDataChanged();
              await refreshStats();
            }}
          />
        </Suspense>
      )}

      {allowEvalLab && evalModalOpen && (
        <Suspense fallback={null}>
          <AIEvalLabModal
            open={evalModalOpen}
            config={buildDraftAIConfig()}
            autoRunMode={evalAutoMode}
            onClose={() => {
              setEvalModalOpen(false);
              setEvalAutoMode(null);
            }}
            onToast={showToast}
            onRunSaved={(run) => setLatestEval(run)}
          />
        </Suspense>
      )}
    </section>
  );
}
