import type { DominoTile, Puzzle, ReadingPlan } from '../types/domino';

export function buildPlanBookletMarkdown(
  plan: ReadingPlan,
  tiles: DominoTile[],
  puzzlesById: Map<string, Puzzle>,
): string {
  const totalWords = tiles.reduce((acc, t) => acc + (t.readingWords ?? 0), 0);
  const completedDays = tiles.filter(
    (t) => t.status === 'lit' || t.status === 'sealed' || t.status === 'rest',
  ).length;

  const lines: string[] = [
    `# 《${plan.title}》阅读知识册与时间记录`,
    '',
    `- **计划周期**：${tiles.length} 天（已完成 ${completedDays} 天）`,
    `- **累计阅读**：${totalWords} 字`,
    `- **每日门槛**：${plan.dailyWordThreshold} 字`,
    '',
    '## 每日骨牌时间轴',
    '',
  ];

  for (const tile of tiles) {
    const statusLabel =
      tile.status === 'sealed'
        ? '已封存'
        : tile.status === 'lit'
          ? '已点亮'
          : tile.status === 'rest'
            ? '休息日'
            : tile.status === 'missed'
              ? '待补签'
              : '进行中';

    lines.push(
      `### Day ${tile.tileIndex + 1} · ${tile.dateKey}（${statusLabel} · ${tile.readingWords ?? 0} 字）`,
    );

    const linkedPuzzles = (tile.puzzleIds ?? [])
      .map((id) => puzzlesById.get(id))
      .filter((p): p is Puzzle => Boolean(p));

    if (linkedPuzzles.length > 0) {
      lines.push('');
      for (const p of linkedPuzzles) {
        lines.push(`- **拼图：《${p.bookTitle}》· ${p.topicTitle}**`);
        lines.push(`  - 摘要：${p.aiSummary}`);
        if (p.insights.length > 0) {
          lines.push(`  - 洞察：${p.insights.join('；')}`);
        }
      }
    }
    lines.push('');
  }

  return lines.join('\n').trim() + '\n';
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  for (const rawPara of text.split('\n')) {
    const para = rawPara.trim();
    if (!para) continue;
    let line = '';
    for (const ch of para) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = ch;
        if (lines.length >= maxLines) return lines;
      } else {
        line = test;
      }
    }
    if (line) {
      lines.push(line);
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

export function exportBookEpiloguePoster(input: {
  title: string;
  author?: string;
  totalChars: number;
  puzzleCount: number;
  tags: string[];
  summary: string;
}): void {
  const w = 1080;
  const h = 1440;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Background
  ctx.fillStyle = '#0D0D0C';
  ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w / 2, 140, 20, w / 2, 140, 620);
  glow.addColorStop(0, 'rgba(199, 168, 123, 0.14)');
  glow.addColorStop(1, 'rgba(13, 13, 12, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Outer card frame
  ctx.fillStyle = '#151413';
  ctx.strokeStyle = 'rgba(199, 168, 123, 0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(64, 64, w - 128, h - 128, 32);
  ctx.fill();
  ctx.stroke();

  // Header label
  ctx.fillStyle = '#C7A87B';
  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.fillText('DOMINOREAD · 书籍终章尾页', 120, 145);

  // Book title
  ctx.fillStyle = '#ECEAE4';
  ctx.font = '700 52px "Noto Serif SC", Georgia, serif';
  const titleLines = wrapCanvasText(ctx, `《${input.title}》`, w - 240, 2);
  let y = 230;
  for (const tl of titleLines) {
    ctx.fillText(tl, 120, y);
    y += 68;
  }

  ctx.fillStyle = '#8E8982';
  ctx.font = '400 26px system-ui, -apple-system, sans-serif';
  ctx.fillText(input.author || '本地精读藏书', 120, y + 6);

  // Geometric constellation motif representing Puzzle pieces
  const motifCenterY = y + 170;
  ctx.save();
  ctx.strokeStyle = 'rgba(199, 168, 123, 0.25)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(w / 2, motifCenterY, 110, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(w / 2, motifCenterY, 68, 0, Math.PI * 2);
  ctx.stroke();

  const nodeCount = Math.max(3, Math.min(12, input.puzzleCount || 5));
  for (let i = 0; i < nodeCount; i++) {
    const angle = (i / nodeCount) * Math.PI * 2 - Math.PI / 2;
    const nx = w / 2 + Math.cos(angle) * 90;
    const ny = motifCenterY + Math.sin(angle) * 90;
    ctx.fillStyle = i % 2 === 0 ? '#C7A87B' : '#7FA88C';
    ctx.beginPath();
    ctx.arc(nx, ny, 7, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Tags
  let tagX = 120;
  const tagY = motifCenterY + 170;
  ctx.font = '500 22px system-ui, -apple-system, sans-serif';
  for (const tag of input.tags.slice(0, 4)) {
    const label = `#${tag}`;
    const tw = ctx.measureText(label).width + 32;
    if (tagX + tw > w - 120) break;
    ctx.fillStyle = 'rgba(199, 168, 123, 0.12)';
    ctx.strokeStyle = 'rgba(199, 168, 123, 0.3)';
    ctx.beginPath();
    ctx.roundRect(tagX, tagY, tw, 42, 21);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#C7A87B';
    ctx.fillText(label, tagX + 16, tagY + 28);
    tagX += tw + 14;
  }

  // Summary excerpt
  const summaryStartY = tagY + 95;
  ctx.fillStyle = '#DEDAD2';
  ctx.font = '400 28px "Noto Serif SC", Georgia, serif';
  const cleanSummary = (
    input.summary.trim() ||
    '一页思考，一颗拼图；合上书本时，真正留下的是你自己的问题与答案。'
  ).replace(/[#*`]/g, '');
  const sLines = wrapCanvasText(ctx, cleanSummary, w - 240, 10);
  let sy = summaryStartY;
  for (const sl of sLines) {
    ctx.fillText(sl, 120, sy);
    sy += 46;
  }

  // Footer hairline & stats
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.beginPath();
  ctx.moveTo(120, h - 180);
  ctx.lineTo(w - 120, h - 180);
  ctx.stroke();

  ctx.fillStyle = '#8E8982';
  ctx.font = '500 24px monospace';
  ctx.fillText(
    `${input.totalChars} 字 · ${input.puzzleCount} 块拼图 · ${new Date().toISOString().slice(0, 10)}`,
    120,
    h - 125,
  );

  const link = document.createElement('a');
  link.download = `${input.title}-epilogue-poster.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}

export function exportQuoteSharePoster(input: {
  quote: string;
  bookTitle?: string;
  dateKey: string;
  note?: string;
}): void {
  const w = 1080;
  const h = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#0D0D0C';
  ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w / 2, 160, 20, w / 2, 160, 560);
  glow.addColorStop(0, 'rgba(199, 168, 123, 0.12)');
  glow.addColorStop(1, 'rgba(13, 13, 12, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#151413';
  ctx.strokeStyle = 'rgba(199, 168, 123, 0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(64, 64, w - 128, h - 128, 32);
  ctx.fill();
  ctx.stroke();

  // Giant decorative quote mark
  ctx.fillStyle = 'rgba(199, 168, 123, 0.35)';
  ctx.font = '700 120px Georgia, serif';
  ctx.fillText('“', 110, 220);

  // Main quote
  ctx.fillStyle = '#ECEAE4';
  ctx.font = '500 40px "Songti SC", "Noto Serif SC", Georgia, serif';
  const qLines = wrapCanvasText(ctx, input.quote.trim(), w - 240, 11);
  let y = 290;
  for (const line of qLines) {
    ctx.fillText(line, 120, y);
    y += 62;
  }

  // Optional personal reflection / note
  if (input.note?.trim()) {
    y += 28;
    ctx.strokeStyle = '#C7A87B';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(120, y - 24);
    ctx.lineTo(120, y + 66);
    ctx.stroke();

    ctx.fillStyle = '#B8B2A8';
    ctx.font = '400 28px "PingFang SC", system-ui, sans-serif';
    const nLines = wrapCanvasText(ctx, input.note.trim(), w - 280, 3);
    for (const nl of nLines) {
      ctx.fillText(nl, 148, y);
      y += 42;
    }
  }

  // Attribution & watermark
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(120, h - 200);
  ctx.lineTo(w - 120, h - 200);
  ctx.stroke();

  ctx.fillStyle = '#C7A87B';
  ctx.font = '600 26px "PingFang SC", system-ui, sans-serif';
  ctx.fillText(
    input.bookTitle ? `《${input.bookTitle}》` : 'DominoRead 每日思考胶囊',
    120,
    h - 140,
  );

  ctx.fillStyle = '#8E8982';
  ctx.font = '400 22px monospace';
  ctx.fillText(`${input.dateKey} · DominoRead`, 120, h - 98);

  const link = document.createElement('a');
  link.download = `domino-read-quote-${input.dateKey}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}
