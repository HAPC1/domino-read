import { memo, type ReactNode, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

interface VirtualScrollParagraphsProps {
  scrollElementRef: RefObject<HTMLDivElement | null>;
  count: number;
  renderItem: (index: number) => ReactNode;
  estimateSize?: number;
}

/**
 * Virtualizes long chapters (> 120 paragraphs) in vertical scroll mode using
 * `@tanstack/react-virtual` (MIT) with dynamic height measurement so 50k-word
 * chapters stay at 60fps on iPhone Safari without DOM bloat.
 */
export const VirtualScrollParagraphs = memo(function VirtualScrollParagraphs({
  scrollElementRef,
  count,
  renderItem,
  estimateSize = 92,
}: VirtualScrollParagraphsProps) {
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollElementRef.current,
    estimateSize: () => estimateSize,
    overscan: 10,
  });

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div
      style={{
        height: `${virtualizer.getTotalSize()}px`,
        width: '100%',
        position: 'relative',
      }}
    >
      {virtualItems.map((vItem) => (
        <div
          key={vItem.key}
          data-index={vItem.index}
          ref={virtualizer.measureElement}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            transform: `translate3d(0, ${vItem.start}px, 0)`,
          }}
        >
          {renderItem(vItem.index)}
        </div>
      ))}
    </div>
  );
});
