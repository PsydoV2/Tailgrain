const WORDS = new Map<string, string>();
for (const [level, words] of [
  ['trace', 'trace trc t verbose vrb finest finer trace1 trace2 trace3 trace4 trace5 trace6 trace7 trace8'],
  ['debug', 'debug dbg d fine'],
  ['info', 'info inf i information informational notice'],
  ['warn', 'warn warning wrn w'],
  ['error', 'error err e eror severe'],
  ['fatal', 'fatal ftl f critical crit c alert emerg emergency panic dpanic'],
] as const) {
  for (const word of words.split(' ')) WORDS.set(word, level);
}

// 0-7 are syslog severities, 10-60 Pino/Bunyan.
const NUMBERS = new Map<number, string>([
  [0, 'fatal'], [1, 'fatal'], [2, 'fatal'], [3, 'error'], [4, 'warn'], [5, 'info'], [6, 'info'], [7, 'debug'],
  [10, 'trace'], [20, 'debug'], [30, 'info'], [40, 'warn'], [50, 'error'], [60, 'fatal'],
]);

export function normalizeLevel(value: unknown): string | null {
  if (typeof value === 'number') return NUMBERS.get(value) ?? String(value);
  if (typeof value !== 'string') return null;
  const direct = WORDS.get(value);
  if (direct) return direct;
  const text = value.trim();
  if (!text) return null;
  const known = WORDS.get(text.toLowerCase());
  if (known) return known;
  if (/^\d{1,2}$/.test(text)) return NUMBERS.get(Number(text)) ?? text;
  return text.toUpperCase();
}
