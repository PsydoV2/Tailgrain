/** What scrolls the list: its own pane, or the whole page on small screens. */
export function listScroller(): HTMLElement {
  const pane = document.querySelector<HTMLElement>('.logs-main');
  return pane && getComputedStyle(pane).overflowY === 'scroll' ? pane : document.documentElement;
}

/** Visible part of the list in viewport coordinates, without scrollbars. */
export function listView(): { left: number; top: number; bottom: number } {
  const el = listScroller();
  if (el === document.documentElement) return { left: 0, top: 0, bottom: window.innerHeight };
  const box = el.getBoundingClientRect();
  return { left: box.left, top: box.top, bottom: box.top + el.clientHeight };
}
