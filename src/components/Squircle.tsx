import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { getSquirclePath, supportsNativeSquircle } from '../utils/squircle';

interface SquircleProps extends HTMLAttributes<HTMLDivElement> {
  radius?: number;
  smoothing?: number;
  children: ReactNode;
}

/**
 * Renders a container with Apple-style continuous-curvature (squircle) corners.
 * Uses native CSS `corner-shape: squircle` where supported, and falls back to
 * an exact ResizeObserver-driven SVG `clip-path: path(...)` on Safari/older engines.
 */
export function Squircle({
  radius = 20,
  smoothing = 0.6,
  style,
  className = '',
  children,
  ...rest
}: SquircleProps) {
  const ref = useRef<HTMLDivElement>(null);
  const native = supportsNativeSquircle();
  const [clipPath, setClipPath] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (native) return;
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const d = getSquirclePath({
          width: rect.width,
          height: rect.height,
          cornerRadius: radius,
          cornerSmoothing: smoothing,
        });
        setClipPath(`path("${d}")`);
      }
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [native, radius, smoothing]);

  const mergedStyle: CSSProperties = {
    borderRadius: `${radius}px`,
    ...(native
      ? ({ cornerShape: 'squircle' } as CSSProperties)
      : clipPath
        ? { clipPath }
        : {}),
    ...style,
  };

  return (
    <div ref={ref} className={className} style={mergedStyle} {...rest}>
      {children}
    </div>
  );
}
