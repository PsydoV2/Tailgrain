/** Levels with a look of their own. REQUEST is no standard level, but common in access logs. */
const STYLED = ['trace', 'debug', 'info', 'request', 'warn', 'error', 'fatal'];

export function levelClass(level: string | null): string {
  const name = level?.toLowerCase();
  return `level level-${!name ? 'none' : STYLED.includes(name) ? name : 'other'}`;
}
