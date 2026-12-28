import { create } from 'zustand';
import { DEFAULT_ACTIVE_READING_SKILLS } from '../data/readingSkills';
import { cloud, type CloudMeta, type UserCapabilities } from '../lib/domino-cloud';
import { recordDiagnostic } from '../services/storageGuard';
import {
  DEFAULT_DAILY_GOAL,
  type AIConfig,
  type CloudSyncedSettings,
  type ReadingSkill,
} from '../types/domino';

export type TabKey = 'bookshelf' | 'reader' | 'domino' | 'cards' | 'settings' | 'paper_ai';
export type UsageMode = 'unset' | 'local' | 'cloud';
export type PageMode = 'curl' | 'slide' | 'scroll';
export type PaperTheme = 'auto' | 'snow' | 'fog' | 'sage' | 'parchment' | 'ink';

export { DEFAULT_DAILY_GOAL };
export const DEFAULT_BYOK_MODEL = 'gpt-4o-mini';

export interface IndexingStatus {
  active: boolean;
  done: number;
  total: number;
  title: string;
}

export interface ReaderJumpTarget {
  bookId: string;
  chapterIndex: number;
  paragraphIndex: number;
  quote?: string;
}

export const AI_CONFIG_KEY = 'domino_read_ai_config_v1';
export const THEME_KEY = 'domino_read_theme_v1';
export const SKILLS_KEY = 'domino_read_skills_v1';
export const CLOUD_LAST_SYNC_KEY = 'domino.cloud.lastSyncAt';
export const CLOUD_PENDING_KEY = 'domino.cloud.pending';
export const USAGE_MODE_KEY = 'domino_read_usage_mode_v1';
export const LOCAL_BANNER_KEY = 'domino_read_local_banner_dismissed_v1';
export const LOW_POWER_MODE_KEY = 'domino_read_low_power_v1';

function safeSetLocalStorage(key: string, value: string, scope: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    recordDiagnostic(
      'warn',
      scope,
      `localStorage.setItem(${key}) failed: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
}

function safeRemoveLocalStorage(key: string, scope: string): void {
  try {
    localStorage.removeItem(key);
  } catch (err) {
    recordDiagnostic(
      'warn',
      scope,
      `localStorage.removeItem(${key}) failed: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }
}

function loadInitialLowPowerMode(): boolean {
  try {
    return localStorage.getItem(LOW_POWER_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

function loadInitialLocalBannerDismissed(): boolean {
  try {
    return localStorage.getItem(LOCAL_BANNER_KEY) === '1';
  } catch {
    return false;
  }
}

function loadInitialUsageMode(): UsageMode {
  if (cloud.loggedIn) return 'cloud';
  try {
    const raw = localStorage.getItem(USAGE_MODE_KEY);
    if (raw === 'local' || raw === 'cloud') return raw;
  } catch {
    // ignore
  }
  return 'unset';
}

function loadInitialCloudPending(): boolean {
  try {
    return localStorage.getItem(CLOUD_PENDING_KEY) === '1';
  } catch {
    return false;
  }
}

export const DEFAULT_READING_SKILLS: ReadingSkill[] = DEFAULT_ACTIVE_READING_SKILLS;

function createDefaultAIConfig(): AIConfig {
  return {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: DEFAULT_BYOK_MODEL,
    fastModel: '',
    embeddingModel: '',
    dailyGoal: DEFAULT_DAILY_GOAL,
    persona: 'editor',
    replyLength: 'standard',
    antiSpoiler: true,
    antiSlop: true,
    socraticGuard: false,
    collapseReasoning: true,
    chatTemperature: 0.55,
    extractionTemperature: 0.2,
    customSystemAddon: '',
    profiles: [],
    activeProfileId: undefined,
  };
}

function loadInitialAIConfig(): AIConfig {
  const defaults = createDefaultAIConfig();
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AIConfig>;
      return {
        ...defaults,
        ...parsed,
        baseUrl: parsed.baseUrl || defaults.baseUrl,
        apiKey: parsed.apiKey || '',
        model: parsed.model || defaults.model,
        fastModel: parsed.fastModel || '',
        embeddingModel: parsed.embeddingModel || '',
        dailyGoal: parsed.dailyGoal || defaults.dailyGoal,
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
      };
    }
  } catch {
    // ignore storage errors
  }
  return defaults;
}

function loadInitialDarkMode(): boolean {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved ? saved === 'dark' : false;
  } catch {
    return false;
  }
}

