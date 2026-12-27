import { create } from 'zustand';
import { DEFAULT_ACTIVE_READING_SKILLS } from '../data/readingSkills';
import { cloud, type CloudMeta, type UserCapabilities } from '../lib/domino-cloud';
import type { AIConfig, ReadingSkill } from '../types/domino';

export type TabKey = 'bookshelf' | 'reader' | 'domino' | 'cards' | 'settings' | 'paper_ai' | 'admin';
export type UsageMode = 'unset' | 'local' | 'cloud';
export type PageMode = 'curl' | 'slide' | 'scroll';
export type PaperTheme = 'auto' | 'snow' | 'fog' | 'sage' | 'parchment' | 'ink';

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
    model: 'gpt-4o-mini',
    fastModel: '',
    embeddingModel: '',
    dailyGoal: 1500,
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
  try {
    localStorage.setItem(SKILLS_KEY, JSON.stringify(skills));
  } catch {
    // ignore
  }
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
  usageMode: UsageMode;
  localBannerDismissed: boolean;
  capabilities: UserCapabilities | null;
  realtimeConnected: boolean;
  setRealtimeConnected: (connected: boolean) => void;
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
  usageMode: loadInitialUsageMode(),
  localBannerDismissed: loadInitialLocalBannerDismissed(),
  capabilities: null,
  realtimeConnected: false,
  setRealtimeConnected: (realtimeConnected) => set({ realtimeConnected }),
  setTab: (tab) => set({ tab, immersiveReader: false, shelfCatalogOpen: false }),
  setUsageMode: (usageMode) => {
    try {
      if (usageMode === 'unset') {
        localStorage.removeItem(USAGE_MODE_KEY);
      } else {
        localStorage.setItem(USAGE_MODE_KEY, usageMode);
      }
    } catch {
      // ignore
    }
    set({ usageMode });
  },
  dismissLocalBanner: () => {
    try {
      localStorage.setItem(LOCAL_BANNER_KEY, '1');
    } catch {
      // ignore
    }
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
    try {
      if (cloudPending) {
        localStorage.setItem(CLOUD_PENDING_KEY, '1');
      } else {
        localStorage.removeItem(CLOUD_PENDING_KEY);
      }
    } catch {
      // ignore
    }
    set({ cloudPending });
  },
  markCloudSynced: (meta) => {
    try {
      localStorage.setItem(CLOUD_LAST_SYNC_KEY, String(Date.now()));
      localStorage.removeItem(CLOUD_PENDING_KEY);
    } catch {
      // ignore
    }
    set((s) => ({
      cloudPending: false,
      cloudHasConflict: false,
      cloudMeta: meta !== undefined ? meta : s.cloudMeta,
    }));
  },
  resetCloudState: () => {
    try {
      localStorage.removeItem(CLOUD_LAST_SYNC_KEY);
      localStorage.removeItem(CLOUD_PENDING_KEY);
    } catch {
      // ignore
    }
    set((s) => ({
      cloudLoggedIn: false,
      cloudMeta: null,
      cloudHasConflict: false,
      cloudPending: false,
      capabilities: null,
      realtimeConnected: false,
      usageMode: s.usageMode === 'cloud' ? 'local' : s.usageMode,
      tab: s.tab === 'admin' ? 'bookshelf' : s.tab,
    }));
  },
  toggleDarkMode: () =>
    set((s) => {
      const next = !s.darkMode;
      try {
        localStorage.setItem(THEME_KEY, next ? 'dark' : 'light');
      } catch {
        // ignore
      }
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
  setAIConfig: (aiConfig) => {
    try {
      localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(aiConfig));
    } catch {
      // ignore
    }
    set({ aiConfig });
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
        return { readingSkills: next };
      }
      const next = [...s.readingSkills, { ...skill, isBuiltin: true }];
      persistSkills(next);
      added = true;
      return { readingSkills: next };
    });
    return added;
  },
  removeReadingSkill: (id) =>
    set((s) => {
      const next = s.readingSkills.filter((item) => item.id !== id);
      const safeNext = next.length > 0 ? next : DEFAULT_READING_SKILLS;
      persistSkills(safeNext);
      return { readingSkills: safeNext };
    }),
  setReadingSkills: (skills) => {
    const safeNext = skills.length > 0 ? skills : DEFAULT_READING_SKILLS;
    persistSkills(safeNext);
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
