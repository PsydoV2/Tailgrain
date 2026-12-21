import type { Settings, SourcesResponse } from '@tailgrain/shared';

export interface TabProps {
  draft: Settings;
  change: (next: Settings) => void;
  locked: Record<string, string>;
  sources: SourcesResponse | undefined;
  query: URLSearchParams;
}

/** Variable name if the path or one of its parents is fixed by the environment. */
export function lockOf(locked: Record<string, string>, path: string): string | undefined {
  const parts = path.split('.');
  for (let i = parts.length; i > 0; i--) {
    const hit = locked[parts.slice(0, i).join('.')];
    if (hit) return hit;
  }
  return undefined;
}

export const replaceAt = <T>(list: T[], index: number, item: T): T[] => list.map((x, i) => (i === index ? item : x));
export const removeAt = <T>(list: T[], index: number): T[] => list.filter((_, i) => i !== index);

export function freeName(list: { name: string }[], base: string): string {
  let name = base;
  for (let n = 2; list.some((x) => x.name === name); n++) name = `${base}-${n}`;
  return name;
}
