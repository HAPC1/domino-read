import type { TabKey } from '../store/useAppStore';

export const loadBookshelfView = () => import('../features/reader/BookshelfView');
export const loadBookshelf3DCarousel = () =>
  import('../features/reader/Bookshelf3DCarousel');
export const loadReaderView = () => import('../features/reader/ReaderView');
export const loadPaperBookAIView = () => import('../features/paper/PaperBookAIView');
export const loadDominoView = () => import('../features/domino/DominoView');
export const loadCardsView = () => import('../features/cards/CardsView');
export const loadSettingsView = () => import('../features/settings/SettingsView');

const prefetched = new Set<string>();

/**
 * Idempotently prefetches a route chunk on hover/focus/idle so clicking a tab
 * or book opens near-instantly across mobile, tablet, and desktop.
 */
export function preloadTab(tab: TabKey): void {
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
