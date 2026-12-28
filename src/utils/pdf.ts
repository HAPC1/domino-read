import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { BookChapter } from '../types/domino';
import { createId } from './date';
import type { ParsedBookResult } from './epub';

// Configure local bundled worker (100% offline PWA compatible, zero external CDN)
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  height?: number;
  hasEOL?: boolean;
}

/**
 * Reconstructs natural reading paragraphs from a PDF page's text items
 * by grouping items with similar Y coordinates into lines and splitting
 * paragraphs when vertical spacing exceeds a line-height threshold.
 */
function extractParagraphsFromTextItems(items: PdfTextItemLike[]): string[] {
  const lines: Array<{ y: number; text: string; h: number }> = [];

  for (const raw of items) {
    const str = raw.str ?? '';
    if (!str) continue;
    const y = raw.transform?.[5] ?? 0;
    const h = Math.max(8, Math.abs(raw.height || raw.transform?.[0] || 12));
    const prev = lines[lines.length - 1];

    if (prev && Math.abs(prev.y - y) < Math.max(4, prev.h * 0.45)) {
      const needsSpace =
        prev.text.length > 0 &&
        /[A-Za-z0-9]$/.test(prev.text) &&
        /^[A-Za-z0-9]/.test(str);
      prev.text += (needsSpace ? ' ' : '') + str;
    } else {
      lines.push({ y, text: str, h });
    }
  }

  const paragraphs: string[] = [];
  let current = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const clean = line.text.replace(/\s+/g, ' ').trim();
    if (!clean) continue;

    if (!current) {
      current = clean;
      continue;
    }

    const prevLine = lines[i - 1];
    const verticalGap = prevLine ? Math.abs(prevLine.y - line.y) : 0;
    const isNewPara =
      verticalGap > line.h * 1.55 ||
      /[。！？!?.…]$/.test(current) && verticalGap > line.h * 1.25;

    if (isNewPara) {
      paragraphs.push(current);
      current = clean;
    } else {
      const needsSpace =
        /[A-Za-z0-9,;]$/.test(current) && /^[A-Za-z0-9]/.test(clean);
      current += (needsSpace ? ' ' : '') + clean;
    }
  }
  if (current) paragraphs.push(current);

  return paragraphs.filter((p) => p.length > 0);
}

/**
 * Renders PDF Page 1 onto an offscreen canvas to generate a crisp cover image
 * for the 3D Bookshelf and Catalog drawer.
 */
async function renderFirstPageCover(
  pdf: pdfjsLib.PDFDocumentProxy,
): Promise<string | undefined> {
  let page: pdfjsLib.PDFPageProxy | null = null;
  try {
    page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = 420;
    const scale = Math.min(2, targetWidth / Math.max(1, baseViewport.width));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    }).promise;

    return canvas.toDataURL('image/jpeg', 0.84);
  } catch {
    return undefined;
  } finally {
    try {
      page?.cleanup();
    } catch {
      // ignore cleanup errors
    }
  }
}

export async function parsePdfFile(file: File): Promise<ParsedBookResult> {
  const baseName = file.name.replace(/\.pdf$/i, '');
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });

  try {
    const pdf = await loadingTask.promise;
    let title = baseName;
  let author = '本地 PDF';
  try {
    const meta = await pdf.getMetadata();
    const info = meta.info as Record<string, unknown> | undefined;
    if (typeof info?.Title === 'string' && info.Title.trim()) {
      title = info.Title.trim();
    }
    if (typeof info?.Author === 'string' && info.Author.trim()) {
      author = info.Author.trim();
    }
  } catch {
    // ignore metadata extraction errors
  }

  const coverDataUrl = await renderFirstPageCover(pdf);

  // Try to read PDF outline (bookmarks/TOC) to map real chapter start pages
  const outlineSections: Array<{ title: string; startPage: number }> = [];
  try {
    const outline = await pdf.getOutline();
    if (Array.isArray(outline) && outline.length > 0) {
      for (const item of outline) {
        if (!item.title?.trim()) continue;
        let dest = item.dest;
        if (typeof dest === 'string') {
          dest = await pdf.getDestination(dest);
        }
        if (Array.isArray(dest) && dest[0]) {
          try {
            const pageIdx = await pdf.getPageIndex(dest[0] as never);
            outlineSections.push({
              title: item.title.trim(),
              startPage: pageIdx + 1,
            });
          } catch {
            // skip unresolvable outline destination
          }
        }
      }
    }
  } catch {
    // fallback to page-group chapters below
  }

  // Extract text per page (cleaning up each page immediately to prevent iOS Safari OOM)
  const pageParagraphs: string[][] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    try {
      const tc = await page.getTextContent();
      const paras = extractParagraphsFromTextItems(tc.items as PdfTextItemLike[]);
      pageParagraphs.push(
        paras.length > 0
          ? paras
          : [`（第 ${p} 页未检测到可选中文字层，可能为纯扫描图片页）`],
      );
    } finally {
      try {
        page.cleanup();
      } catch {
        // ignore
      }
    }
  }

  const chapters: BookChapter[] = [];

  if (outlineSections.length >= 2) {
    // Sort and deduplicate outline sections by startPage
    const sorted = outlineSections
      .sort((a, b) => a.startPage - b.startPage)
      .filter(
        (item, idx, arr) => idx === 0 || item.startPage > arr[idx - 1].startPage,
      );

    if (sorted[0].startPage > 1) {
      sorted.unshift({ title: '前言 / 封面页', startPage: 1 });
    }

    for (let i = 0; i < sorted.length; i++) {
      const start = sorted[i].startPage;
      const end =
        i + 1 < sorted.length ? sorted[i + 1].startPage - 1 : pdf.numPages;
      const paras: string[] = [];
      for (let p = start; p <= end; p++) {
        paras.push(...(pageParagraphs[p - 1] ?? []));
      }
      const charCount = paras.reduce((acc, s) => acc + s.length, 0);
      chapters.push({
        id: createId('ch'),
        title: sorted[i].title,
        paragraphs: paras.length > 0 ? paras : ['（本节暂无文本内容）'],
        charCount,
      });
    }
  } else {
    // Cleanly group every 5 pages into a chapter
    const pagesPerChapter = pdf.numPages <= 10 ? 2 : 5;
    for (let start = 1; start <= pdf.numPages; start += pagesPerChapter) {
      const end = Math.min(pdf.numPages, start + pagesPerChapter - 1);
      const paras: string[] = [];
      for (let p = start; p <= end; p++) {
        paras.push(...(pageParagraphs[p - 1] ?? []));
      }
      const charCount = paras.reduce((acc, s) => acc + s.length, 0);
      chapters.push({
        id: createId('ch'),
        title: start === end ? `第 ${start} 页` : `第 ${start}–${end} 页`,
        paragraphs: paras,
        charCount,
      });
    }
  }

  const totalChars = chapters.reduce((acc, c) => acc + c.charCount, 0);

  return {
    title,
    author,
    format: 'pdf',
    coverDataUrl,
    chapters:
      chapters.length > 0
        ? chapters
        : [
            {
              id: createId('ch'),
              title: '正文',
              paragraphs: ['（该 PDF 未提取到可选中文字）'],
              charCount: 0,
            },
          ],
    totalChars,
  };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
