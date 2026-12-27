import type { BookChapter, BookChunk } from '../types/domino';
import { tokenizeText } from '../utils/tokenizer.ts';

export interface RagWorkerRequest {
  bookId: string;
  chapters: BookChapter[];
}

export interface RagWorkerResponse {
  bookId: string;
  chunks: BookChunk[];
}

export function buildBookChunks(
  bookId: string,
  chapters: BookChapter[],
): BookChunk[] {
  const chunks: BookChunk[] = [];

  chapters.forEach((chapter, chapterIndex) => {
    let buffer = '';
    let startParaIdx = 0;
    let chunkSeq = 0;

    const flush = () => {
      const text = buffer.trim();
      if (!text) return;
      chunks.push({
        id: `${bookId}_ch${chapterIndex}_${chunkSeq++}`,
        bookId,
        chapterIndex,
        chapterTitle: chapter.title,
        paragraphIndex: startParaIdx,
        text,
        anchor: `ch_${chapterIndex}_p_${startParaIdx}`,
        tokens: tokenizeText(`${chapter.title} ${text}`),
      });
      buffer = '';
    };

    chapter.paragraphs.forEach((para, pIdx) => {
      const clean = para.trim();
      if (!clean) return;
      if (!buffer) startParaIdx = pIdx;
      if (buffer.length + clean.length > 380 && buffer.length > 0) {
        flush();
        startParaIdx = pIdx;
      }
      buffer = buffer ? `${buffer}\n${clean}` : clean;
    });

    flush();
  });

  return chunks;
}

if (typeof window === 'undefined' && typeof self !== 'undefined') {
  self.onmessage = (event: MessageEvent<RagWorkerRequest>) => {
    const { bookId, chapters } = event.data;
    const chunks = buildBookChunks(bookId, chapters);
    const response: RagWorkerResponse = { bookId, chunks };
    self.postMessage(response);
  };
}
