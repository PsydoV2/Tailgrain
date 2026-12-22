/** Two letters that stand for a name where only an icon fits. */
export function monogram(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters = words.length > 1 ? words.slice(0, 2).map((w) => [...w][0]) : [...(words[0] ?? name.trim())].slice(0, 2);
  const [first = '', second = ''] = letters;
  return first.toUpperCase() + (words.length > 1 ? second.toUpperCase() : second);
}