function loadInitialSkills(): ReadingSkill[] {
  try {
    const raw = localStorage.getItem(SKILLS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ReadingSkill[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_READING_SKILLS;
}

function persistSkills(skills: ReadingSkill[]) {
  safeSetLocalStorage(SKILLS_KEY, JSON.stringify(skills), 'store.skills');
}

interface AppState {
  tab: TabKey;
  activeBookId: string | null;
  darkMode: boolean;
  fontSize: number;
  fontStyle: 'serif' | 'sans';
  lineHeight: number;
  paragraphGap: number;
  pageMarginX: number;
  pageMode: PageMode;
  paperTheme: PaperTheme;
  readerBrightness: number;
  eyeCareWarmth: boolean;
  twoPageSpread: boolean;
  showParaBubbles: boolean;
  immersiveReader: boolean;
  canvasLandscape: boolean;
  aiConfig: AIConfig;
  readingSkills: ReadingSkill[];
  continuationQuote: string | null;
  pendingReaderJump: ReaderJumpTarget | null;
  toastMessage: string | null;
  shelfCatalogOpen: boolean;
  shelfStatusLabel: string;
  cloudLoggedIn: boolean;
  cloudMeta: CloudMeta | null;
  cloudHasConflict: boolean;
  cloudPending: boolean;
  cloudOverBudget: boolean;
  indexingStatus: IndexingStatus | null;
  lowPowerMode: boolean;
  usageMode: UsageMode;
  localBannerDismissed: boolean;
  capabilities: UserCapabilities | null;
  realtimeConnected: boolean;
  setRealtimeConnected: (connected: boolean) => void;
  setCloudOverBudget: (overBudget: boolean) => void;
  setIndexingStatus: (status: IndexingStatus | null) => void;
  toggleLowPowerMode: () => void;
  applySyncedSettings: (settings?: CloudSyncedSettings) => void;
  setTab: (tab: TabKey) => void;
  setUsageMode: (mode: UsageMode) => void;
  dismissLocalBanner: () => void;
  setCapabilities: (caps: UserCapabilities | null) => void;
  setActiveBookId: (id: string | null) => void;
  setShelfCatalogOpen: (open: boolean) => void;
  setShelfStatusLabel: (label: string) => void;
  setCloudLoggedIn: (loggedIn: boolean) => void;
  setCloudMeta: (meta: CloudMeta | null) => void;
  setCloudHasConflict: (hasConflict: boolean) => void;
  setCloudPending: (pending: boolean) => void;
  markCloudSynced: (meta?: CloudMeta | null) => void;
  resetCloudState: () => void;
  toggleDarkMode: () => void;
  setFontSize: (size: number) => void;
  toggleFontStyle: () => void;
  setLineHeight: (lh: number) => void;
  setParagraphGap: (gap: number) => void;
  setPageMarginX: (margin: number) => void;
  setPageMode: (mode: PageMode) => void;
  setPaperTheme: (theme: PaperTheme) => void;
  setReaderBrightness: (val: number) => void;
  toggleEyeCareWarmth: () => void;
  toggleTwoPageSpread: () => void;
  toggleShowParaBubbles: () => void;
  setImmersiveReader: (val: boolean) => void;
  toggleImmersiveReader: () => void;
  setCanvasLandscape: (val: boolean) => void;
  setAIConfig: (config: AIConfig) => void;
  addReadingSkill: (skill: Omit<ReadingSkill, 'id'>) => void;
  toggleCuratedSkill: (skill: ReadingSkill) => boolean;
  removeReadingSkill: (id: string) => void;
  setReadingSkills: (skills: ReadingSkill[]) => void;
  resetLocalPreferences: () => void;
  setContinuationQuote: (quote: string | null) => void;
  setPendingReaderJump: (target: ReaderJumpTarget | null) => void;
  showToast: (msg: string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  tab: 'bookshelf',
  activeBookId: 'book_sample_1',
  darkMode: loadInitialDarkMode(),
  fontSize: 16.5,
  fontStyle: 'serif',
  lineHeight: 1.9,
  paragraphGap: 0.9,
  pageMarginX: 40,
  pageMode: 'curl',
  paperTheme: 'auto',
  readerBrightness: 100,
  eyeCareWarmth: false,
  twoPageSpread: true,
  showParaBubbles: true,
  immersiveReader: false,
  canvasLandscape: false,
  aiConfig: loadInitialAIConfig(),
  readingSkills: loadInitialSkills(),
  continuationQuote: null,
  pendingReaderJump: null,
  toastMessage: null,
  shelfCatalogOpen: false,
  shelfStatusLabel: '书廊',
  cloudLoggedIn: cloud.loggedIn,
  cloudMeta: null,
  cloudHasConflict: false,
  cloudPending: loadInitialCloudPending(),
  cloudOverBudget: false,
  indexingStatus: null,
  lowPowerMode: loadInitialLowPowerMode(),
  usageMode: loadInitialUsageMode(),
  localBannerDismissed: loadInitialLocalBannerDismissed(),
  capabilities: null,
  realtimeConnected: false,
  setRealtimeConnected: (realtimeConnected) => set({ realtimeConnected }),
  setCloudOverBudget: (cloudOverBudget) => set({ cloudOverBudget }),
  setIndexingStatus: (indexingStatus) => set({ indexingStatus }),
  toggleLowPowerMode: () =>
    set((s) => {
      const next = !s.lowPowerMode;
      safeSetLocalStorage(LOW_POWER_MODE_KEY, next ? '1' : '0', 'store.lowPower');
      return { lowPowerMode: next };
    }),
  applySyncedSettings: (settings) => {
    if (!settings) return;
    set((s) => {
      const nextSkills =
        Array.isArray(settings.readingSkills) && settings.readingSkills.length > 0
          ? settings.readingSkills
          : s.readingSkills;
      if (nextSkills !== s.readingSkills) {
        persistSkills(nextSkills);
      }
      const nextDailyGoal =
        typeof settings.dailyGoal === 'number' &&
        Number.isFinite(settings.dailyGoal) &&
        settings.dailyGoal >= 100
          ? Math.round(settings.dailyGoal)
          : s.aiConfig.dailyGoal;
      const nextAIConfig =
        nextDailyGoal !== s.aiConfig.dailyGoal
          ? { ...s.aiConfig, dailyGoal: nextDailyGoal }
          : s.aiConfig;
      if (nextAIConfig !== s.aiConfig) {
        safeSetLocalStorage(AI_CONFIG_KEY, JSON.stringify(nextAIConfig), 'store.aiConfig');
      }
      return {
        readingSkills: nextSkills,
        aiConfig: nextAIConfig,
      };
    });
  },
  setTab: (tab) =>
    set({ tab, immersiveReader: false, canvasLandscape: false, shelfCatalogOpen: false }),
  setUsageMode: (usageMode) => {
    if (usageMode === 'unset') {
      safeRemoveLocalStorage(USAGE_MODE_KEY, 'store.usageMode');
    } else {
      safeSetLocalStorage(USAGE_MODE_KEY, usageMode, 'store.usageMode');
    }
    set({ usageMode });
  },
  dismissLocalBanner: () => {
    safeSetLocalStorage(LOCAL_BANNER_KEY, '1', 'store.banner');
    set({ localBannerDismissed: true });
  },
  setCapabilities: (capabilities) => set({ capabilities }),
  setActiveBookId: (activeBookId) => set({ activeBookId }),
  setShelfCatalogOpen: (shelfCatalogOpen) => set({ shelfCatalogOpen }),
  setShelfStatusLabel: (shelfStatusLabel) => set({ shelfStatusLabel }),
  setCloudLoggedIn: (cloudLoggedIn) => set({ cloudLoggedIn }),
  setCloudMeta: (cloudMeta) => set({ cloudMeta }),
  setCloudHasConflict: (cloudHasConflict) => set({ cloudHasConflict }),
  setCloudPending: (cloudPending) => {
    if (cloudPending) {
      safeSetLocalStorage(CLOUD_PENDING_KEY, '1', 'store.cloudPending');
    } else {
      safeRemoveLocalStorage(CLOUD_PENDING_KEY, 'store.cloudPending');
    }
    set({ cloudPending });
  },
  markCloudSynced: (meta) => {
    safeSetLocalStorage(CLOUD_LAST_SYNC_KEY, String(Date.now()), 'store.cloudSync');
    safeRemoveLocalStorage(CLOUD_PENDING_KEY, 'store.cloudSync');
    set((s) => ({
      cloudPending: false,
      cloudHasConflict: false,
      cloudOverBudget: false,
      cloudMeta: meta !== undefined ? meta : s.cloudMeta,
    }));
  },
  resetCloudState: () => {
    safeRemoveLocalStorage(CLOUD_LAST_SYNC_KEY, 'store.cloudReset');
    safeRemoveLocalStorage(CLOUD_PENDING_KEY, 'store.cloudReset');
    set((s) => ({
      cloudLoggedIn: false,
      cloudMeta: null,
      cloudHasConflict: false,
      cloudPending: false,
      cloudOverBudget: false,
      indexingStatus: null,
      capabilities: null,
      realtimeConnected: false,
      usageMode: s.usageMode === 'cloud' ? 'local' : s.usageMode,
    }));
  },
  toggleDarkMode: () =>
    set((s) => {
      const next = !s.darkMode;
      safeSetLocalStorage(THEME_KEY, next ? 'dark' : 'light', 'store.theme');
      return { darkMode: next };
    }),
  setFontSize: (fontSize) =>
    set({ fontSize: Math.max(13.5, Math.min(24, fontSize)) }),
  toggleFontStyle: () =>
    set((s) => ({ fontStyle: s.fontStyle === 'serif' ? 'sans' : 'serif' })),
  setLineHeight: (lineHeight) =>
    set({ lineHeight: Math.max(1.4, Math.min(2.4, lineHeight)) }),
  setParagraphGap: (paragraphGap) =>
    set({ paragraphGap: Math.max(0.4, Math.min(2.0, paragraphGap)) }),
  setPageMarginX: (pageMarginX) =>
    set({ pageMarginX: Math.max(16, Math.min(72, pageMarginX)) }),
  setPageMode: (pageMode) => set({ pageMode }),
  setPaperTheme: (paperTheme) => set({ paperTheme }),
  setReaderBrightness: (readerBrightness) =>
    set({ readerBrightness: Math.max(40, Math.min(100, readerBrightness)) }),
  toggleEyeCareWarmth: () => set((s) => ({ eyeCareWarmth: !s.eyeCareWarmth })),
  toggleTwoPageSpread: () => set((s) => ({ twoPageSpread: !s.twoPageSpread })),
  toggleShowParaBubbles: () =>
    set((s) => ({ showParaBubbles: !s.showParaBubbles })),
  setImmersiveReader: (immersiveReader) => set({ immersiveReader }),
  toggleImmersiveReader: () =>
    set((s) => ({ immersiveReader: !s.immersiveReader })),
  setCanvasLandscape: (canvasLandscape) => set({ canvasLandscape }),
  setAIConfig: (aiConfig) => {
    safeSetLocalStorage(AI_CONFIG_KEY, JSON.stringify(aiConfig), 'store.aiConfig');
    set((s) => {
      const goalChanged = s.aiConfig.dailyGoal !== aiConfig.dailyGoal;
      if (goalChanged && cloud.loggedIn) {
        safeSetLocalStorage(CLOUD_PENDING_KEY, '1', 'store.cloudPending');
        return { aiConfig, cloudPending: true };
      }
      return { aiConfig };
    });
  },
  addReadingSkill: (skill) =>
    set((s) => {
      const next: ReadingSkill[] = [
        ...s.readingSkills,
        {
          id: `skill_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: skill.name.trim(),
          prompt: skill.prompt.trim(),
          category: skill.category?.trim() || '自定义',
          description: skill.description?.trim(),
          isBuiltin: false,
        },
      ];
      persistSkills(next);
      if (cloud.loggedIn) {
        safeSetLocalStorage(CLOUD_PENDING_KEY, '1', 'store.cloudPending');
        return { readingSkills: next, cloudPending: true };
      }
      return { readingSkills: next };
    }),
  toggleCuratedSkill: (skill) => {
    let added = false;
    set((s) => {
      const exists = s.readingSkills.some((item) => item.id === skill.id);
      if (exists) {
        if (s.readingSkills.length <= 1) {
          return s;
        }
        const next = s.readingSkills.filter((item) => item.id !== skill.id);
        persistSkills(next);
        added = false;
        if (cloud.loggedIn) {
          safeSetLocalStorage(CLOUD_PENDING_KEY, '1', 'store.cloudPending');
          return { readingSkills: next, cloudPending: true };
        }
        return { readingSkills: next };
      }
      const next = [...s.readingSkills, { ...skill, isBuiltin: true }];
      persistSkills(next);
      added = true;
      if (cloud.loggedIn) {
        safeSetLocalStorage(CLOUD_PENDING_KEY, '1', 'store.cloudPending');
        return { readingSkills: next, cloudPending: true };
      }
      return { readingSkills: next };
    });
    return added;
  },
  removeReadingSkill: (id) =>
    set((s) => {
      const next = s.readingSkills.filter((item) => item.id !== id);
      const safeNext = next.length > 0 ? next : DEFAULT_READING_SKILLS;
      persistSkills(safeNext);
      if (cloud.loggedIn) {
        safeSetLocalStorage(CLOUD_PENDING_KEY, '1', 'store.cloudPending');
        return { readingSkills: safeNext, cloudPending: true };
      }
      return { readingSkills: safeNext };
    }),
  setReadingSkills: (skills) => {
    const safeNext = skills.length > 0 ? skills : DEFAULT_READING_SKILLS;
    persistSkills(safeNext);
    if (cloud.loggedIn) {
      safeSetLocalStorage(CLOUD_PENDING_KEY, '1', 'store.cloudPending');
      set({ readingSkills: safeNext, cloudPending: true });
      return;
    }
    set({ readingSkills: safeNext });
  },
  resetLocalPreferences: () => {
    try {
      localStorage.removeItem(AI_CONFIG_KEY);
      localStorage.removeItem(SKILLS_KEY);
      localStorage.removeItem('domino_read_eval_history_v1');
    } catch {
      // ignore
    }
    set({
      aiConfig: createDefaultAIConfig(),
      readingSkills: DEFAULT_READING_SKILLS,
      activeBookId: null,
    });
  },
  setContinuationQuote: (continuationQuote) => set({ continuationQuote }),
  setPendingReaderJump: (pendingReaderJump) => set({ pendingReaderJump }),
  showToast: (toastMessage) => {
    set({ toastMessage });
    window.setTimeout(() => {
      set((s) => (s.toastMessage === toastMessage ? { toastMessage: null } : s));
    }, 2400);
  },
}));
