import { useEffect, useRef, type RefObject } from 'react';

/**
 * 模态框无障碍辅助：Esc 关闭、焦点圈定（Tab 循环）、打开时聚焦首个可聚焦元素、关闭时归还焦点。
 * 用法： const ref = useModalA11y<HTMLDivElement>(open, onClose);
 *        return open ? <div ref={ref} role="dialog" aria-modal="true" ...>…</div> : null;
 */
export function useModalA11y<T extends HTMLElement>(
  open: boolean,
  onClose?: () => void,
): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const el = ref.current;
    if (!el) return;
    const prevActive = document.activeElement as HTMLElement | null;
    const getFocusable = () =>
      Array.from(
        el.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((n) => n.offsetParent !== null || n === document.activeElement);

    if (!el.contains(document.activeElement)) {
      const first = getFocusable()[0];
      if (first) first.focus();
      else {
        el.tabIndex = -1;
        el.focus();
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const close = onCloseRef.current;
      if (e.key === 'Escape' && close) {
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = getFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !el.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !el.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      prevActive?.focus?.();
    };
  }, [open]);

  return ref;
}
