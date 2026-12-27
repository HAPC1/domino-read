import { importWithRecovery } from './chunkRecovery';

export type PrefetchTabKey =
  | 'bookshelf'
  | 'reader'
  | 'domino'
  | 'cards'
  | 'settings'
  | 'paper_ai';

// 所有路由分包都经过 importWithRecovery：弱网重试一次、发版后自动刷新一次。
export const loadBookshelfView = () =>
  importWithRecovery(() => import('../features/reader/BookshelfView'));
export const loadBookshelf3DCarousel = () =>
  importWithRecovery(() => import('../features/reader/Bookshelf3DCarousel'));
export const loadReaderView = () =>
  importWithRecovery(() => import('../features/reader/ReaderView'));
export const loadPaperBookAIView = () =>
  importWithRecovery(() => import('../features/paper/PaperBookAIView'));
export const loadDominoView = () =>
  importWithRecovery(() => import('../features/domino/DominoView'));
export const loadCardsView = () =>
  importWithRecovery(() => import('../features/cards/CardsView'));
export const loadSettingsView = () =>
  importWithRecovery(() => import('../features/settings/SettingsView'));

const prefetched = new Set<string>();

/**
 * Idempotently prefetches a route chunk on hover/focus/idle so clicking a tab
 * or book opens near-instantly across mobile, tablet, and desktop.
 */
export function preloadTab(tab: PrefetchTabKey): void {
  if (prefetched.has(tab)) return;
  prefetched.add(tab);

  switch (tab) {
    case 'bookshelf':
      void loadBookshelfView().catch(() => prefetched.delete(tab));
      void loadBookshelf3DCarousel().catch(() => {});
      break;
    case 'reader':
      void loadReaderView().catch(() => prefetched.delete(tab));
      break;
    case 'paper_ai':
      void loadPaperBookAIView().catch(() => prefetched.delete(tab));
      break;
    case 'domino':
      void loadDominoView().catch(() => prefetched.delete(tab));
      break;
    case 'cards':
      void loadCardsView().catch(() => prefetched.delete(tab));
      break;
    case 'settings':
      void loadSettingsView().catch(() => prefetched.delete(tab));
      break;
  }
}
