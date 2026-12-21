import type { FieldFilter } from '@tailgrain/shared';

const PATTERN = /^\s*([^\s=<>!~]+)\s*(!=|>=|<=|=|>|<|~)(.*)$/s;

/** Parses `status>=500`, `method=POST`, `msg~"two words"`; null if it is no filter. */
export function parseFieldFilter(input: string): FieldFilter | null {
  const match = PATTERN.exec(input);
  if (!match) return null;
  const [, field, op, rest] = match;
  let value = rest!.trim();
  if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
  if (field!.length > 128 || value.length > 1024) return null;
  return { field: field!, op: op as FieldFilter['op'], value };
}

export const formatFieldFilter = (f: FieldFilter): string => `${f.field}${f.op}${f.value}`;
