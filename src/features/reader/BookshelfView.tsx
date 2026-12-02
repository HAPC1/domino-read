import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { db } from '../../db/schema';
import { useAppStore } from '../../store/useAppStore';
import type { BookRecord } from '../../types/domino';
import { createId } from '../../utils/date';
import { parseBookFile } from '../../utils/epub';

export function BookshelfView() {
  const { setActiveBookId, setTab, showToast } = useAppStore();
  const [books, setBooks] = useState<BookRecord[]>([]);

  const loadBooks = useCallback(async () => {
    const list = await db.books.filter((b) => !b.deletedAt).reverse().toArray();
    setBooks(list);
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

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">书架</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            纯浏览器离线解析 EPUB / TXT，翻节自动统计当日阅读字数
          </p>
        </div>
        <label className="btn-primary px-3.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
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

      {books.length === 0 ? (
        <div className="panel rounded-2xl p-10 text-center space-y-3">
          <p className="text-sm font-medium">书架还是空的</p>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            点击右上角「导入 EPUB / TXT」添加电子书，或在「设置」中恢复内置示例书。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {books.map((book) => {
            const pct = Math.min(
              100,
              Math.round(
                (book.readChunkIds.length / Math.max(1, book.chapters.length)) * 100,
              ),
            );
            return (
              <button
                key={book.id}
                type="button"
                onClick={() => {
                  setActiveBookId(book.id);
                  setTab('reader');
                }}
                className="panel rounded-2xl p-5 text-left space-y-4 transition hover:-translate-y-0.5 active:scale-[0.99] relative overflow-hidden"
              >
              <div
                className="absolute left-0 top-0 bottom-0 w-1"
                style={{ backgroundColor: 'var(--accent-border)' }}
              />
              <div className="flex items-start justify-between gap-2 pl-1">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold truncate">{book.title}</h3>
                  <p
                    className="text-xs mt-1 truncate"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {book.author || '本地电子书'}
                  </p>
                </div>
                <span
                  className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-md border shrink-0"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-border)',
                    color: 'var(--accent)',
                  }}
                >
                  {book.format}
                </span>
              </div>

              <div className="space-y-2 pl-1">
                <div
                  className="flex justify-between text-[11px]"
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
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
