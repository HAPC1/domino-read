import { Component, lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Pencil,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { seedPublicDomainBooks } from '../../db/boot';
import { deleteBookAndCleanup, getBookDeleteImpact } from '../../db/repository';
import { db } from '../../db/schema';
import {
  attachBookTextIfWithinLimit,
  buildBookTextAndManifest,
  cloud,
  decodeText,
  hydrateCloudBooksAfterPull,
} from '../../services/cloudSync';
import { useAppStore } from '../../store/useAppStore';
import type { BookRecord } from '../../types/domino';
import { createId, formatDateTime, formatRelativeTime } from '../../utils/date';
import { preloadTab } from '../../utils/tabPrefetch';

const PRESET_CATEGORIES = [
  '文学小说',
  '社科人文',
  '哲学思辨',
  '科技商业',
  '历史传记',
  '效率成长',
];

const Bookshelf3DCarousel = lazy(() => import('./Bookshelf3DCarousel'));

// Archival clothbound hardcover thumbnail palette matching the 3D gallery
const PASTEL_COVERS = [
  { bg: '#2c4035', block: '#dac296', ink: '#efe5d2' }, // Deep Forest Moss
  { bg: '#9b6a42', block: '#f0dec0', ink: '#faf3e6' }, // Caramel Kraft
  { bg: '#27384c', block: '#dec79f', ink: '#eee6d7' }, // Archival Indigo
  { bg: '#eae1d1', block: '#3a322b', ink: '#26201b' }, // Cotton Rag
  { bg: '#8d4b3c', block: '#ebd3b0', ink: '#f7eee2' }, // Terracotta Clay
];

function getPastelCover(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return PASTEL_COVERS[hash % PASTEL_COVERS.length];
}

function MinimalBookThumb({ book }: { book: BookRecord }) {
  const palette = getPastelCover(book.id);
  if (book.coverDataUrl) {
    return (
      <img
        src={book.coverDataUrl}
        alt={book.title}
        className="w-12 h-16 rounded-[10px] object-cover border shrink-0"
        style={{ borderColor: 'var(--border)' }}
      />
    );
  }
  return (
    <div
      className="w-12 h-16 rounded-[10px] shrink-0 flex flex-col justify-between p-1.5 select-none relative overflow-hidden"
      style={{
        backgroundColor: palette.bg,
        color: palette.ink,
        boxShadow:
          'inset 3px 0 0 rgba(0,0,0,0.22), inset 4px 0 0 rgba(255,248,236,0.14)',
      }}
    >
      <span className="font-editorial text-[9px] font-semibold leading-tight line-clamp-3 pl-0.5">
        {book.title}
      </span>
      <span
        className="w-3.5 h-1 rounded-full self-end opacity-80"
        style={{ backgroundColor: palette.block }}
      />
    </div>
  );
}

class Shelf3DErrorBoundary extends Component<
  { children: ReactNode; onOpenCatalog: () => void },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-dvh flex flex-col items-center justify-center p-8 text-center space-y-3">
          <p className="text-sm font-medium">3D 书廊暂不可用</p>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            请打开馆藏目录浏览与阅读你的本地电子书。
          </p>
          <button
            type="button"
            onClick={this.props.onOpenCatalog}
            className="btn-primary px-5 py-2 rounded-full text-xs font-medium"
          >
            打开馆藏目录
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function BookshelfView() {
  const {
    activeBookId,
    setActiveBookId,
    setTab,
    darkMode,
    lowPowerMode,
    shelfCatalogOpen,
    setShelfCatalogOpen,
    showToast,
  } = useAppStore();

  const [books, setBooks] = useState<BookRecord[]>([]);
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('全部');
  const [categoryEditBookId, setCategoryEditBookId] = useState<string | null>(null);
  const [customCategoryInput, setCustomCategoryInput] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteImpact, setConfirmDeleteImpact] = useState<{
    puzzleCount: number;
    highlightCount: number;
  } | null>(null);
  const hydratingRef = useRef(false);

  const loadBooks = useCallback(async () => {
    const list = await db.books.orderBy('updatedAt').reverse().toArray();
    const active = list.filter((b) => !b.deletedAt);
    active.sort(
      (a, b) => (b.lastReadAt ?? b.updatedAt) - (a.lastReadAt ?? a.updatedAt),
    );
    setBooks(active);
  }, []);

  // Preload ReaderView chunk while browsing the 3D gallery so opening any book is instant
  useEffect(() => {
    const timer = window.setTimeout(() => preloadTab('reader'), 350);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  // Quietly hydrate any cloud-pulled books whose chapters haven't been fetched yet
  useEffect(() => {
    if (!cloud.loggedIn || hydratingRef.current) return;
    const hasPendingCloudBooks = books.some(
      (b) => (!b.chapters || b.chapters.length === 0) && Boolean(b.contentKey),
    );
    if (!hasPendingCloudBooks) return;

    hydratingRef.current = true;
    let cancelled = false;
    void hydrateCloudBooksAfterPull()
      .then((res) => {
        if (!cancelled && res.hydrated > 0) {
          void loadBooks();
        }
      })
      .finally(() => {
        hydratingRef.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [books, loadBooks]);

  async function handleImportBook(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const lowerName = file.name.toLowerCase();
      let transcodedFrom: string | null = null;

      if (lowerName.endsWith('.txt')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const isUtf16 =
          bytes.length >= 2 &&
          ((bytes[0] === 0xff && bytes[1] === 0xfe) ||
            (bytes[0] === 0xfe && bytes[1] === 0xff));
        if (!isUtf16) {
          try {
            const decoded = decodeText(bytes);
            if (decoded.transcoded) {
              transcodedFrom = decoded.encoding;
            }
          } catch {
            // Fall back to parseBookFile's permissive decoder for non-UTF-8/GB18030 text files
          }
        }
      }

      const { parseBookFile } = await import('../../utils/epub');
      const parsed = await parseBookFile(file);
      const now = Date.now();
      const record: BookRecord = {
        id: createId('book'),
        title: parsed.title,
        author: parsed.author,
        format: parsed.format,
        coverDataUrl: parsed.coverDataUrl,
        chapters: parsed.chapters,
        totalChars: parsed.totalChars,
        lastChapterIndex: 0,
        readChunkIds: [],
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };

      const { text: plainText, manifest } = buildBookTextAndManifest(record);
      if (manifest.length > 0) {
        record.cloudChapterManifest = manifest;
      }

      let tooLargeForCloud = false;
      if (cloud.loggedIn) {
        try {
          const attachRes = await attachBookTextIfWithinLimit(record, plainText);
          tooLargeForCloud = attachRes.tooLarge;
        } catch {
          // Offline or transient upload failure: local import still succeeds, sync retries later
        }
      }

      await db.books.put(record);
      setActiveBookId(record.id);
      setShelfCatalogOpen(false);
      await loadBooks();
      if (tooLargeForCloud) {
        showToast('这本书文件较大，先只同步书名和进度');
      } else if (transcodedFrom) {
        showToast(`已从 ${transcodedFrom} 转为 UTF-8，导入《${record.title}》`);
      } else {
        showToast(`已导入《${record.title}》`);
      }
      setTab('reader');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入失败');
    } finally {
      e.target.value = '';
    }
  }

  async function handleRename(bookId: string) {
    const next = editingTitle.trim();
    if (!next) return;
    await db.books.update(bookId, { title: next, updatedAt: Date.now() });
    setEditingId(null);
    setEditingTitle('');
    await loadBooks();
    showToast('已重命名书籍');
  }

  async function handleDelete(book: BookRecord) {
    if (confirmDeleteId !== book.id) {
      setConfirmDeleteId(book.id);
      const impact = await getBookDeleteImpact(book.id);
      setConfirmDeleteImpact(impact);
      return;
    }
    await deleteBookAndCleanup(book.id);
    if (activeBookId === book.id) {
      setActiveBookId(null);
    }
    setConfirmDeleteId(null);
    setConfirmDeleteImpact(null);
    await loadBooks();
    showToast(`《${book.title}》已移到回收站，随时可以在设置里恢复`);
  }

  async function handleSetCategory(bookId: string, category: string) {
    const clean = category.trim();
    await db.books.update(bookId, {
      category: clean || undefined,
      updatedAt: Date.now(),
    });
    setCategoryEditBookId(null);
    setCustomCategoryInput('');
    await loadBooks();
    showToast(clean ? `已归类到「${clean}」` : '已清除书籍分类');
  }

  const categoryStats = useMemo(() => {
    const counts = new Map<string, number>();
    let uncategorized = 0;
    for (const b of books) {
      const c = b.category?.trim();
      if (c) {
        counts.set(c, (counts.get(c) ?? 0) + 1);
      } else {
        uncategorized++;
      }
    }
    const usedCats = Array.from(counts.keys());
    const pills: Array<{ name: string; count: number }> = [
      { name: '全部', count: books.length },
      ...usedCats.map((name) => ({ name, count: counts.get(name) ?? 0 })),
    ];
    if (uncategorized > 0) {
      pills.push({ name: '未分类', count: uncategorized });
    }
    const allEditableCategories = Array.from(
      new Set([...PRESET_CATEGORIES, ...usedCats]),
    );
    return { pills, allEditableCategories };
  }, [books]);

  useEffect(() => {
    if (
      selectedCategory !== '全部' &&
      !categoryStats.pills.some((p) => p.name === selectedCategory)
    ) {
      setSelectedCategory('全部');
    }
  }, [categoryStats.pills, selectedCategory]);

  const booksByCategory = useMemo(() => {
    if (selectedCategory === '全部') return books;
    if (selectedCategory === '未分类') {
      return books.filter((b) => !b.category?.trim());
    }
    return books.filter((b) => b.category?.trim() === selectedCategory);
  }, [books, selectedCategory]);

  const filteredBooks = booksByCategory.filter((b) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      b.title.toLowerCase().includes(q) ||
      (b.author || '').toLowerCase().includes(q) ||
      (b.category || '').toLowerCase().includes(q)
    );
  });

  return (
    <section className="relative w-full h-dvh overflow-hidden">
      {/* Main Full-Viewport Frameless 3D Book Gallery */}
      {books.length === 0 ? (
        <div className="w-full h-dvh flex flex-col items-center justify-center p-8 text-center space-y-4">
          <p className="font-editorial text-xl font-semibold tracking-tight">书架还是空的</p>
          <p className="text-xs max-w-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            导入一本 EPUB、TXT 或 PDF 电子书就能马上开始阅读，也可以先一键放几本内置经典书试读。
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <label className="btn-brand px-5 py-2.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer active:scale-95 transition">
              <Plus className="w-4 h-4" />
              <span>导入第一本书</span>
              <input
                type="file"
                accept=".epub,.txt,.pdf"
                onChange={handleImportBook}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={async () => {
                const added = await seedPublicDomainBooks(true);
                await loadBooks();
                showToast(added > 0 ? `已放好 ${added} 本经典书，挑一本开读吧` : '经典书单已在书架中');
              }}
              className="btn-ghost px-4 py-2.5 rounded-full text-xs font-medium active:scale-95 transition"
            >
              先试读内置经典书
            </button>
          </div>
        </div>
      ) : lowPowerMode ? (
        /* P2: Fast 2D grid shelf when Low Power Mode is enabled (skips Three.js 3D) */
        <div className="w-full h-dvh overflow-y-auto px-4 sm:px-8 pt-6 pb-28">
          <div className="max-w-4xl mx-auto space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="font-editorial text-xl font-semibold">我的书架</h2>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  省电模式 · 共 {books.length} 本书
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShelfCatalogOpen(true)}
                className="btn-brand px-3.5 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>管理 / 导入</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {(booksByCategory.length > 0 ? booksByCategory : books).map((b) => {
                const pct =
                  b.chapters.length > 0
                    ? Math.round(((b.lastChapterIndex + 1) / b.chapters.length) * 100)
                    : 0;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      setActiveBookId(b.id);
                      setTab('reader');
                    }}
                    className="panel spotlight-card rounded-2xl p-3.5 text-left flex items-center gap-3"
                  >
                    <MinimalBookThumb book={b} />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-sm font-semibold truncate">{b.title}</div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                        {b.author || '本地藏书'} · 已读 {pct}%
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <Shelf3DErrorBoundary onOpenCatalog={() => setShelfCatalogOpen(true)}>
          {/* Floating 1-Tap Import / Catalog Pill (hidden while catalog drawer is already open) */}
          {!shelfCatalogOpen && (
            <div
              className="pointer-events-none fixed top-4 right-4 z-20 flex items-center gap-2"
              style={{ paddingTop: 'var(--safe-top)' }}
            >
              <button
                type="button"
                onClick={() => setShelfCatalogOpen(true)}
                aria-label="管理书架或导入新书"
                className="pointer-events-auto btn-brand px-3.5 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shadow-lg active:scale-95 transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>导入 / 找书</span>
              </button>
            </div>
          )}
          <Suspense
            fallback={
              <div
                className="w-full h-dvh flex items-center justify-center text-xs"
                style={{ color: 'var(--text-muted)' }}
              >
                正在进入 3D 书廊…
              </div>
            }
          >
            <Bookshelf3DCarousel
              books={booksByCategory.length > 0 ? booksByCategory : books}
              activeBookId={activeBookId}
              darkMode={darkMode}
              onSelectBook={(b) => setActiveBookId(b.id)}
              onOpenBook={(b) => {
                setActiveBookId(b.id);
                setTab('reader');
              }}
            />
          </Suspense>
        </Shelf3DErrorBoundary>
      )}

      {/* Floating Category Filter Strip above Dynamic Island Dock */}
      {books.length > 0 && categoryStats.pills.some((p) => p.name !== '全部' && p.name !== '未分类') && (
        <div
          className="pointer-events-none fixed inset-x-0 z-20 flex justify-center px-4"
          style={{ bottom: 'var(--dock-clearance)' }}
        >
          <div
            className="pointer-events-auto flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border backdrop-blur-xl max-w-full overflow-x-auto no-scrollbar"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 78%, transparent)',
              borderColor: 'var(--border)',
            }}
          >
            {categoryStats.pills.map((pill) => {
              const active = selectedCategory === pill.name;
              return (
                <button
                  key={pill.name}
                  type="button"
                  onClick={() => setSelectedCategory(pill.name)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition shrink-0"
                  style={{
                    backgroundColor: active ? 'var(--text)' : 'transparent',
                    color: active ? 'var(--surface)' : 'var(--text-muted)',
                  }}
                >
                  {pill.name}
                  <span className="ml-1 opacity-65 font-mono text-[10px]">
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Frosted Glass Catalog & Management Drawer (invoked from Dynamic Island) */}
      {shelfCatalogOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/25 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-6"
          onClick={() => {
            setShelfCatalogOpen(false);
            setConfirmDeleteId(null);
            setEditingId(null);
          }}
        >
          <div
            className="panel w-full sm:max-w-2xl max-h-[84dvh] rounded-t-[28px] sm:rounded-[28px] flex flex-col overflow-hidden backdrop-blur-2xl"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface) 92%, transparent)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-3"
              style={{ borderColor: 'var(--border)' }}
            >
              <div>
                <h2 className="font-editorial text-base font-semibold tracking-tight">我的书架</h2>
                <p className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  共 {books.length} 本书
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label className="btn-brand px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1 cursor-pointer">
                  <Plus className="w-3.5 h-3.5" />
                  <span>导入书</span>
                  <input
                    type="file"
                    accept=".epub,.txt,.pdf"
                    onChange={handleImportBook}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setShelfCatalogOpen(false)}
                  aria-label="关闭馆藏目录"
                  className="btn-ghost w-8 h-8 rounded-full inline-flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Search Bar & Category Filter inside Drawer */}
            <div className="px-5 pt-3.5 pb-2 space-y-2.5">
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-muted)' }}
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索书名、作者或分类..."
                  className="input-field pl-9 pr-3 py-2 rounded-[14px] text-xs w-full"
                />
              </div>

              {books.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  {categoryStats.pills.map((pill) => {
                    const active = selectedCategory === pill.name;
                    return (
                      <button
                        key={pill.name}
                        type="button"
                        onClick={() => setSelectedCategory(pill.name)}
                        className="px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition shrink-0"
                        style={{
                          backgroundColor: active ? 'var(--text)' : 'var(--surface-2)',
                          color: active ? 'var(--surface)' : 'var(--text-muted)',
                        }}
                      >
                        {pill.name}
                        <span className="ml-1 opacity-70 font-mono text-[10px]">
                          {pill.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Book List inside Drawer */}
            <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2.5">
              {filteredBooks.length === 0 ? (
                <p
                  className="text-center text-xs py-10"
                  style={{ color: 'var(--text-muted)' }}
                >
                  未找到匹配的书籍
                </p>
              ) : (
                filteredBooks.map((book) => {
                  const pct = Math.min(
                    100,
                    Math.round(
                      (book.readChunkIds.length / Math.max(1, book.chapters.length)) * 100,
                    ),
                  );
                  const isEditing = editingId === book.id;
                  const isEditingCategory = categoryEditBookId === book.id;
                  const isConfirmingDel = confirmDeleteId === book.id;
                  const lastActivityTs = book.lastReadAt ?? book.updatedAt;

                  return (
                    <div
                      key={book.id}
                      onClick={() => {
                        if (isEditing || isEditingCategory) return;
                        setActiveBookId(book.id);
                        setShelfCatalogOpen(false);
                        setTab('reader');
                      }}
                      className="panel-subtle rounded-[18px] p-3 space-y-2.5 cursor-pointer transition hover:opacity-95"
                    >
                      <div className="flex items-center gap-3.5">
                        <MinimalBookThumb book={book} />

                        <div className="min-w-0 flex-1 space-y-1">
                          {isEditing ? (
                            <div
                              className="flex items-center gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                value={editingTitle}
                                onChange={(e) => setEditingTitle(e.target.value)}
                                className="input-field flex-1 min-w-0 px-2.5 py-1 rounded-[10px] text-xs"
                                autoFocus
                              />
                              <button
                                type="button"
                                onClick={() => void handleRename(book.id)}
                                className="btn-primary p-1.5 rounded-[10px]"
                              >
                                <Check className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="btn-ghost p-1.5 rounded-[10px]"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs sm:text-sm font-semibold truncate">
                                {book.title}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCategoryEditBookId(isEditingCategory ? null : book.id);
                                  setCustomCategoryInput(book.category || '');
                                }}
                                className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium transition hover:opacity-80"
                                style={{
                                  backgroundColor: book.category
                                    ? 'var(--tint-matcha-soft)'
                                    : 'var(--surface)',
                                  color: book.category
                                    ? 'var(--tint-matcha-ink)'
                                    : 'var(--text-muted)',
                                }}
                                title="设置书架分类"
                              >
                                <Tag className="w-2.5 h-2.5" />
                                <span>{book.category || '分类'}</span>
                              </button>
                            </div>
                          )}
                          <div
                            className="text-[11px] font-mono tabular-nums truncate"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {book.author || '本地藏书'} · {book.chapters.length} 节 · {pct}%
                          </div>
                          <div
                            className="text-[10px] font-mono tabular-nums truncate flex items-center gap-2"
                            style={{ color: 'var(--text-muted)', opacity: 0.85 }}
                          >
                            <span>最近阅读 {formatRelativeTime(lastActivityTs)}</span>
                            <span>·</span>
                            <span>导入 {formatDateTime(book.createdAt)}</span>
                          </div>
                        </div>

                        {!isEditing && (
                          <div
                            className="flex items-center gap-1 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(book.id);
                                setEditingTitle(book.title);
                                setConfirmDeleteId(null);
                              }}
                              className="p-2 rounded-[10px] hover:bg-[var(--surface)] transition"
                              style={{ color: 'var(--text-muted)' }}
                              title="重命名"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDelete(book)}
                              className="px-2 py-1.5 rounded-[10px] text-[11px] inline-flex items-center gap-1 transition"
                              style={{
                                color: isConfirmingDel ? 'var(--semantic-danger-ink)' : 'var(--tint-coral-ink)',
                                backgroundColor: isConfirmingDel ? 'var(--semantic-danger)' : 'transparent',
                              }}
                              title="移入回收站"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              {isConfirmingDel && <span>确认删除</span>}
                            </button>
                          </div>
                        )}
                      </div>

                      {isConfirmingDel && (
                        <div
                          className="pt-2 border-t flex items-center justify-between gap-2 text-[11px]"
                          style={{ borderColor: 'var(--border)', color: 'var(--tint-coral-ink)' }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span>
                            将移入回收站（关联 {confirmDeleteImpact?.puzzleCount ?? 0} 块拼图、
                            {confirmDeleteImpact?.highlightCount ?? 0} 条划线，去设置随时可恢复）
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              setConfirmDeleteImpact(null);
                            }}
                            className="btn-ghost px-2 py-1 rounded-lg text-[10px] shrink-0"
                          >
                            取消
                          </button>
                        </div>
                      )}

                      {/* Inline Category Picker */}
                      {isEditingCategory && (
                        <div
                          className="pt-2 border-t space-y-2"
                          style={{ borderColor: 'var(--border)' }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex flex-wrap gap-1.5">
                            {categoryStats.allEditableCategories.map((cat) => {
                              const selected = book.category === cat;
                              return (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => void handleSetCategory(book.id, cat)}
                                  className="px-2.5 py-1 rounded-full text-[11px] font-medium transition"
                                  style={{
                                    backgroundColor: selected
                                      ? 'var(--text)'
                                      : 'var(--surface)',
                                    color: selected
                                      ? 'var(--surface)'
                                      : 'var(--text-muted)',
                                  }}
                                >
                                  {cat}
                                </button>
                              );
                            })}
                            {book.category && (
                              <button
                                type="button"
                                onClick={() => void handleSetCategory(book.id, '')}
                                className="px-2.5 py-1 rounded-full text-[11px] transition"
                                style={{
                                  backgroundColor: 'var(--surface)',
                                  color: 'var(--tint-coral-ink)',
                                }}
                              >
                                清除分类
                              </button>
                            )}
                          </div>
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (!customCategoryInput.trim()) return;
                              void handleSetCategory(book.id, customCategoryInput);
                            }}
                            className="flex items-center gap-1.5"
                          >
                            <input
                              type="text"
                              value={customCategoryInput}
                              onChange={(e) => setCustomCategoryInput(e.target.value)}
                              placeholder="或输入自定义分类名..."
                              className="input-field flex-1 min-w-0 px-2.5 py-1 rounded-[10px] text-xs"
                            />
                            <button
                              type="submit"
                              className="btn-primary px-3 py-1 rounded-[10px] text-[11px] font-medium shrink-0"
                            >
                              确定
                            </button>
                          </form>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
