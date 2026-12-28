import type {
  BookRecord,
  DailyThoughtSnapshot,
  HighlightRecord,
  Puzzle,
} from '../types/domino';
export { downloadMarkdownFile } from './markdown.ts';

export interface MarkdownExportInput {
  books: BookRecord[];
  puzzles: Puzzle[];
  snapshots?: DailyThoughtSnapshot[];
  highlights?: HighlightRecord[];
  filterBookId?: string;
  exportedAt?: number;
}

function formatDayKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function escapeYaml(text: string): string {
  return text.replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
}

export function buildReadingNotesMarkdown(input: MarkdownExportInput): string {
  const exportedAt = input.exportedAt ?? Date.now();
  const activeBooks = input.books.filter((b) => !b.deletedAt);
  const bookMap = new Map(activeBooks.map((b) => [b.id, b]));

  const activePuzzles = input.puzzles.filter((p) => !p.deletedAt);
  const filteredPuzzles = input.filterBookId
    ? activePuzzles.filter((p) => p.bookId === input.filterBookId)
    : activePuzzles;

  const grouped = new Map<string, { title: string; author?: string; puzzles: Puzzle[] }>();
  for (const p of filteredPuzzles) {
    const book = p.bookId ? bookMap.get(p.bookId) : undefined;
    const key = p.bookId || `title:${p.bookTitle || '未归类笔记'}`;
    const bucket = grouped.get(key) ?? {
      title: book?.title || p.bookTitle || '未归类笔记',
      author: book?.author,
      puzzles: [],
    };
    bucket.puzzles.push(p);
    grouped.set(key, bucket);
  }

  const lines: string[] = [
    '---',
    `source: "DominoRead"`,
    `exported_at: "${new Date(exportedAt).toISOString()}"`,
    `books_count: ${grouped.size}`,
    `puzzles_count: ${filteredPuzzles.length}`,
    '---',
    '',
    '# DominoRead 精读思考笔记',
    '',
    `> 导出日期：${formatDayKey(exportedAt)} · 共 ${grouped.size} 本书、${filteredPuzzles.length} 块思考拼图`,
    '',
  ];

  if (grouped.size === 0) {
    lines.push('_当前暂无可导出的思考拼图。_', '');
  } else {
    for (const group of grouped.values()) {
      const authorSuffix = group.author ? ` — ${group.author}` : '';
      lines.push(`## 《${group.title}》${authorSuffix}`, '');

      const sorted = [...group.puzzles].sort((a, b) => a.createdAt - b.createdAt);
      for (const puzzle of sorted) {
        const tagLine = (puzzle.tags ?? [])
          .filter(Boolean)
          .map((t) => `#${t.replace(/\s+/g, '_')}`)
          .join(' ');
        lines.push(`### ${puzzle.topicTitle || '未命名思考拼图'}`);
        const chapterLabel =
          puzzle.citations?.[0]?.chapterTitle ||
          (puzzle.chapterIndex >= 0 ? `第 ${puzzle.chapterIndex + 1} 章` : '');
        const metaParts = [puzzle.dateKey];
        if (chapterLabel) metaParts.push(chapterLabel);
        if (tagLine) metaParts.push(tagLine);
        lines.push(`- **时间与出处**：${metaParts.join(' · ')}`);

        const quoteText = puzzle.userAnchorQuote?.trim() || puzzle.citations?.[0]?.quote?.trim();
        if (quoteText) {
          const quoted = quoteText
            .split(/\r?\n/)
            .map((l: string) => `> ${l}`)
            .join('\n');
          lines.push('', quoted);
        }

        if (puzzle.aiSummary?.trim()) {
          lines.push('', puzzle.aiSummary.trim());
        }

        if (puzzle.insights && puzzle.insights.length > 0) {
          lines.push('', '**核心洞察**');
          for (const ins of puzzle.insights) {
            if (ins.trim()) lines.push(`- ${ins.trim()}`);
          }
        }
        lines.push('', '---', '');
      }
    }
  }

  const snapshots = !input.filterBookId ? (input.snapshots ?? []).filter((s) => !s.deletedAt) : [];
  const highlightsByDate = new Map<string, HighlightRecord[]>();
  for (const h of input.highlights ?? []) {
    if (h.deletedAt) continue;
    const arr = highlightsByDate.get(h.dateKey) ?? [];
    arr.push(h);
    highlightsByDate.set(h.dateKey, arr);
  }
  const hasStandaloneHighlights = Array.isArray(input.highlights);
  if (snapshots.length > 0) {
    const nonEmpty = snapshots
      .filter((s) => {
        const dayHl = hasStandaloneHighlights
          ? (highlightsByDate.get(s.dateKey) ?? [])
          : (s.highlights ?? []);
        return Boolean(s.headline || dayHl.length > 0 || s.readingWords > 0);
      })
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey));

    if (nonEmpty.length > 0) {
      lines.push('## 每日思考卡片档案', '');
      for (const snap of nonEmpty) {
        const dayHl = hasStandaloneHighlights
          ? (highlightsByDate.get(snap.dateKey) ?? [])
          : (snap.highlights ?? []);
        lines.push(`### ${snap.dateKey} · ${escapeYaml(snap.headline || '当日阅读记录')}`);
        lines.push(`- 当日阅读：${snap.readingWords} 字`);
        for (const h of dayHl) {
          lines.push(`> ${h.text.trim()} ——《${h.bookTitle}》`);
        }
        lines.push('');
      }
    }
  }

  return lines.join('\n');
}
