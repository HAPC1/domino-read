import type { MysticGlyphKind } from '../utils/mysticGlyphs';

interface MysticGlyphIconProps {
  kind: MysticGlyphKind;
  className?: string;
  size?: number;
}

/**
 * Crisp inline SVG renderings of DominoRead's Aesop-Nordic Bold Minimalist
 * Mystical Symbols (for Gateway, Reader chapter headings, and UI accents).
 */
export function MysticGlyphIcon({
  kind,
  className = '',
  size = 28,
}: MysticGlyphIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {kind === 'eclipse' && (
        <>
          <path
            d="M22.5 9.5C14.8 10.6 9 17.2 9 25C9 32.8 14.8 39.4 22.5 40.5C17.4 37.8 14.2 31.9 14.2 25C14.2 18.1 17.4 12.2 22.5 9.5Z"
            fill="currentColor"
          />
          <rect x="31" y="9" width="6" height="30" fill="currentColor" />
          <circle cx="24" cy="24" r="3.4" fill="currentColor" />
        </>
      )}

      {kind === 'portal' && (
        <>
          <path
            d="M12 37V22C12 15.3726 17.3726 10 24 10C30.6274 10 36 15.3726 36 22V37"
            stroke="currentColor"
            strokeWidth="5"
            strokeLinecap="butt"
          />
          <rect x="7" y="36" width="34" height="4.2" fill="currentColor" />
          <circle cx="24" cy="22" r="4.6" fill="currentColor" />
        </>
      )}

      {kind === 'oracle' && (
        <>
          <path
            d="M24 4L28.8 19.2L44 24L28.8 28.8L24 44L19.2 28.8L4 24L19.2 19.2L24 4Z"
            fill="currentColor"
          />
          <circle cx="11.5" cy="11.5" r="2.2" fill="currentColor" />
          <circle cx="36.5" cy="36.5" r="2.2" fill="currentColor" />
        </>
      )}

      {kind === 'monolith' && (
        <>
          <rect x="8.5" y="7" width="12.5" height="29" fill="currentColor" />
          <rect
            x="25.5"
            y="12.5"
            width="13.5"
            height="27"
            stroke="currentColor"
            strokeWidth="3.6"
          />
          <rect x="25.5" y="25" width="13.5" height="3.2" fill="currentColor" />
          <circle cx="32.25" cy="19.2" r="2.6" fill="currentColor" />
        </>
      )}

      {kind === 'cairn' && (
        <>
          <circle cx="24" cy="12" r="6.2" fill="currentColor" />
          <rect x="9" y="21.5" width="30" height="5" fill="currentColor" />
          <path d="M10.5 40C10.5 32.5442 16.5442 29.5 24 29.5C31.4558 29.5 37.5 32.5442 37.5 40H10.5Z" fill="currentColor" />
        </>
      )}

      {kind === 'solstice' && (
        <>
          <path
            d="M24 9C15.7157 9 9 15.7157 9 24C9 32.2843 15.7157 39 24 39V9Z"
            fill="currentColor"
          />
          <path
            d="M24 11C31.1797 11 37 16.8203 37 24C37 31.1797 31.1797 37 24 37"
            stroke="currentColor"
            strokeWidth="3.8"
          />
          <rect x="22.4" y="4" width="3.2" height="40" fill="currentColor" />
          <circle cx="30.5" cy="24" r="2.7" fill="currentColor" />
        </>
      )}
    </svg>
  );
}
