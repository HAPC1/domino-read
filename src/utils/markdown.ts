import type { DailyThoughtSnapshot } from '../types/domino';

export function snapshotToMarkdown(card: DailyThoughtSnapshot): string {
  const lines: string[] = [];
  lines.push(`# ${card.dateKey} · ${card.headline || '每日思考卡片'}`);
  lines.push('');
  lines.push(
    `- **状态**：${card.sealed ? '已封存' : '记录中'}`,
    `- **当日阅读**：${card.readingWords} 字`,
    `- **摘录条数**：${card.highlights.length}`,
    `- **AI 对话**：${Math.floor(card.aiChatSnapshot.length / 2)} 轮`,
  );
  lines.push('');

  if (card.aiSummary.trim()) {
    lines.push('## AI 思考摘要', '', card.aiSummary.trim(), '');
  }

  if (card.userReflection.trim()) {
    lines.push('## 个人复盘笔记', '', card.userReflection.trim(), '');
  }

  if (card.highlights.length > 0) {
    lines.push('## 当日摘录', '');
    for (const h of card.highlights) {
      lines.push(`> ${h.text}`);
      if (h.bookTitle) {
        lines.push(`> ——《${h.bookTitle}》`);
      }
      lines.push('');
    }
  }

  if (card.aiChatSnapshot.length > 0) {
    lines.push('## AI 对话快照', '');
    for (const turn of card.aiChatSnapshot) {
      const speaker = turn.role === 'user' ? '**我**' : '**AI**';
      lines.push(`${speaker}：${turn.content}`, '');
    }
  }

  return lines.join('\n').trim() + '\n';
}

export function allSnapshotsToMarkdown(cards: DailyThoughtSnapshot[]): string {
  if (cards.length === 0) return '# DominoRead 思考卡片导出\n\n（暂无记录）\n';
  return cards.map((c) => snapshotToMarkdown(c)).join('\n---\n\n');
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.md') ? filename : `${filename}.md`;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
