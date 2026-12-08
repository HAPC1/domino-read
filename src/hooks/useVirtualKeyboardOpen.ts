import { useEffect, useState } from 'react';

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * Detects when an iOS / iPadOS / Android soft keyboard is open via VisualViewport
 * height delta + focused editable element heuristics so fixed bottom chrome
 * (Dynamic Island, floating pills) smoothly tucks away instead of crowding inputs.
 */
export function useVirtualKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const vv = window.visualViewport;
    const isCoarsePointer =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    const evaluate = () => {
      const focusedEditable = isEditableElement(document.activeElement);
      if (vv) {
        const isPinchZoomed = Math.abs((vv.scale || 1) - 1) >= 0.05;
        const heightDelta = window.innerHeight - vv.height;
        if (!isPinchZoomed && heightDelta > 135) {
          setOpen(true);
          return;
        }
      }
      // On touch devices (iPhone/iPad), focusing an input/textarea should proactively tuck fixed bottom chrome
      setOpen(isCoarsePointer && focusedEditable);
    };

    evaluate();
    vv?.addEventListener('resize', evaluate);
    window.addEventListener('focusin', evaluate);
    window.addEventListener('focusout', evaluate);

    return () => {
      vv?.removeEventListener('resize', evaluate);
      window.removeEventListener('focusin', evaluate);
      window.removeEventListener('focusout', evaluate);
    };
  }, []);

  return open;
}
