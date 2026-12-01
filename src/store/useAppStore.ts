import { create } from 'zustand';
import type { AIConfig } from '../types/domino';

export type TabKey = 'bookshelf' | 'reader' | 'cards' | 'settings';

const AI_CONFIG_KEY = 'domino_read_ai_config_v1';
const THEME_KEY = 'domino_read_theme_v1';

function loadInitialAIConfig(): AIConfig {
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AIConfig>;
      return {
        baseUrl: parsed.baseUrl || 'https://api.openai.com/v1',
        apiKey: parsed.apiKey || '',
        model: parsed.model || 'gpt-4o-mini',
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

interface AppState {
  tab: TabKey;
  activeBookId: string | null;
  darkMode: boolean;
  fontSize: number;
  fontStyle: 'serif' | 'sans';
  aiConfig: AIConfig;
  continuationQuote: string | null;
  toastMessage: string | null;
  setTab: (tab: TabKey) => void;
  setActiveBookId: (id: string | null) => void;
  toggleDarkMode: () => void;
  setFontSize: (size: number) => void;
  toggleFontStyle: () => void;
  setAIConfig: (config: AIConfig) => void;
  setContinuationQuote: (quote: string | null) => void;
  showToast: (msg: string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  tab: 'reader',
  activeBookId: 'book_sample_1',
  darkMode: loadInitialDarkMode(),
  fontSize: 16.5,
  fontStyle: 'serif',
  aiConfig: loadInitialAIConfig(),
  continuationQuote: null,
  toastMessage: null,
  setTab: (tab) => set({ tab }),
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
  setAIConfig: (aiConfig) => {
    try {
      localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(aiConfig));
    } catch {
      // ignore
    }
    set({ aiConfig });
  },
  setContinuationQuote: (continuationQuote) => set({ continuationQuote }),
  showToast: (toastMessage) => {
    set({ toastMessage });
    window.setTimeout(() => {
      set((s) => (s.toastMessage === toastMessage ? { toastMessage: null } : s));
    }, 2200);
  },
}));
