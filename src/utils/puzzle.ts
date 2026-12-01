import type { CSSProperties } from 'react';

export interface PuzzleSliceStyleInput {
  imageDataUrl: string;
  tileIndex: number;
  rows: number;
  cols: number;
}

export function getPuzzleSliceStyle({
  imageDataUrl,
  tileIndex,
  rows,
  cols,
}: PuzzleSliceStyleInput): CSSProperties {
  const row = Math.floor(tileIndex / cols);
  const col = tileIndex % cols;
  const posX = cols > 1 ? (col / (cols - 1)) * 100 : 50;
  const posY = rows > 1 ? (row / (rows - 1)) * 100 : 50;

  return {
    backgroundImage: `url(${imageDataUrl})`,
    backgroundSize: `${cols * 100}% ${rows * 100}%`,
    backgroundPosition: `${posX}% ${posY}%`,
    backgroundRepeat: 'no-repeat',
  };
}
