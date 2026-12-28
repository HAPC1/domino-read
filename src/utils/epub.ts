import type JSZip from 'jszip';
import type { BookChapter, BookFormat } from '../types/domino';
import { createId } from './date';
import { sanitizeImageDataUrl } from './sanitize';
import {
  splitTextToParagraphs,
  splitTxtByHeadings,
} from './textSplit';

export { splitTextToParagraphs, splitTxtByHeadings };

export interface ParsedBookResult {
  title: string;
  author?: string;
  format: BookFormat;
  coverDataUrl?: string;
  chapters: BookChapter[];
  totalChars: number;
}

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
  const encodedHit = zip.file(encoded);
  if (encodedHit) return encodedHit;

  // Case-insensitive fallback for Windows/mixed-case packed EPUB archives
  const targetLower = resolvedPath.toLowerCase();
  for (const key of Object.keys(zip.files)) {
    if (key.toLowerCase() === targetLower) {
      return zip.files[key];
    }
  }
  return null;
}

async function buildEpubTocMap(
  zip: JSZip,
  opfDoc: Document,
  opfDir: string,
  manifest: Map<string, { href: string; mediaType: string; properties: string }>,
): Promise<Map<string, string>> {
  const tocMap = new Map<string, string>();
  const parser = new DOMParser();

  // 1. Try EPUB3 nav document (prefer explicit toc nav before landmarks/page-list)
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
      const tocNav =
        navDoc.querySelector('nav[epub\\:type="toc"], nav[role="doc-toc"], nav#toc') ??
        navDoc.querySelector('nav');
      const links = (tocNav ?? navDoc).querySelectorAll('a[href]');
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

const BLOCK_SELECTOR = 'p, h1, h2, h3, h4, h5, li, blockquote, pre';
const INLINE_IMG_MARKER_RE = /^\[\[IMG:([^\]|]+)(?:\|([^\]]*))?\]\]$/;
const MAX_INLINE_IMAGES_PER_CHAPTER = 24;

function inferImageMime(path: string): string {
  const clean = path.split('#')[0].split('?')[0].toLowerCase();
  const ext = clean.split('.').pop() ?? '';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  return '';
}

async function compressIllustrationDataUrl(
  rawDataUrl: string,
): Promise<string | undefined> {
  const safe = sanitizeImageDataUrl(rawDataUrl);
  if (!safe) return undefined;
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return safe.length <= 160_000 ? safe : undefined;
  }
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = safe;
    });
    const natW = img.naturalWidth || img.width || 0;
    const natH = img.naturalHeight || img.height || 0;
    // Skip tiny decorative bullets / 1px spacers
    if (natW < 32 || natH < 32) return undefined;
    if (safe.length <= 90_000 && natW <= 960 && natH <= 960) return safe;

    const maxEdge = 960;
    const scale = Math.min(1, maxEdge / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const out = canvas.toDataURL('image/jpeg', 0.78);
    const result =
      out.startsWith('data:image/jpeg') && out.length <= 220_000
        ? out
        : canvas.toDataURL('image/jpeg', 0.58);
    canvas.width = 0;
    canvas.height = 0;
    return result;
  } catch {
    return undefined;
  }
}

