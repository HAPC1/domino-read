import JSZip from 'jszip';
import type { BookChapter, BookFormat } from '../types/domino';
import { createId } from './date';

export interface ParsedBookResult {
  title: string;
  author?: string;
  format: BookFormat;
  chapters: BookChapter[];
  totalChars: number;
}

function splitTextToParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

function chunkParagraphs(
  paragraphs: string[],
  maxCharsPerChapter = 4000,
): BookChapter[] {
  const chapters: BookChapter[] = [];
  let current: string[] = [];
  let charCount = 0;

  for (const para of paragraphs) {
    if (charCount + para.length > maxCharsPerChapter && current.length > 0) {
      chapters.push({
        id: createId('ch'),
        title: `第 ${chapters.length + 1} 节`,
        paragraphs: current,
        charCount,
      });
      current = [];
      charCount = 0;
    }
    current.push(para);
    charCount += para.length;
  }

  if (current.length > 0) {
    chapters.push({
      id: createId('ch'),
      title: `第 ${chapters.length + 1} 节`,
      paragraphs: current,
      charCount,
    });
  }

  return chapters;
}

export async function parseBookFile(file: File): Promise<ParsedBookResult> {
  const lower = file.name.toLowerCase();
  const baseName = file.name.replace(/\.(epub|txt)$/i, '');

  if (lower.endsWith('.txt')) {
    const raw = await file.text();
    const paragraphs = splitTextToParagraphs(raw);
    const chapters = chunkParagraphs(paragraphs);
    const totalChars = chapters.reduce((acc, c) => acc + c.charCount, 0);
    return {
      title: baseName,
      author: '本地 TXT',
      format: 'txt',
      chapters: chapters.length
        ? chapters
        : [{ id: createId('ch'), title: '正文', paragraphs: ['（空文档）'], charCount: 0 }],
      totalChars,
    };
  }

  if (lower.endsWith('.epub')) {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const containerXml = await zip.file('META-INF/container.xml')?.async('string');
    const opfPath = containerXml?.match(/full-path="([^"]+)"/)?.[1] ?? '';
    const opfDir = opfPath.includes('/')
      ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1)
      : '';
    const opfXml = opfPath ? await zip.file(opfPath)?.async('string') : undefined;

    let title = baseName;
    let author = '本地 EPUB';
    const chapterFiles: string[] = [];

    if (opfXml) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(opfXml, 'application/xml');
      const dcTitle = doc.querySelector('title')?.textContent?.trim();
      const dcCreator = doc.querySelector('creator')?.textContent?.trim();
      if (dcTitle) title = dcTitle;
      if (dcCreator) author = dcCreator;

      const manifest = new Map<string, string>();
      doc.querySelectorAll('manifest > item').forEach((item) => {
        const id = item.getAttribute('id');
        const href = item.getAttribute('href');
        if (id && href) manifest.set(id, href);
      });

      doc.querySelectorAll('spine > itemref').forEach((ref) => {
        const idref = ref.getAttribute('idref');
        const href = idref ? manifest.get(idref) : undefined;
        if (href) chapterFiles.push(`${opfDir}${href}`);
      });
    }

    const chapters: BookChapter[] = [];
    const htmlParser = new DOMParser();

    for (const path of chapterFiles) {
      const rawHtml = await zip.file(path)?.async('string');
      if (!rawHtml) continue;
      const doc = htmlParser.parseFromString(rawHtml, 'text/html');
      const heading =
        doc.querySelector('h1, h2, h3, title')?.textContent?.trim() ||
        `章节 ${chapters.length + 1}`;
      const pNodes = Array.from(doc.querySelectorAll('p, li'))
        .map((n) => n.textContent?.trim() ?? '')
        .filter((t) => t.length > 0);
      const uniqueParagraphs =
        pNodes.length > 0
          ? pNodes
          : splitTextToParagraphs(doc.body?.textContent ?? '');
      const charCount = uniqueParagraphs.reduce((sum, p) => sum + p.length, 0);
      if (charCount > 0) {
        chapters.push({
          id: createId('ch'),
          title: heading,
          paragraphs: uniqueParagraphs,
          charCount,
        });
      }
    }

    const totalChars = chapters.reduce((acc, c) => acc + c.charCount, 0);
    return {
      title,
      author,
      format: 'epub',
      chapters: chapters.length
        ? chapters
        : [{ id: createId('ch'), title: '正文', paragraphs: ['未能从该 EPUB 中提取正文。'], charCount: 0 }],
      totalChars,
    };
  }

  throw new Error('仅支持导入 .epub 或 .txt 格式电子书。');
}
