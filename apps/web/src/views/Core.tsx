import { useEffect, useRef } from 'react';
import type { Entry } from '@tailgrain/shared';
import { ringPosition } from '../lib/rings';
import { formatTime } from '../lib/time';

/** Core sample of the loaded entries: every entry is a ring at its place in
 *  time. Mouse shortcut only; the list next to it carries the same content. */
export function Core({ entries, selected, zone }: { entries: Entry[]; selected: Entry | null; zone: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    let frame = 0;

    /** Entry under a viewport height, looking into the message column. */
    const entryAt = (y: number) => {
      const box = document.querySelector('.results')?.getBoundingClientRect();
      if (!box) return undefined;
      const row = document.elementFromPoint(box.left + 24, y)?.closest<HTMLElement>('[data-ref]');
      return entries.find((e) => e.ref === row?.dataset.ref);
    };

    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      ctx.scale(scale, scale);
      if (!entries.length) return;
      const style = getComputedStyle(canvas);
      const color = (name: string) => style.getPropertyValue(name).trim();
      const at = ringPosition(entries, height, 10);

      const box = canvas.getBoundingClientRect();
      const top = entryAt(Math.max(box.top, 0) + 40);
      const bottom = entryAt(Math.min(box.bottom, window.innerHeight) - 8) ?? entries.at(-1);
      if (top && bottom) {
        const a = at(top);
        ctx.fillStyle = color('--core-window');
        ctx.fillRect(0, a - 5, width, Math.max(10, at(bottom) - a + 10));
      }

      const ring = (e: Entry, stroke: string, line: number, alpha: number) => {
        const y = at(e);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = line;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.moveTo(5, y + 2.5);
        ctx.quadraticCurveTo(width / 2, y - 3.5, width - 5, y + 2.5);
        ctx.stroke();
      };
      const loud = (e: Entry) => e.level === 'error' || e.level === 'fatal';
      for (const e of entries) if (!loud(e)) ring(e, color(e.level === 'warn' ? '--level-warn' : '--core-ring'), 1, 0.5);
      for (const e of entries) if (loud(e)) ring(e, color('--level-error'), 1.5, 0.85);
      if (selected && entries.some((e) => e.ref === selected.ref)) ring(selected, color('--resin'), 4, 1);
      ctx.globalAlpha = 1;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    };

    const nearest = (event: MouseEvent) => {
      const box = canvas.getBoundingClientRect();
      const at = ringPosition(entries, box.height, 10);
      const y = event.clientY - box.top;
      return entries.reduce<Entry | null>((best, e) => (!best || Math.abs(at(e) - y) < Math.abs(at(best) - y) ? e : best), null);
    };
    const onMove = (event: MouseEvent) => {
      const e = nearest(event);
      canvas.title = e ? formatTime(e.time, zone) : '';
    };
    const onClick = (event: MouseEvent) => {
      const e = nearest(event);
      const row = e && document.querySelector<HTMLElement>(`[data-ref="${CSS.escape(e.ref)}"]`);
      row?.scrollIntoView({ block: 'center' });
      row?.focus({ preventScroll: true });
    };

    schedule();
    const resize = new ResizeObserver(schedule);
    resize.observe(canvas);
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const dark = matchMedia('(prefers-color-scheme: dark)');
    dark.addEventListener('change', schedule);
    window.addEventListener('scroll', schedule, { passive: true });
    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('click', onClick);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      theme.disconnect();
      dark.removeEventListener('change', schedule);
      window.removeEventListener('scroll', schedule);
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('click', onClick);
    };
  }, [entries, selected, zone]);

  return <canvas ref={ref} className="core" aria-hidden="true" />;
}
