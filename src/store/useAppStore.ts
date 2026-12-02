import { create } from 'zustand';
import type { AIConfig, ReadingSkill } from '../types/domino';

export type TabKey = 'bookshelf' | 'reader' | 'domino' | 'cards' | 'settings';
export type PageMode = 'curl' | 'slide' | 'scroll';
export type PaperTheme = 'auto' | 'ink' | 'parchment' | 'sage' | 'snow';

export const AI_CONFIG_KEY = 'domino_read_ai_config_v1';
export const THEME_KEY = 'domino_read_theme_v1';
export const SKILLS_KEY = 'domino_read_skills_v1';

export const DEFAULT_READING_SKILLS: ReadingSkill[] = [
  {
    id: 'skill_dissect',
    name: '拆解论证',
    prompt: '请拆解这段内容的核心论点、隐含前提与论证逻辑，用 3 条简洁要点呈现。',
    isBuiltin: true,
  },
  {
    id: 'skill_explain',
    name: '通俗解释',
    prompt: '请用通俗易懂的语言和一个贴近生活的类比，帮我真正理解这段话。',
    isBuiltin: true,
  },
  {
    id: 'skill_counter',
    name: '反方质疑',
    prompt: '请站在理性反方立场，指出这段观点可能存在的盲点、适用边界或反例。',
    isBuiltin: true,
  },
  {
    id: 'skill_context',
    name: '联系上下文',
    prompt: '请结合当前章节上下文，说明这段话在整章结构中起到了什么承上启下的作用。',
    isBuiltin: true,
  },
];

function loadInitialAIConfig(): AIConfig {
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AIConfig>;
      return {
        baseUrl: parsed.baseUrl || 'https://api.openai.com/v1',
        apiKey: parsed.apiKey || '',
        model: parsed.model || 'gpt-4o-mini',
        embeddingModel: parsed.embeddingModel || '',
        dailyGoal: parsed.dailyGoal || 1500,
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    embeddingModel: '',
    dailyGoal: 1500,
  };
}

function loadInitialDarkMode(): boolean {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved ? saved === 'dark' : true;
  } catch {
    return true;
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
  pageMode: PageMode;
  paperTheme: PaperTheme;
  immersiveReader: boolean;
  aiConfig: AIConfig;
  readingSkills: ReadingSkill[];
  continuationQuote: string | null;
  toastMessage: string | null;
  setTab: (tab: TabKey) => void;
  setActiveBookId: (id: string | null) => void;
  toggleDarkMode: () => void;
  setFontSize: (size: number) => void;
  toggleFontStyle: () => void;
  setLineHeight: (lh: number) => void;
  setPageMode: (mode: PageMode) => void;
  setPaperTheme: (theme: PaperTheme) => void;
  setImmersiveReader: (val: boolean) => void;
  toggleImmersiveReader: () => void;
  setAIConfig: (config: AIConfig) => void;
  addReadingSkill: (skill: Omit<ReadingSkill, 'id'>) => void;
  removeReadingSkill: (id: string) => void;
  setReadingSkills: (skills: ReadingSkill[]) => void;
  resetLocalPreferences: () => void;
  setContinuationQuote: (quote: string | null) => void;
  showToast: (msg: string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  tab: 'reader',
  activeBookId: 'book_sample_1',
  darkMode: loadInitialDarkMode(),
  fontSize: 16.5,
  fontStyle: 'serif',
  lineHeight: 1.9,
  pageMode: 'curl',
  paperTheme: 'auto',
  immersiveReader: false,
  aiConfig: loadInitialAIConfig(),
  readingSkills: loadInitialSkills(),
  continuationQuote: null,
  toastMessage: null,
  setTab: (tab) => set({ tab, immersiveReader: false }),
  setActiveBookId: (activeBookId) => set({ activeBookId }),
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
  setLineHeight: (lineHeight) => set({ lineHeight }),
  setPageMode: (pageMode) => set({ pageMode }),
  setPaperTheme: (paperTheme) => set({ paperTheme }),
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
          isBuiltin: false,
        },
      ];
      persistSkills(next);
      return { readingSkills: next };
    }),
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
    } catch {
      // ignore
    }
    set({
      aiConfig: {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: 'gpt-4o-mini',
        dailyGoal: 1500,
      },
      readingSkills: DEFAULT_READING_SKILLS,
      activeBookId: null,
    });
  },
  setContinuationQuote: (continuationQuote) => set({ continuationQuote }),
  showToast: (toastMessage) => {
    set({ toastMessage });
    window.setTimeout(() => {
      set((s) => (s.toastMessage === toastMessage ? { toastMessage: null } : s));
    }, 2400);
  },
}));
