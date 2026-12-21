import path from 'node:path';
import os from 'node:os';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.ts';
import { SettingsStore } from './store.ts';

function dirs() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tailgrain-'));
  const data = path.join(root, 'data');
  const logs = path.join(root, 'logs');
  mkdirSync(data);
  mkdirSync(path.join(logs, 'nginx'), { recursive: true });
  mkdirSync(path.join(logs, 'shop'));
  return { root, data, logs, file: path.join(data, 'settings.json') };
}
const open = (d: ReturnType<typeof dirs>, env = {}) =>
  new SettingsStore({ dataDir: d.data, logsDir: d.logs, env: loadConfig(env).env, pollMs: 0 });

describe('settings store', () => {
  it('computes default sources until something is saved', () => {
    const d = dirs();
    const store = open(d);
    expect(store.get().sources.map((s) => s.name)).toEqual(['nginx', 'shop']);
    writeFileSync(path.join(d.logs, 'x.log'), '');
    expect(store.get().sources.map((s) => s.root)).toEqual([d.logs]);
  });

  it('lets env win, locks it and never writes it', () => {
    const d = dirs();
    writeFileSync(d.file, JSON.stringify({ general: { timezone: 'Europe/Berlin' } }));
    const store = open(d, { TAILGRAIN_TIMEZONE: 'Asia/Tokyo', TAILGRAIN_MAX_FILES: '5' });
    const current = store.response();
    expect(current.settings.general.timezone).toBe('Asia/Tokyo');
    expect(current.locked).toEqual({ 'general.timezone': 'TAILGRAIN_TIMEZONE', 'limits.max_files': 'TAILGRAIN_MAX_FILES' });
    store.save(current.settings, current.revision);
    const written = JSON.parse(readFileSync(d.file, 'utf8'));
    expect(written.general.timezone).toBe('Europe/Berlin');
    expect(written.limits.max_files).toBeUndefined();
    expect(() => loadConfig({ TAILGRAIN_SEARCH_TIMEOUT: 'soon' })).toThrow('TAILGRAIN_SEARCH_TIMEOUT');
  });

  it('keeps the last valid state for a damaged file and names the line', () => {
    const d = dirs();
    const first = open(d);
    first.save({ link_fields: ['abc'] }, 'none');
    const broken = '{\n  "version": 1,\n  oops\n}';
    writeFileSync(d.file, broken);
    for (const store of [first, open(d)]) {
      expect(store.get().link_fields).toEqual(['abc']);
      expect(store.warnings()[0]).toMatchObject({ code: 'SETTINGS_INVALID' });
      expect(store.warnings()[0]!.detail).toContain('Line 3');
    }
    expect(readFileSync(d.file, 'utf8')).toBe(broken);
  });

  it('reports unknown keys and rejects a newer version', () => {
    const d = dirs();
    writeFileSync(d.file, JSON.stringify({ nope: 1, general: { colour: 'x' } }));
    expect(open(d).warnings()).toEqual([{ code: 'SETTINGS_UNKNOWN_KEYS', detail: 'nope, general.colour' }]);
    writeFileSync(d.file, '{"version": 2}');
    const store = open(d);
    expect(store.warnings()[0]!.detail).toContain('Unsupported settings version 2');
    expect(store.response().readOnly).toBe(true);
    expect(() => store.save({}, store.response().revision)).toThrow('read-only');
  });

  it('detects concurrent changes and restores earlier states', () => {
    const d = dirs();
    const store = open(d);
    const one = store.save({ link_fields: ['one'] }, 'none');
    writeFileSync(d.file, JSON.stringify({ link_fields: ['hand'] }));
    expect(() => store.save({}, one.revision)).toThrow('changed in the meantime');
    expect(store.get().link_fields).toEqual(['hand']);
    for (let i = 0; i < 12; i++) store.save({ link_fields: [`n${i}`] }, store.response().revision);
    const history = store.history();
    expect(history).toHaveLength(10);
    store.restore(history[1]!.id, store.response().revision);
    expect(store.get().link_fields).toEqual(['n10']);
    expect(() => store.restore('../../x', 'none')).toThrow('No such state');
  });

  it('rejects source roots outside of the logs directory', () => {
    const d = dirs();
    const store = open(d);
    for (const root of [d.root, `${d.logs}/../data`, `${d.logs}-other`, 'relative']) {
      expect(() => store.save({ sources: [{ name: 'a', root }] }, 'none'), root).toThrow('not inside');
    }
  });

  it('reports a data directory which cannot be written', () => {
    const d = dirs();
    const blocked = path.join(d.root, 'blocked');
    writeFileSync(blocked, '');
    const store = new SettingsStore({ dataDir: blocked, logsDir: d.logs, pollMs: 0 });
    expect(() => store.save({}, store.response().revision)).toThrow('not writable');
  });

  it.skipIf(process.getuid?.() === 0)('detects a read-only file', () => {
    const d = dirs();
    writeFileSync(d.file, '{}');
    chmodSync(d.file, 0o444);
    expect(open(d).response().readOnly).toBe(true);
    chmodSync(d.file, 0o644);
  });
});
