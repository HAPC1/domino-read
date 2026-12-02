import { useCallback, useEffect, useState } from 'react';
import { Check, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { db } from '../../db/schema';
import { useAppStore } from '../../store/useAppStore';
import type { BookRecord } from '../../types/domino';
import { createId } from '../../utils/date';
import { parseBookFile } from '../../utils/epub';

export function BookshelfView() {
  const { activeBookId, setActiveBookId, setTab, showToast } = useAppStore();
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadBooks = useCallback(async () => {
    const list = await db.books.orderBy('updatedAt').reverse().toArray();
    setBooks(list.filter((b) => !b.deletedAt));
  }, []);

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  async function handleImportBook(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseBookFile(file);
      const now = Date.now();
      const record: BookRecord = {
        id: createId('book'),
        title: parsed.title,
        author: parsed.author,
        format: parsed.format,
        fileBlob: file,
        coverDataUrl: parsed.coverDataUrl,
        chapters: parsed.chapters,
        totalChars: parsed.totalChars,
        lastChapterIndex: 0,
        readChunkIds: [],
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      await db.books.put(record);
      setActiveBookId(record.id);
      await loadBooks();
      showToast(`已导入《${record.title}》`);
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
      return;
    }
    await db.transaction('rw', db.books, db.bookChunks, async () => {
      await db.books.delete(book.id);
      await db.bookChunks.where('bookId').equals(book.id).delete();
    });
    if (activeBookId === book.id) {
      setActiveBookId(null);
    }
    setConfirmDeleteId(null);
    await loadBooks();
    showToast(`已从书架移除《${book.title}》`);
  }

  const filteredBooks = books.filter((b) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      b.title.toLowerCase().includes(q) ||
      (b.author || '').toLowerCase().includes(q)
    );
  });

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">书架</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            纯浏览器离线解析 EPUB / TXT，按最近阅读自动排序
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-52">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索书名或作者..."
              className="input-field pl-8 pr-3 py-2 rounded-xl text-xs w-full"
              style={{ backgroundColor: 'var(--surface)' }}
            />
          </div>
          <label className="btn-primary px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0">
            <Plus className="w-3.5 h-3.5" />
            <span>导入 EPUB / TXT</span>
            <input
              type="file"
              accept=".epub,.txt"
              onChange={handleImportBook}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {filteredBooks.length === 0 ? (
        <div className="panel rounded-2xl p-10 text-center space-y-3">
          <p className="text-sm font-medium">
            {books.length === 0 ? '书架还是空的' : '未找到匹配的书籍'}
          </p>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {books.length === 0
              ? '点击右上角「导入 EPUB / TXT」添加电子书，或在「设置」中恢复内置示例书。'
              : '尝试更换关键词，或清空搜索框查看全部藏书。'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredBooks.map((book) => {
            const pct = Math.min(
              100,
              Math.round(
                (book.readChunkIds.length / Math.max(1, book.chapters.length)) * 100,
              ),
            );
            const isEditing = editingId === book.id;
            const isConfirmingDel = confirmDeleteId === book.id;

            return (
              <div
                key={book.id}
                onClick={() => {
                  if (isEditing) return;
                  setActiveBookId(book.id);
                  setTab('reader');
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    setActiveBookId(book.id);
                    setTab('reader');
                  }
                }}
                className="panel rounded-2xl p-4 text-left space-y-3.5 transition hover:-translate-y-0.5 active:scale-[0.99] relative overflow-hidden cursor-pointer"
              >
                <div className="flex items-start gap-3">
                  {/* Cover Thumbnail or Spine Fallback */}
                  {book.coverDataUrl ? (
                    <img
                      src={book.coverDataUrl}
                      alt={book.title}
                      className="w-14 h-20 object-cover rounded-lg border shrink-0"
                      style={{ borderColor: 'var(--border)' }}
                    />
                  ) : (
                    <div
                      className="w-14 h-20 rounded-lg border shrink-0 flex flex-col justify-between p-1.5"
                      style={{
                        backgroundColor: 'var(--surface-2)',
                        borderColor: 'var(--accent-border)',
                      }}
                    >
                      <span
                        className="text-[9px] font-mono uppercase"
                        style={{ color: 'var(--accent)' }}
                      >
                        {book.format}
                      </span>
                      <span
                        className="text-[10px] font-serif-reading line-clamp-3 leading-tight"
                        style={{ color: 'var(--text-reading)' }}
                      >
                        {book.title}
                      </span>
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    {isEditing ? (
                      <div
                        className="flex items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          className="input-field flex-1 min-w-0 px-2 py-1 rounded-lg text-xs"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={() => void handleRename(book.id)}
                          className="btn-primary p-1.5 rounded-lg"
                          aria-label="保存书名"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="btn-ghost p-1.5 rounded-lg"
                          aria-label="取消重命名"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <h3 className="text-sm font-semibold line-clamp-2 leading-snug">
                        {book.title}
                      </h3>
                    )}
                    <p
                      className="text-xs truncate"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {book.author || '本地电子书'}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <div
                    className="flex justify-between text-[11px] tabular-nums"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <span>
                      {book.chapters.length} 节 · 约 {book.totalChars} 字
                    </span>
                    <span className="font-mono">{pct}%</span>
                  </div>
                  <div
                    className="h-1 rounded-full overflow-hidden"
                    style={{ backgroundColor: 'var(--surface-3)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{ width: `${pct}%`, backgroundColor: 'var(--accent)' }}
                    />
                  </div>
                </div>

                {/* Book Management Actions */}
                <div
                  className="pt-2 border-t flex items-center justify-end gap-1.5"
                  style={{ borderColor: 'var(--border)' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(book.id);
                      setEditingTitle(book.title);
                      setConfirmDeleteId(null);
                    }}
                    className="btn-ghost px-2 py-1 rounded-lg text-[11px] inline-flex items-center gap-1"
                    title="重命名书籍"
                  >
                    <Pencil className="w-3 h-3" />
                    <span>重命名</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(book)}
                    className="btn-ghost px-2 py-1 rounded-lg text-[11px] inline-flex items-center gap-1"
                    style={{
                      color: isConfirmingDel ? '#ffffff' : '#d47a7a',
                      backgroundColor: isConfirmingDel ? '#b54949' : undefined,
                      borderColor: isConfirmingDel ? '#b54949' : undefined,
                    }}
                    title="删除书籍"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{isConfirmingDel ? '确认删除' : '删除'}</span>
                  </button>
                  {isConfirmingDel && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="btn-ghost px-2 py-1 rounded-lg text-[11px]"
                    >
                      取消
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