async function injectChapterInlineImages(
  doc: Document,
  zip: import('jszip'),
  chapterPath: string,
): Promise<Record<string, string>> {
  const images: Record<string, string> = {};
  const chapterDir = chapterPath.includes('/')
    ? chapterPath.slice(0, chapterPath.lastIndexOf('/') + 1)
    : '';
  const candidates = Array.from(doc.querySelectorAll('img, image'));
  let count = 0;

  for (const el of candidates) {
    if (count >= MAX_INLINE_IMAGES_PER_CHAPTER) break;
    const rawSrc =
      el.getAttribute('src') ||
      el.getAttribute('href') ||
      el.getAttribute('xlink:href') ||
      '';
    if (!rawSrc || rawSrc.startsWith('http://') || rawSrc.startsWith('https://')) continue;

    let rawDataUrl: string | undefined;
    if (rawSrc.startsWith('data:image/')) {
      rawDataUrl = rawSrc;
    } else {
      const imgZipPath = resolveZipPath(chapterDir, rawSrc);
      const mime = inferImageMime(imgZipPath);
      if (!mime) continue;
      const entry = getZipEntry(zip, imgZipPath);
      if (!entry) continue;
      const b64 = await entry.async('base64');
      if (!b64) continue;
      rawDataUrl = `data:${mime};base64,${b64}`;
    }

    const compressed = await compressIllustrationDataUrl(rawDataUrl);
    if (!compressed) continue;

    const imgId = `img_${count++}`;
    images[imgId] = compressed;
    const alt = (el.getAttribute('alt') || el.getAttribute('title') || '')
      .replace(/[|\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);

    const marker = doc.createElement('p');
    marker.textContent = alt ? `[[IMG:${imgId}|${alt}]]` : `[[IMG:${imgId}]]`;

    // Replace SVG wrapper or img element; if nested inside a block (<p>/<li>/<blockquote>),
    // insert marker immediately AFTER the enclosing block so surrounding text is never dropped.
    const targetToReplace =
      el.tagName.toLowerCase() === 'image' ? el.closest('svg') || el : el;
    const enclosingBlock = targetToReplace.parentElement?.closest(BLOCK_SELECTOR);
    if (enclosingBlock) {
      targetToReplace.remove();
      enclosingBlock.insertAdjacentElement('afterend', marker);
    } else {
      targetToReplace.replaceWith(marker);
    }
  }

  return images;
}

export function extractCleanParagraphs(doc: Document): string[] {
  doc
    .querySelectorAll('script, style, noscript, svg, template')
    .forEach((el) => el.remove());

  const bodyTextTotal = (doc.body?.textContent ?? '').replace(/\s+/g, '').length;
  if (bodyTextTotal === 0) return [];

  // Skip container blocks (e.g. <blockquote> containing <p>) to avoid parent+child duplication
  const leafBlocks = Array.from(doc.querySelectorAll(BLOCK_SELECTOR))
    .filter((el) => !el.querySelector(BLOCK_SELECTOR))
    .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '')
    .filter((t) => t.length > 0);

  const dedup = (items: string[]): string[] => {
    const out: string[] = [];
    for (const line of items) {
      if (out[out.length - 1] !== line) out.push(line);
    }
    return out;
  };

  const dedupedBlocks = dedup(leafBlocks);
  const extractedChars = dedupedBlocks.reduce(
    (sum, line) => sum + line.replace(/\s+/g, '').length,
    0,
  );

  // Critical fix for Chinese <div>-based EPUBs: if <p>/<h1> captured < 45% of body text,
  // extract leaf <div> / block elements or fall back to full body text splitting so zero content is lost.
  if (dedupedBlocks.length > 0 && extractedChars >= bodyTextTotal * 0.45) {
    return dedupedBlocks;
  }

  const divBlocks = Array.from(
    doc.querySelectorAll('div, p, h1, h2, h3, h4, h5, li, blockquote, pre'),
  )
    .filter((el) => !el.querySelector('div, p, h1, h2, h3, h4, h5, li, blockquote, pre'))
    .map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '')
    .filter((t) => t.length > 0);

  const dedupedDivs = dedup(divBlocks);
  const divChars = dedupedDivs.reduce(
    (sum, line) => sum + line.replace(/\s+/g, '').length,
    0,
  );
  if (dedupedDivs.length > 0 && divChars >= bodyTextTotal * 0.45) {
    return dedupedDivs;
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
    const containerXml = await getZipEntry(zip, 'META-INF/container.xml')?.async('string');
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
      const ALLOWED_COVER_MIMES = new Set([
        'image/jpeg',
        'image/jpg',
        'image/png',
        'image/webp',
        'image/gif',
      ]);
      const isAllowedRasterCover = (mime: string) =>
        ALLOWED_COVER_MIMES.has(mime.trim().toLowerCase());

      let coverItem: { href: string; mediaType: string } | undefined;
      for (const item of manifest.values()) {
        if (
          item.properties.split(/\s+/).includes('cover-image') &&
          isAllowedRasterCover(item.mediaType)
        ) {
          coverItem = item;
          break;
        }
      }
      if (!coverItem) {
        const metaCoverId = doc
          .querySelector('metadata meta[name="cover"]')
          ?.getAttribute('content')
          ?.trim();
        if (metaCoverId) {
          if (manifest.has(metaCoverId)) {
            const cand = manifest.get(metaCoverId)!;
            if (isAllowedRasterCover(cand.mediaType)) coverItem = cand;
          } else {
            // Some EPUB2 packs put cover href/filename instead of manifest id in meta[name="cover"]
            const targetLower = metaCoverId.toLowerCase();
            for (const item of manifest.values()) {
              if (
                isAllowedRasterCover(item.mediaType) &&
                (item.href.toLowerCase() === targetLower ||
                  item.href.toLowerCase().endsWith(`/${targetLower}`))
              ) {
                coverItem = item;
                break;
              }
            }
          }
        }
      }
      if (!coverItem) {
        for (const [id, item] of manifest.entries()) {
          if (
            isAllowedRasterCover(item.mediaType) &&
            (/cover/i.test(id) || /cover/i.test(item.href))
          ) {
            coverItem = item;
            break;
          }
        }
      }

      doc.querySelectorAll('spine > itemref').forEach((ref) => {
        const idref = ref.getAttribute('idref');
        const item = idref ? manifest.get(idref) : undefined;
        if (item?.href) {
          chapterPaths.push(resolveZipPath(opfDir, item.href));
        }
      });

      // Fallback: inspect first 2 spine documents (e.g. cover.xhtml / titlepage.xhtml) for <img> or SVG <image>
      if (!coverItem && chapterPaths.length > 0) {
        const htmlCoverParser = new DOMParser();
        for (const spinePath of chapterPaths.slice(0, 2)) {
          const rawCoverHtml = await getZipEntry(zip, spinePath)?.async('string');
          if (!rawCoverHtml) continue;
          const coverDoc = htmlCoverParser.parseFromString(rawCoverHtml, 'text/html');
          const imgEl = coverDoc.querySelector('img[src], image[href], image[xlink\\:href]');
          const rawSrc =
            imgEl?.getAttribute('src') ||
            imgEl?.getAttribute('href') ||
            imgEl?.getAttribute('xlink:href');
          if (!rawSrc) continue;
          const spineDir = spinePath.includes('/')
            ? spinePath.slice(0, spinePath.lastIndexOf('/') + 1)
            : '';
          const imgZipPath = resolveZipPath(spineDir, rawSrc);
          const ext = imgZipPath.split('.').pop()?.toLowerCase() ?? '';
          const inferredMime =
            ext === 'png'
              ? 'image/png'
              : ext === 'webp'
                ? 'image/webp'
                : ext === 'gif'
                  ? 'image/gif'
                  : ext === 'jpg' || ext === 'jpeg'
                    ? 'image/jpeg'
                    : '';
          if (inferredMime && getZipEntry(zip, imgZipPath)) {
            const b64 = await getZipEntry(zip, imgZipPath)?.async('base64');
            if (b64) {
              coverDataUrl = sanitizeImageDataUrl(`data:${inferredMime};base64,${b64}`);
              if (coverDataUrl) break;
            }
          }
        }
      }

      if (coverItem && !coverDataUrl) {
        const coverPath = resolveZipPath(opfDir, coverItem.href);
        const b64 = await getZipEntry(zip, coverPath)?.async('base64');
        if (b64) {
          const mime = coverItem.mediaType.trim().toLowerCase();
          coverDataUrl = sanitizeImageDataUrl(`data:${mime};base64,${b64}`);
        }
      }
    }

    const chapters: BookChapter[] = [];
    const htmlParser = new DOMParser();

    for (const path of chapterPaths) {
      const rawHtml = await getZipEntry(zip, path)?.async('string');
      if (!rawHtml) continue;
      const doc = htmlParser.parseFromString(rawHtml, 'text/html');
      const chapterImages = await injectChapterInlineImages(doc, zip, path);
      const paragraphs = extractCleanParagraphs(doc);
      if (paragraphs.length === 0) continue;

      const tocTitle = tocMap.get(path);
      const heading =
        tocTitle ||
        doc.querySelector('h1, h2, h3')?.textContent?.replace(/\s+/g, ' ').trim() ||
        doc.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim() ||
        `章节 ${chapters.length + 1}`;

      const charCount = paragraphs.reduce(
        (acc, p) => (INLINE_IMG_MARKER_RE.test(p) ? acc : acc + p.length),
        0,
      );
      const hasImages = Object.keys(chapterImages).length > 0;
      chapters.push({
        id: createId('ch'),
        title: heading,
        paragraphs,
        charCount,
        ...(hasImages ? { images: chapterImages } : {}),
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
