import type {
  DailyThoughtSnapshot,
  DominoTile,
  Puzzle,
  ReadingPlan,
} from '../types/domino';
import { formatDurationMinutes } from './date';
import { traceSquircleCanvas } from './squircle';

function triggerCanvasPngDownload(canvas: HTMLCanvasElement, filename: string): void {
  const triggerAnchor = (href: string, revokeAfter: boolean) => {
    const link = document.createElement('a');
    link.download = filename;
    link.href = href;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (revokeAfter) {
      window.setTimeout(() => URL.revokeObjectURL(href), 2000);
    }
  };

  if (typeof canvas.toBlob === 'function') {
    canvas.toBlob((blob) => {
      if (blob) {
        const url = URL.createObjectURL(blob);
        triggerAnchor(url, true);
      } else {
        triggerAnchor(canvas.toDataURL('image/png'), false);
      }
    }, 'image/png');
    return;
  }

  triggerAnchor(canvas.toDataURL('image/png'), false);
}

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

/**
 * Exports a 3:4 Daylight Minimal Ins-gallery epilogue poster PNG
 * with true continuous-curvature squircle card geometry.
 */
export function exportBookEpiloguePoster(input: {
  title: string;
  author?: string;
  totalChars: number;
  puzzleCount: number;
  tags: string[];
  summary: string;
}): { dataUrl: string; filename: string } | null {
  const w = 1080;
  const h = 1440;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Airy gallery off-white canvas
  ctx.fillStyle = '#F7F7F5';
  ctx.fillRect(0, 0, w, h);

  // Soft floating pure-white squircle card
  ctx.save();
  ctx.shadowColor = 'rgba(24, 24, 27, 0.06)';
  ctx.shadowBlur = 42;
  ctx.shadowOffsetY = 14;
  ctx.fillStyle = '#FFFFFF';
  traceSquircleCanvas(ctx, 72, 72, w - 144, h - 144, 56);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(24, 24, 27, 0.06)';
  ctx.lineWidth = 2;
  traceSquircleCanvas(ctx, 72, 72, w - 144, h - 144, 56);
  ctx.stroke();

  // Top playful Morandi domino dots + header label
  const dots = ['#8FB89D', '#8AB4D8', '#E6C982', '#DFA197', '#B5A8D5'];
  dots.forEach((color, idx) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(144 + idx * 24, 152, 7, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = '#8A8A8E';
  ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText('DOMINOREAD · EPILOGUE', 278, 160);

  // Book title
  ctx.fillStyle = '#18181B';
  ctx.font = '700 54px "PingFang SC", -apple-system, sans-serif';
  const titleLines = wrapCanvasText(ctx, `《${input.title}》`, w - 280, 2);
  let y = 260;
  for (const tl of titleLines) {
    ctx.fillText(tl, 136, y);
    y += 72;
  }

  ctx.fillStyle = '#8A8A8E';
  ctx.font = '400 26px "PingFang SC", -apple-system, sans-serif';
  ctx.fillText(input.author || '本地精读藏书', 136, y + 6);

  // Soft geometric constellation representing puzzle units
  const motifCenterY = y + 170;
  ctx.save();
  ctx.strokeStyle = 'rgba(24, 24, 27, 0.07)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(w / 2, motifCenterY, 108, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(w / 2, motifCenterY, 66, 0, Math.PI * 2);
  ctx.stroke();

  const nodeCount = Math.max(3, Math.min(10, input.puzzleCount || 5));
  for (let i = 0; i < nodeCount; i++) {
    const angle = (i / nodeCount) * Math.PI * 2 - Math.PI / 2;
    const nx = w / 2 + Math.cos(angle) * 88;
    const ny = motifCenterY + Math.sin(angle) * 88;
    ctx.fillStyle = dots[i % dots.length];
    ctx.beginPath();
    ctx.arc(nx, ny, 9, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Soft pastel pill tags
  let tagX = 136;
  const tagY = motifCenterY + 160;
  ctx.font = '500 22px "PingFang SC", -apple-system, sans-serif';
  for (const tag of input.tags.slice(0, 4)) {
    const label = `#${tag}`;
    const tw = ctx.measureText(label).width + 36;
    if (tagX + tw > w - 136) break;
    ctx.fillStyle = '#F0F0ED';
    traceSquircleCanvas(ctx, tagX, tagY, tw, 44, 22);
    ctx.fill();
    ctx.fillStyle = '#27272A';
    ctx.fillText(label, tagX + 18, tagY + 29);
    tagX += tw + 14;
  }

  // Summary excerpt (v1.8: adaptive typography so long summaries never collide with the footer)
  const summaryStartY = tagY + 92;
  const footerRuleY = h - 190;
  const contentMaxWidth = w - 272;
  const cleanSummary = (
    input.summary.trim() ||
    '一页思考，一颗拼图；合上书本时，真正留下的是你自己的问题与答案。'
  ).replace(/[#*`]/g, '');
  ctx.fillStyle = '#27272A';
  let summaryLines: string[] = [];
  let summaryLineHeight = 48;
  let summaryFontSize = 29;
  for (const fontSize of [29, 26, 23, 20, 18]) {
    const lineHeight = Math.round(fontSize * 1.62);
    ctx.font = `400 ${fontSize}px "PingFang SC", -apple-system, sans-serif`;
    const maxLines = Math.max(1, Math.floor((footerRuleY - 28 - summaryStartY) / lineHeight));
    const allLines = wrapCanvasText(ctx, cleanSummary, contentMaxWidth, 200);
    if (allLines.length <= maxLines) {
      summaryFontSize = fontSize;
      summaryLineHeight = lineHeight;
      summaryLines = allLines;
      break;
    }
    if (fontSize === 18) {
      const clipped = allLines.slice(0, maxLines);
      if (clipped.length > 0) {
        const last = clipped[clipped.length - 1];
        clipped[clipped.length - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
      }
      summaryFontSize = fontSize;
      summaryLineHeight = lineHeight;
      summaryLines = clipped;
    }
  }
  ctx.font = `400 ${summaryFontSize}px "PingFang SC", -apple-system, sans-serif`;
  let sy = summaryStartY;
  for (const sl of summaryLines) {
    ctx.fillText(sl, 136, sy);
    sy += summaryLineHeight;
  }

  // Clean footer hairline & mono stats
  ctx.strokeStyle = 'rgba(24, 24, 27, 0.08)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(136, h - 190);
  ctx.lineTo(w - 136, h - 190);
  ctx.stroke();

  ctx.fillStyle = '#8A8A8E';
  ctx.font = '500 23px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(
    `${input.totalChars} 字 · ${input.puzzleCount} 块拼图 · ${new Date().toISOString().slice(0, 10)}`,
    136,
    h - 132,
  );

  // v1.8：同步导出 dataURL（避免移动端异步 toBlob 丢用户手势）；v1.9 改为返回预览数据，由页面展示预览后再保存
  const filename = `${input.title}-epilogue-poster.png`;
  try {
    return { dataUrl: canvas.toDataURL('image/png'), filename };
  } catch {
    triggerCanvasPngDownload(canvas, filename);
    return null;
  }
}

/** v1.9：海报预览卡里「保存图片」使用，需在用户点击手势中同步调用 */
export function downloadPosterDataUrl(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.download = filename;
  link.href = dataUrl;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Exports a 3:4 (1080×1440) Ins / Xiaohongshu Daylight Minimal Quoteshot PNG
 * with continuous-curvature squircle card and soft Morandi color-block accents.
 */
export function exportQuoteSharePoster(input: {
  quote: string;
  bookTitle?: string;
  dateKey: string;
  note?: string;
}): void {
  const w = 1080;
  const h = 1440;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Airy Ins off-white background
  ctx.fillStyle = '#F7F7F5';
  ctx.fillRect(0, 0, w, h);

  // Subtle pastel decorative squircle accent behind card
  ctx.fillStyle = 'rgba(143, 184, 157, 0.22)';
  traceSquircleCanvas(ctx, 108, 92, 180, 180, 48);
  ctx.fill();

  ctx.fillStyle = 'rgba(138, 180, 216, 0.18)';
  traceSquircleCanvas(ctx, w - 270, h - 260, 170, 170, 46);
  ctx.fill();

  // Main pure-white floating squircle card
  ctx.save();
  ctx.shadowColor = 'rgba(24, 24, 27, 0.06)';
  ctx.shadowBlur = 44;
  ctx.shadowOffsetY = 16;
  ctx.fillStyle = '#FFFFFF';
  traceSquircleCanvas(ctx, 84, 112, w - 168, h - 224, 56);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(24, 24, 27, 0.055)';
  ctx.lineWidth = 2;
  traceSquircleCanvas(ctx, 84, 112, w - 168, h - 224, 56);
  ctx.stroke();

  // Top-left low-saturation Morandi accent pill
  ctx.fillStyle = '#8FB89D';
  traceSquircleCanvas(ctx, 148, 184, 52, 12, 6);
  ctx.fill();

  // Clean quote text with airy line height
  ctx.fillStyle = '#18181B';
  ctx.font = '500 42px "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif';
  const qLines = wrapCanvasText(ctx, input.quote.trim(), w - 296, 10);
  let y = 296;
  for (const line of qLines) {
    ctx.fillText(line, 148, y);
    y += 68;
  }

  // Optional personal reflection in a soft recessed squircle block
  if (input.note?.trim()) {
    y += 28;
    const nLines = wrapCanvasText(ctx, input.note.trim(), w - 344, 3);
    const boxH = Math.max(88, nLines.length * 44 + 40);
    ctx.fillStyle = '#F7F7F5';
    traceSquircleCanvas(ctx, 148, y, w - 296, boxH, 24);
    ctx.fill();

    ctx.fillStyle = '#8AB4D8';
    traceSquircleCanvas(ctx, 170, y + 22, 6, boxH - 44, 3);
    ctx.fill();

    ctx.fillStyle = '#52525B';
    ctx.font = '400 27px "PingFang SC", -apple-system, sans-serif';
    let ny = y + 48;
    for (const nl of nLines) {
      ctx.fillText(nl, 196, ny);
      ny += 44;
    }
  }

  // Footer hairline & attribution
  ctx.strokeStyle = 'rgba(24, 24, 27, 0.07)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(148, h - 252);
  ctx.lineTo(w - 148, h - 252);
  ctx.stroke();

  ctx.fillStyle = '#18181B';
  ctx.font = '600 28px "PingFang SC", -apple-system, sans-serif';
  ctx.fillText(
    input.bookTitle ? `《${input.bookTitle}》` : 'DominoRead 思考胶囊',
    148,
    h - 192,
  );

  ctx.fillStyle = '#8A8A8E';
  ctx.font = '500 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`${input.dateKey} · DominoRead`, 148, h - 150);

  // Subtle 3-dot domino signature at bottom-right
  const sigColors = ['#8FB89D', '#8AB4D8', '#DFA197'];
  sigColors.forEach((c, idx) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(w - 204 + idx * 24, h - 170, 7, 0, Math.PI * 2);
    ctx.fill();
  });

  triggerCanvasPngDownload(canvas, `domino-read-quote-${input.dateKey}.png`);
}

/**
 * Exports a tall Ins-gallery Plan Graduation Poster PNG summarizing total days,
 * reading words, total puzzles, reading time, a mini domino matrix, and top quotes.
 */
export function exportPlanGraduationPoster(input: {
  plan: ReadingPlan;
  tiles: DominoTile[];
  puzzlesById: Map<string, Puzzle>;
  snapshotsByDate?: Map<string, DailyThoughtSnapshot>;
}): void {
  const { plan, tiles, puzzlesById, snapshotsByDate } = input;
  const w = 1080;
  const h = 1620;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const completedDays = tiles.filter(
    (t) => t.status === 'lit' || t.status === 'sealed' || t.status === 'rest',
  ).length;
  const totalWords = tiles.reduce((acc, t) => {
    const snapWords = snapshotsByDate?.get(t.dateKey)?.readingWords ?? 0;
    return acc + Math.max(t.readingWords ?? 0, snapWords);
  }, 0);
  const totalSeconds = tiles.reduce((acc, t) => {
    const snapSecs = snapshotsByDate?.get(t.dateKey)?.readingSeconds ?? 0;
    return acc + Math.max(t.readingSeconds ?? 0, snapSecs);
  }, 0);

  const uniquePuzzleIds = Array.from(
    new Set(tiles.flatMap((t) => t.puzzleIds ?? [])),
  );
  const linkedPuzzles = uniquePuzzleIds
    .map((id) => puzzlesById.get(id))
    .filter((p): p is Puzzle => Boolean(p));

  // Build up to 3 representative quotes from puzzles or daily snapshots
  const quotes: Array<{ text: string; source: string }> = [];
  for (const p of linkedPuzzles) {
    if (quotes.length >= 3) break;
    const text = p.insights[0] || p.aiSummary || p.userAnchorQuote;
    if (text?.trim()) {
      quotes.push({
        text: text.trim(),
        source: `《${p.bookTitle}》 · ${p.topicTitle}`,
      });
    }
  }
  if (quotes.length < 3 && snapshotsByDate) {
    for (const tile of tiles) {
      if (quotes.length >= 3) break;
      const snap = snapshotsByDate.get(tile.dateKey);
      const fallback =
        snap?.highlights[0]?.text || snap?.userReflection || snap?.aiSummary;
      if (fallback?.trim()) {
        quotes.push({
          text: fallback.trim(),
          source: `Day ${tile.tileIndex + 1} · ${tile.dateKey}`,
        });
      }
    }
  }
  if (quotes.length === 0) {
    quotes.push({
      text: '每一天的微小阅读推进，最终都将在推倒那一刻汇成清晰可见的思考轨迹。',
      source: plan.title,
    });
  }

  // Airy daylight off-white canvas
  ctx.fillStyle = '#F7F7F5';
  ctx.fillRect(0, 0, w, h);

  // Floating pure-white squircle card
  ctx.save();
  ctx.shadowColor = 'rgba(24, 24, 27, 0.06)';
  ctx.shadowBlur = 44;
  ctx.shadowOffsetY = 14;
  ctx.fillStyle = '#FFFFFF';
  traceSquircleCanvas(ctx, 64, 64, w - 128, h - 128, 56);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(24, 24, 27, 0.06)';
  ctx.lineWidth = 2;
  traceSquircleCanvas(ctx, 64, 64, w - 128, h - 128, 56);
  ctx.stroke();

  const morandi = ['#8FB89D', '#8AB4D8', '#E6C982', '#B5A8D5', '#DFA197'];

  // Top domino dots + badge
  morandi.forEach((color, idx) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(136 + idx * 24, 146, 7, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = '#8A8A8E';
  ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText('DOMINOREAD · PLAN GRADUATION', 268, 154);

  // Plan Title
  ctx.fillStyle = '#18181B';
  ctx.font = '700 50px "PingFang SC", -apple-system, sans-serif';
  const titleLines = wrapCanvasText(ctx, plan.title, w - 272, 2);
  let y = 248;
  for (const tl of titleLines) {
    ctx.fillText(tl, 132, y);
    y += 66;
  }

  // Date span subtitle
  const startKey = tiles[0]?.dateKey || '';
  const endKey = tiles[tiles.length - 1]?.dateKey || '';
  ctx.fillStyle = '#8A8A8E';
  ctx.font = '500 24px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(
    startKey && endKey ? `${startKey} — ${endKey}` : `${tiles.length} 天多米诺计划`,
    132,
    y + 4,
  );
  y += 56;

  // 4-Metric Stat Cards
  const stats = [
    { label: '完成天数', value: `${completedDays}/${tiles.length}` },
    {
      label: '累计阅读',
      value: totalWords >= 10000 ? `${(totalWords / 10000).toFixed(1)}万字` : `${totalWords}字`,
    },
    { label: '思考拼图', value: `${linkedPuzzles.length} 块` },
    { label: '阅读投入', value: formatDurationMinutes(totalSeconds) },
  ];
  const statGap = 16;
  const statW = (w - 264 - statGap * 3) / 4;
  const statH = 116;
  stats.forEach((s, idx) => {
    const sx = 132 + idx * (statW + statGap);
    ctx.fillStyle = '#F7F7F5';
    traceSquircleCanvas(ctx, sx, y, statW, statH, 22);
    ctx.fill();

    ctx.fillStyle = '#8A8A8E';
    ctx.font = '500 20px "PingFang SC", -apple-system, sans-serif';
    ctx.fillText(s.label, sx + 20, y + 40);

    ctx.fillStyle = '#18181B';
    ctx.font = '700 28px "PingFang SC", -apple-system, sans-serif';
    const valStr = s.value.length > 8 ? s.value.slice(0, 8) : s.value;
    ctx.fillText(valStr, sx + 20, y + 86);
  });
  y += statH + 44;

  // Mini Domino Matrix Visual
  const matrixCols = Math.min(10, Math.max(5, plan.gridCols || 7));
  const matrixRows = Math.ceil(tiles.length / matrixCols);
  const maxMatrixH = 260;
  const cellGap = 10;
  const maxCellW = (w - 264 - cellGap * (matrixCols - 1)) / matrixCols;
  const maxCellH = (maxMatrixH - cellGap * (matrixRows - 1)) / Math.max(1, matrixRows);
  const cellSize = Math.max(16, Math.min(48, Math.floor(Math.min(maxCellW, maxCellH))));
  const matrixTotalW = matrixCols * cellSize + (matrixCols - 1) * cellGap;
  const matrixStartX = (w - matrixTotalW) / 2;

  ctx.fillStyle = '#8A8A8E';
  ctx.font = '600 20px "PingFang SC", -apple-system, sans-serif';
  ctx.fillText('多米诺足迹矩阵', 132, y);
  y += 24;

  tiles.forEach((tile, idx) => {
    const r = Math.floor(idx / matrixCols);
    const c = idx % matrixCols;
    const cx = matrixStartX + c * (cellSize + cellGap);
    const cy = y + r * (cellSize + cellGap);
    if (cy + cellSize > y + maxMatrixH + 20) return;

    const isLit = tile.status === 'lit' || tile.status === 'sealed';
    const isRest = tile.status === 'rest';
    ctx.fillStyle = isLit
      ? morandi[idx % morandi.length]
      : isRest
        ? '#D6E6F3'
        : '#EBEBE7';
    traceSquircleCanvas(ctx, cx, cy, cellSize, cellSize, Math.min(12, cellSize * 0.3));
    ctx.fill();
  });

  const usedRows = Math.min(matrixRows, Math.floor((maxMatrixH + 20) / (cellSize + cellGap)));
  y += Math.max(cellSize, usedRows * (cellSize + cellGap)) + 44;

  // Representative Quotes Section
  ctx.fillStyle = '#8A8A8E';
  ctx.font = '600 20px "PingFang SC", -apple-system, sans-serif';
  ctx.fillText('代表思考与金句摘录', 132, y);
  y += 26;

  for (let i = 0; i < quotes.length; i++) {
    const q = quotes[i];
    ctx.font = '400 26px "PingFang SC", -apple-system, sans-serif';
    const qLines = wrapCanvasText(ctx, q.text.replace(/[#*`]/g, ''), w - 340, 3);
    const boxH = qLines.length * 40 + 78;
    if (y + boxH > h - 220) break;

    ctx.fillStyle = '#F7F7F5';
    traceSquircleCanvas(ctx, 132, y, w - 264, boxH, 24);
    ctx.fill();

    // Left accent strip
    ctx.fillStyle = morandi[i % morandi.length];
    traceSquircleCanvas(ctx, 154, y + 22, 6, boxH - 44, 3);
    ctx.fill();

    ctx.fillStyle = '#18181B';
    ctx.font = '400 26px "PingFang SC", -apple-system, sans-serif';
    let qy = y + 48;
    for (const line of qLines) {
      ctx.fillText(line, 180, qy);
      qy += 40;
    }

    ctx.fillStyle = '#8A8A8E';
    ctx.font = '500 20px "PingFang SC", -apple-system, sans-serif';
    ctx.fillText(`—— ${q.source.slice(0, 36)}`, 180, qy + 8);

    y += boxH + 20;
  }

  // Footer hairline & signature
  ctx.strokeStyle = 'rgba(24, 24, 27, 0.08)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(132, h - 186);
  ctx.lineTo(w - 132, h - 186);
  ctx.stroke();

  ctx.fillStyle = '#18181B';
  ctx.font = '600 26px "PingFang SC", -apple-system, sans-serif';
  ctx.fillText('DominoRead · 多米诺结业纪念', 132, h - 132);

  ctx.fillStyle = '#8A8A8E';
  ctx.font = '500 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(new Date().toISOString().slice(0, 10), w - 270, h - 132);

  triggerCanvasPngDownload(canvas, `${plan.title}-graduation-poster.png`);
}
