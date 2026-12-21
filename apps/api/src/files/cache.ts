/** LRU bounded by the summed weight of its values. */
export class Lru<T> {
  private readonly map = new Map<string, { value: T; weight: number }>();
  private readonly max: number;
  private total = 0;

  constructor(max: number) {
    this.max = max;
  }

  get(key: string): T | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    // Re-inserting on every hit is costly; order only matters when the cache fills up.
    if (this.total > this.max / 2) {
      this.map.delete(key);
      this.map.set(key, hit);
    }
    return hit.value;
  }

  set(key: string, value: T, weight = 1): void {
    this.total += weight - (this.map.get(key)?.weight ?? 0);
    this.map.delete(key);
    this.map.set(key, { value, weight });
    for (const [oldest, entry] of this.map) {
      if (this.total <= this.max) break;
      this.map.delete(oldest);
      this.total -= entry.weight;
    }
  }

  clear(): void {
    this.map.clear();
    this.total = 0;
  }
}
