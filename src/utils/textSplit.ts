import type { BookChapter } from '../types/domino';

function makeChapterId(): string {
  return `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const DATE_LIKE_LINE_RE = /^\d{4}[.\-/年]\d{1,2}(?:[.\-/月]\d{1,2})?/;

const CHAPTER_HEADING_RE =
  /^(第[零一二三四五六七八九十百千万两0-9]+[章节回卷部篇集折幕讲课](\s*[:：\-—、.．]?\s*.{0,40})?|卷[零一二三四五六七八九十百千万0-9]+(\s*[:：\-—]?\s*.{0,36})?|[一二三四五六七八九十百]+[、.．]\s*\S.{0,36}|（[一二三四五六七八九十0-9]+）\s*\S.{0,36}|\([一二三四五六七八九十0-9]+\)\s*\S.{0,36}|\d{1,3}[、.．]\s*\S.{0,36}|\d{2,3}\s+\S.{0,36}|Chapter\s+[0-9IVX]+(\s*[:：\-—.]?\s*.{0,48})?|Part\s+[0-9IVX]+(\s*[:：\-—.]?\s*.{0,48})?|Section\s+\d+(\s*[:：\-—.]?\s*.{0,48})?|Book\s+[0-9IVX]+(\s*[:：\-—.]?\s*.{0,48})?|(Prologue|Epilogue|Preface|Foreword|Introduction|Afterword|Appendix)(\s*[:：\-—.]\s*.{0,36})?|(序|序言|自序|前言|引言|引子|楔子|导读|导言|后记|尾声|番外|附录|致谢|结语)((\s*[:：\-—]\s*|\s+).{0,32})?)$/i;

export function isLikelyChapterHeading(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 56) return false;
  if (DATE_LIKE_LINE_RE.test(trimmed)) return false;
  // Avoid matching normal sentences ending in Chinese/English sentence punctuation
  if (/[。！？!?；;]$/.test(trimmed)) return false;
  if (trimmed.endsWith('.') && trimmed.length > 16 && /[a-z]{2,}\.$/i.test(trimmed)) {
    return false;
  }
  return CHAPTER_HEADING_RE.test(trimmed);
}

export function splitTextToParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

export function chunkParagraphs(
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
        id: makeChapterId(),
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
      id: makeChapterId(),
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
    if (isLikelyChapterHeading(p)) {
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
        id: makeChapterId(),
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
