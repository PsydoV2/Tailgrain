// logrotate and date suffixes, optionally compressed: .1, .2.gz, -20260101, .2026-01-01.gz
const SUFFIX = /^(.+?)(?:\.\d{1,4}|[-.]\d{8}|[-.]\d{4}-\d{2}-\d{2})?(?:\.gz)?$/s;

/** Display path without rotation suffix and `.gz` on its last segment. */
export function stripRotation(path: string): string {
  const slash = path.lastIndexOf('/') + 1;
  const name = path.slice(slash);
  return path.slice(0, slash) + (SUFFIX.exec(name)?.[1] ?? name);
}
