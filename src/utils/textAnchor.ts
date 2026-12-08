import DiffMatchPatch from 'diff-match-patch';

export interface TextQuoteAnchor {
  quote: string;
  prefix?: string;
  suffix?: string;
  paragraphIndex?: number;
}

const CONTEXT_LEN = 32;

const dmp = new DiffMatchPatch();
dmp.Match_Threshold = 0.32;
dmp.Match_Distance = 1000;

/**
 * Captures W3C Web Annotation TextQuoteSelector context (prefix & suffix up to 32 chars)
 * from a paragraph so highlights stay anchored across font/device/re-parse changes
 * and never jump to the wrong duplicate sentence.
 */
export function captureTextQuoteContext(
  paragraph: string,
  quote: string,
  hintOffset?: number,
): { prefix?: string; suffix?: string } {
  const cleanQuote = quote.replace(/\u00a0/g, ' ').trim();
  if (!paragraph || cleanQuote.length < 2) return {};

  let matchIdx = -1;
  if (typeof hintOffset === 'number' && hintOffset >= 0) {
    // Pick the exact occurrence closest to hintOffset
    let pos = paragraph.indexOf(cleanQuote);
    let bestDist = Infinity;
    while (pos !== -1) {
      const dist = Math.abs(pos - hintOffset);
      if (dist < bestDist) {
        bestDist = dist;
        matchIdx = pos;
      }
      pos = paragraph.indexOf(cleanQuote, pos + 1);
    }
  } else {
    matchIdx = paragraph.indexOf(cleanQuote);
  }

  if (matchIdx === -1) return {};

  const prefix = paragraph.slice(Math.max(0, matchIdx - CONTEXT_LEN), matchIdx);
  const suffix = paragraph.slice(
    matchIdx + cleanQuote.length,
    matchIdx + cleanQuote.length + CONTEXT_LEN,
  );
  return {
    prefix: prefix || undefined,
    suffix: suffix || undefined,
  };
}

function scoreContextMatch(
  paragraph: string,
  start: number,
  end: number,
  prefix?: string,
  suffix?: string,
): number {
  let score = 0;
  if (prefix) {
    const before = paragraph.slice(Math.max(0, start - prefix.length), start);
    // Count matching characters from the right edge of prefix
    let matched = 0;
    const len = Math.min(before.length, prefix.length);
    for (let i = 1; i <= len; i++) {
      if (before[before.length - i] === prefix[prefix.length - i]) {
        matched++;
      } else {
        break;
      }
    }
    score += matched / Math.max(1, prefix.length);
  }
  if (suffix) {
    const after = paragraph.slice(end, end + suffix.length);
    let matched = 0;
    const len = Math.min(after.length, suffix.length);
    for (let i = 0; i < len; i++) {
      if (after[i] === suffix[i]) {
        matched++;
      } else {
        break;
      }
    }
    score += matched / Math.max(1, suffix.length);
  }
  return score;
}

/**
 * Resolves a W3C TextQuoteSelector inside a paragraph using:
 * 1. Exact match with prefix/suffix disambiguation (prevents wrong-duplicate highlighting)
 * 2. diff-match-patch (Apache-2.0) fuzzy Bitap match for minor punctuation/footnote/re-parse drift
 */
export function findTextQuoteInParagraph(
  paragraph: string,
  anchor: TextQuoteAnchor,
  fromIndex = 0,
  currentParagraphIndex?: number,
): { start: number; end: number } | null {
  const quote = anchor.quote.trim();
  if (!paragraph || quote.length < 2 || fromIndex >= paragraph.length) {
    return null;
  }

  // If this anchor is pinned to a specific paragraph index, skip other paragraphs
  // (avoids highlighting duplicate sentences in unrelated paragraphs).
  if (
    typeof anchor.paragraphIndex === 'number' &&
    typeof currentParagraphIndex === 'number' &&
    anchor.paragraphIndex !== currentParagraphIndex
  ) {
    return null;
  }

  // 1. Collect exact occurrences
  const candidates: Array<{ start: number; end: number }> = [];
  let pos = paragraph.indexOf(quote, fromIndex);
  while (pos !== -1) {
    candidates.push({ start: pos, end: pos + quote.length });
    pos = paragraph.indexOf(quote, pos + 1);
  }

  if (candidates.length === 1) {
    const only = candidates[0];
    // If context was provided and we don't have a paragraphIndex pin, ensure at least partial context match
    // when the quote is very short (<= 6 chars) to prevent false-positive matches in other paragraphs.
    if (
      quote.length <= 6 &&
      typeof anchor.paragraphIndex !== 'number' &&
      (anchor.prefix || anchor.suffix)
    ) {
      const ctxScore = scoreContextMatch(
        paragraph,
        only.start,
        only.end,
        anchor.prefix,
        anchor.suffix,
      );
      if (ctxScore < 0.25) return null;
    }
    return only;
  }

  if (candidates.length > 1) {
    if (anchor.prefix || anchor.suffix) {
      let best = candidates[0];
      let bestScore = -1;
      for (const cand of candidates) {
        const sc = scoreContextMatch(
          paragraph,
          cand.start,
          cand.end,
          anchor.prefix,
          anchor.suffix,
        );
        if (sc > bestScore) {
          bestScore = sc;
          best = cand;
        }
      }
      return best;
    }
    return candidates[0];
  }

  // 2. Fuzzy match via Google diff-match-patch (Bitap algorithm supports patterns up to 32 chars;
  // for longer quotes, anchor on a 28-char head probe and verify tail).
  if (quote.length >= 4) {
    const slice = fromIndex === 0 ? paragraph : paragraph.slice(fromIndex);
    const probe = quote.slice(0, 28);
    const loc = dmp.match_main(slice, probe, 0);
    if (loc !== -1) {
      const start = fromIndex + loc;
      const estimatedEnd = Math.min(paragraph.length, start + quote.length);
      // Verify context if available to avoid false fuzzy matches on unrelated paragraphs
      if (anchor.prefix || anchor.suffix) {
        const ctxScore = scoreContextMatch(
          paragraph,
          start,
          estimatedEnd,
          anchor.prefix,
          anchor.suffix,
        );
        if (ctxScore >= 0.2 || typeof anchor.paragraphIndex === 'number') {
          return { start, end: estimatedEnd };
        }
      } else if (typeof anchor.paragraphIndex === 'number') {
        return { start, end: estimatedEnd };
      }
    }
  }

  return null;
}
