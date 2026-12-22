import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { IconChevronDown } from './icons';

/** Button with a floating panel. Closes on Escape, outside clicks and when focus leaves. */
export function Popover({ label, count = 0, className = '', children }: {
  label: ReactNode;
  /** Number of active choices; more than none marks the button. */
  count?: number;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [end, setEnd] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open || !panel.current) return setEnd(false);
    setEnd(panel.current.getBoundingClientRect().right > document.documentElement.clientWidth - 8);
    panel.current.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    // Capture phase, so that an enclosing dialog or panel does not close as well.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <div className="pop" ref={root} onBlur={(e) => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }}>
      <button type="button" ref={trigger} className={`pop-trigger ${count ? 'is-active' : ''} ${className}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}{count > 0 && <span className="count">{count}</span>}<IconChevronDown className="select-chevron" />
      </button>
      {open && <div className={`pop-panel ${end ? 'is-end' : ''}`} ref={panel}>{children(close)}</div>}
    </div>
  );
}
