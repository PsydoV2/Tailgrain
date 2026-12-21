import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { settingsSchema } from '@tailgrain/shared';
import { describe, expect, it } from 'vitest';
import type { ParsedLine } from '../contracts.ts';
import { createFormatRegistry } from './index.ts';

const root = fileURLToPath(new URL('../../../../examples/', import.meta.url));
const read = (path: string) => readFileSync(root + path, 'utf8');
const names = readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(`${root}${d.name}/expected.json`))
  .map((d) => d.name);

interface Expected {
  format: string;
  entries: { time: string | null; level: string | null; message: string; fields: Record<string, unknown> }[];
}

describe('examples', () => {
  it('covers the documented set', () => {
    expect(names.sort()).toEqual(['daily-folders', 'docker', 'laravel', 'nginx', 'node-pino', 'spring-boot', 'syslog']);
  });

  it.each(names)('%s', (name) => {
    const settings = settingsSchema.parse(JSON.parse(read(`${name}/settings.json`)));
    const registry = createFormatRegistry(settings.formats);
    const expected = JSON.parse(read(`${name}/expected.json`)) as Record<string, Expected>;
    for (const [file, want] of Object.entries(expected)) {
      const lines = read(`${name}/logs/${file}`).split(/\r?\n/).filter(Boolean);
      const ctx = { timezone: settings.general.timezone, referenceTime: Date.UTC(2026, 11, 21, 12), headerLines: [] };
      const detected = registry.detect(lines, ctx).format;
      expect(detected, file).toBe(want.format);
      const parser = registry.create(detected, ctx);
      const entries = lines.map((l) => parser.parse(l)).filter((e): e is ParsedLine => e !== null);
      expect(entries.length, file).toBeGreaterThanOrEqual(want.entries.length);
      want.entries.forEach((w, i) => {
        const e = entries[i]!;
        expect({ ...e, time: e.time === null ? null : new Date(e.time).toISOString() }, file).toMatchObject(w);
      });
    }
  });
});
