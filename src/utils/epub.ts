import type JSZip from 'jszip';
import type { BookChapter, BookFormat } from '../types/domino';
import { createId } from './date';

export interface ParsedBookResult {
  title: string;
  author?: string;
  format: BookFormat;
  coverDataUrl?: string;
  chapters: BookChapter[];
  totalChars: number;
}

const CHAPTER_HEADING_RE =
  /^(第[零一二三四五六七八九十百千万0-9]+[章节回卷部篇集](\s*[:：\-—]?\s*.{0,36})?|Chapter\s+\d+(.{0,48})?|PART\s+[0-9IVX]+(.{0,48})?|(序言|前言|引言|引子|楔子|导读|后记|尾声|番外)(\s*[:：\-—].{0,24})?)$/i;

export function decodeTextBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

export function splitTextToParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

function chunkParagraphs(
  paragraphs: string[],
  maxCharsPerChapter = 4000,
  titlePrefix = '第',
  titleSuffix = ' 节',
): BookChapter[] {
  const chapters: BookChapter[] = [];
  let current: string[] = [];
  let charCount = 0;

  for (const para of paragraphs) {
    if (charCount + para.length > maxCharsPerChapter && current.length > 0) {
      chapters.push({
        id: createId('ch'),
        title: `${titlePrefix} ${chapters.length + 1}${titleSuffix}`,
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
      title: `${titlePrefix} ${chapters.length + 1}${titleSuffix}`,
      paragraphs: current,
      charCount,
    });
  }

  return chapters;
}

export function splitTxtByHeadings(
  paragraphs: string[],
  maxCharsPerSection = 8000,
): BookChapter[] {
  const headingIndices: number[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (p.length <= 60 && CHAPTER_HEADING_RE.test(p)) {
      headingIndices.push(i);
    }
  }

  if (headingIndices.length < 2) {
    return chunkParagraphs(paragraphs, 4000);
  }

  const rawSections: Array<{ title: string; paragraphs: string[] }> = [];

  if (headingIndices[0] > 0) {
    rawSections.push({
      title: '导言 / 卷首',
      paragraphs: paragraphs.slice(0, headingIndices[0]),
    });
  }

  for (let h = 0; h < headingIndices.length; h++) {
    const start = headingIndices[h];
    const end = h + 1 < headingIndices.length ? headingIndices[h + 1] : paragraphs.length;
    const title = paragraphs[start];
    const body = paragraphs.slice(start + 1, end);
    if (body.length > 0) {
      rawSections.push({ title, paragraphs: body });
    }
  }

  const chapters: BookChapter[] = [];
  for (const sec of rawSections) {
    const total = sec.paragraphs.reduce((acc, p) => acc + p.length, 0);
    if (total <= maxCharsPerSection) {
      chapters.push({
        id: createId('ch'),
        title: sec.title,
        paragraphs: sec.paragraphs,
        charCount: total,
      });
    } else {
      const subChunks = chunkParagraphs(sec.paragraphs, maxCharsPerSection);
      subChunks.forEach((sub, idx) => {
        chapters.push({
          ...sub,
          title: `${sec.title}（${idx + 1}）`,
        });
      });
    }
  }

  return chapters.length > 0 ? chapters : chunkParagraphs(paragraphs, 4000);
}

function resolveZipPath(baseDir: string, rawHref: string): string {
  const cleanHref = rawHref.split('#')[0].split('?')[0];
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    // keep raw if malformed URI
  }

  const combined = decoded.startsWith('/')
    ? decoded.slice(1)
    : `${baseDir}${decoded}`;

  const segments: string[] = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments.join('/');
}

function getZipEntry(zip: JSZip, resolvedPath: string): JSZip.JSZipObject | null {
  const direct = zip.file(resolvedPath);
  if (direct) return direct;
  const encoded = resolvedPath
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
  return zip.file(encoded) ?? null;
}

