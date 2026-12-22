// List of named items with one editor below, shared by several tabs.
import { useState, type ReactNode } from 'react';
import { t } from '../../i18n';
import { Notice } from '../../components/ui';
import { IconPlus } from '../../components/icons';
import { freeName, lockOf, removeAt, replaceAt } from './common';

export function Master<T extends { name: string }>({ items, onChange, create, addLabel, emptyText, initial, locked, path, children }: {
  items: T[];
  onChange: (items: T[]) => void;
  create: (name: string) => T;
  addLabel: string;
  emptyText?: string;
  initial?: string | null;
  locked: Record<string, string>;
  path: string;
  children: (item: T, set: (next: T) => void) => ReactNode;
}) {
  const [index, setIndex] = useState(() => Math.max(0, items.findIndex((x) => x.name === initial)));
  const at = items[index] ? index : 0;
  const item = items[at];
  const lock = lockOf(locked, path);
  const duplicate = !!item && items.some((x, i) => i !== at && x.name === item.name);
  return (
    <fieldset className="stack plain" disabled={!!lock}>
      {lock && <Notice>{t('set.locked', { variable: lock })}</Notice>}
      <div className="item-tabs">
        {items.map((x, i) => (
          <button key={i} type="button" className={`btn ${i === at ? 'btn-accent' : ''}`} aria-pressed={i === at} onClick={() => setIndex(i)}>{x.name || '…'}</button>
        ))}
        <button type="button" className="btn" onClick={() => { onChange([...items, create(freeName(items, 'new'))]); setIndex(items.length); }}><IconPlus /> {addLabel}</button>
      </div>
      {!item && emptyText && <p className="muted">{emptyText}</p>}
      {item && (
        <section className="panel stack" key={`${at}/${items.length}`}>
          <label className="field">
            {t('common.name')}
            <input type="text" maxLength={64} required aria-invalid={!item.name.trim() || duplicate} value={item.name}
              onChange={(e) => onChange(replaceAt(items, at, { ...item, name: e.target.value }))} />
          </label>
          {children(item, (next) => onChange(replaceAt(items, at, next)))}
          <button type="button" className="btn btn-danger" onClick={() => { onChange(removeAt(items, at)); setIndex(0); }}>{t('common.remove')}</button>
        </section>
      )}
    </fieldset>
  );
}