async function buildEpubTocMap(
  zip: JSZip,
  opfDoc: Document,
  opfDir: string,
  manifest: Map<string, { href: string; mediaType: string; properties: string }>,
): Promise<Map<string, string>> {
  const tocMap = new Map<string, string>();
  const parser = new DOMParser();

  // 1. Try EPUB3 nav document
  let navHref: string | null = null;
  for (const item of manifest.values()) {
    if (item.properties.split(/\s+/).includes('nav')) {
      navHref = item.href;
      break;
    }
  }

  if (navHref) {
    const navPath = resolveZipPath(opfDir, navHref);
    const navDir = navPath.includes('/')
      ? navPath.slice(0, navPath.lastIndexOf('/') + 1)
      : '';
    const navXml = await getZipEntry(zip, navPath)?.async('string');
    if (navXml) {
      const navDoc = parser.parseFromString(navXml, 'text/html');
      const links = navDoc.querySelectorAll('nav a[href], a[href]');
      links.forEach((a) => {
        const href = a.getAttribute('href');
        const label = a.textContent?.replace(/\s+/g, ' ').trim();
        if (href && label) {
          const target = resolveZipPath(navDir, href);
          if (!tocMap.has(target)) tocMap.set(target, label);
        }
      });
    }
  }

  // 2. Fallback / supplement with EPUB2 toc.ncx
  const spineTocId = opfDoc.querySelector('spine')?.getAttribute('toc');
  let ncxHref = spineTocId ? manifest.get(spineTocId)?.href : undefined;
  if (!ncxHref) {
    for (const item of manifest.values()) {
      if (
        item.mediaType === 'application/x-dtbncx+xml' ||
        item.href.toLowerCase().endsWith('.ncx')
      ) {
        ncxHref = item.href;
        break;
      }
    }
  }

  if (ncxHref) {
    const ncxPath = resolveZipPath(opfDir, ncxHref);
    const ncxDir = ncxPath.includes('/')
      ? ncxPath.slice(0, ncxPath.lastIndexOf('/') + 1)
      : '';
    const ncxXml = await getZipEntry(zip, ncxPath)?.async('string');
    if (ncxXml) {
      const ncxDoc = parser.parseFromString(ncxXml, 'application/xml');
      ncxDoc.querySelectorAll('navPoint').forEach((np) => {
        const label = np.querySelector('navLabel > text')?.textContent?.replace(/\s+/g, ' ').trim();
        const src = np.querySelector('content')?.getAttribute('src');
        if (label && src) {
          const target = resolveZipPath(ncxDir, src);
          if (!tocMap.has(target)) tocMap.set(target, label);
        }
      });
    }
  }

  return tocMap;
}

function extractCleanParagraphs(doc: Document): string[] {
  doc
    .querySelectorAll('script, style, noscript, svg, template')
    .forEach((el) => el.remove());

  const blocks = Array.from(
    doc.querySelectorAll('p, h1, h2, h3, h4, li, blockquote, pre'),
  )
    .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '')
    .filter((t) => t.length > 0);

  if (blocks.length > 0) {
    // Deduplicate consecutive identical lines (e.g. nested blockquote > p)
    const deduped: string[] = [];
    for (const line of blocks) {
      if (deduped[deduped.length - 1] !== line) {
        deduped.push(line);
      }
    }
    return deduped;
  }

  return splitTextToParagraphs(doc.body?.textContent ?? '');
}

export async function parseBookFile(file: File): Promise<ParsedBookResult> {
  const lower = file.name.toLowerCase();
  const baseName = file.name.replace(/\.(epub|txt)$/i, '');

  if (lower.endsWith('.pdf')) {
    const { parsePdfFile } = await import('./pdf');
    return parsePdfFile(file);
  }

  if (lower.endsWith('.txt')) {
    const raw = decodeTextBuffer(await file.arrayBuffer());
    const paragraphs = splitTextToParagraphs(raw);
    const chapters = splitTxtByHeadings(paragraphs);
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
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const containerXml = await zip.file('META-INF/container.xml')?.async('string');
    const opfPath = containerXml?.match(/full-path=["']([^"']+)["']/)?.[1] ?? '';
    const opfDir = opfPath.includes('/')
      ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1)
      : '';
    const opfXml = opfPath ? await getZipEntry(zip, opfPath)?.async('string') : undefined;

    let title = baseName;
    let author = '本地 EPUB';
    let coverDataUrl: string | undefined;
    const chapterPaths: string[] = [];
    let tocMap = new Map<string, string>();

    if (opfXml) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(opfXml, 'application/xml');
      const dcTitle =
        doc.querySelector('metadata title, title')?.textContent?.trim() ||
        doc.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim();
      const dcCreator =
        doc.querySelector('metadata creator, creator')?.textContent?.trim() ||
        doc.getElementsByTagNameNS('*', 'creator')[0]?.textContent?.trim();
      if (dcTitle) title = dcTitle;
      if (dcCreator) author = dcCreator;

      const manifest = new Map<
        string,
        { href: string; mediaType: string; properties: string }
      >();
      doc.querySelectorAll('manifest > item').forEach((item) => {
        const id = item.getAttribute('id');
        const href = item.getAttribute('href');
        if (id && href) {
          manifest.set(id, {
            href,
            mediaType: item.getAttribute('media-type') ?? '',
            properties: item.getAttribute('properties') ?? '',
          });
        }
      });

      tocMap = await buildEpubTocMap(zip, doc, opfDir, manifest);

      // Extract cover image (EPUB3 cover-image property, EPUB2 meta[name="cover"], or id/href fallback)
      let coverItem: { href: string; mediaType: string } | undefined;
      for (const item of manifest.values()) {
        if (item.properties.split(/\s+/).includes('cover-image')) {
          coverItem = item;
          break;
        }
      }
      if (!coverItem) {
        const metaCoverId = doc
          .querySelector('metadata meta[name="cover"]')
          ?.getAttribute('content');
        if (metaCoverId && manifest.has(metaCoverId)) {
          const cand = manifest.get(metaCoverId)!;
          if (cand.mediaType.startsWith('image/')) coverItem = cand;
        }
      }
      if (!coverItem) {
        for (const [id, item] of manifest.entries()) {
          if (
            item.mediaType.startsWith('image/') &&
            (/cover/i.test(id) || /cover/i.test(item.href))
          ) {
            coverItem = item;
            break;
          }
        }
      }
      if (coverItem) {
        const coverPath = resolveZipPath(opfDir, coverItem.href);
        const b64 = await getZipEntry(zip, coverPath)?.async('base64');
        if (b64) {
          const mime = coverItem.mediaType || 'image/jpeg';
          coverDataUrl = `data:${mime};base64,${b64}`;
        }
      }

      doc.querySelectorAll('spine > itemref').forEach((ref) => {
        const idref = ref.getAttribute('idref');
        const item = idref ? manifest.get(idref) : undefined;
        if (item?.href) {
          chapterPaths.push(resolveZipPath(opfDir, item.href));
        }
      });
    }

    const chapters: BookChapter[] = [];
    const htmlParser = new DOMParser();

    for (const path of chapterPaths) {
      const rawHtml = await getZipEntry(zip, path)?.async('string');
      if (!rawHtml) continue;
      const doc = htmlParser.parseFromString(rawHtml, 'text/html');
      const paragraphs = extractCleanParagraphs(doc);
      if (paragraphs.length === 0) continue;

      const tocTitle = tocMap.get(path);
      const heading =
        tocTitle ||
        doc.querySelector('h1, h2, h3')?.textContent?.replace(/\s+/g, ' ').trim() ||
        doc.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim() ||
        `章节 ${chapters.length + 1}`;

      const charCount = paragraphs.reduce((acc, p) => acc + p.length, 0);
      chapters.push({
        id: createId('ch'),
        title: heading,
        paragraphs,
        charCount,
      });
    }

    const totalChars = chapters.reduce((acc, c) => acc + c.charCount, 0);
    return {
      title,
      author,
      format: 'epub',
      coverDataUrl,
      chapters: chapters.length
        ? chapters
        : [
            {
              id: createId('ch'),
              title: '未能提取正文',
              paragraphs: [
                '该 EPUB 文件可能受 DRM 保护或为纯图片扫描版，暂无法提取纯文本章节。',
              ],
              charCount: 38,
            },
          ],
      totalChars,
    };
  }

  throw new Error('暂仅支持导入 .epub 或 .txt 格式电子书。');
}
