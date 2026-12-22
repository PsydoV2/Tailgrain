import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { t } from '../i18n';
import { copyText } from '../lib/clipboard';
import { errorText } from '../lib/error-text';
import { IconCopy, IconCheck } from './icons';
import { Popover } from './Popover';

export function Field({ label, help, children }: { label: string; help?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {help && <span className="subtle">{help}</span>}
    </div>
  );
}

export function Check({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warning' | 'danger'; children: ReactNode }) {
  return <div className={`notice notice-${tone}`} role={tone === 'danger' ? 'alert' : undefined}>{children}</div>;
}

export function ErrorNotice({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <Notice tone="danger">
      <span>{errorText(error)}</span>
      {onRetry && <button type="button" className="btn" onClick={onRetry}>{t('common.retry')}</button>}
    </Notice>
  );
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-small" onClick={() => void copyText(text).then(() => setDone(true))}>
      {done ? <IconCheck /> : <IconCopy />} {done ? t('common.copied') : (label ?? t('common.copy'))}
    </button>
  );
}

export function useDebounced<T>(value: T, ms = 500): T {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setOut(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return out;
}

/** Text input which reports on blur or Enter, so typing does not start work. */
export function CommitInput({ value, onCommit, ...rest }: { value: string; onCommit: (v: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    if (text !== value) onCommit(text);
  };
  return (
    <input type="text" {...rest} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()} />
  );
}

/** Editor for a list of strings, one per line. Empty lines are dropped. */
export function Lines({ id, value, onChange, disabled, rows = 3 }: { id?: string; value: string[]; onChange: (v: string[]) => void; disabled?: boolean; rows?: number }) {
  const [text, setText] = useState(value.join('\n'));
  const clean = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
  const outside = value.join('\n');
  useEffect(() => {
    setText((old) => (clean(old).join('\n') === outside ? old : outside));
  }, [outside]);
  return (
    <textarea id={id} rows={rows} className="mono" disabled={disabled} spellCheck={false} value={text}
      onChange={(e) => { setText(e.target.value); onChange(clean(e.target.value)); }} />
  );
}

/** Comma separated list; `keepEmpty` for delimiter columns where '' means skip. */
export function CsvInput({ id, value, onChange, keepEmpty }: { id?: string; value: string[]; onChange: (v: string[]) => void; keepEmpty?: boolean }) {
  const parse = (s: string) => {
    const items = s.split(',').map((x) => x.trim());
    return keepEmpty ? items : items.filter(Boolean);
  };
  const [text, setText] = useState(value.join(', '));
  const outside = JSON.stringify(value);
  useEffect(() => {
    setText((old) => (JSON.stringify(parse(old)) === outside ? old : (JSON.parse(outside) as string[]).join(', ')));
  }, [outside]);
  return <input id={id} type="text" value={text} onChange={(e) => { setText(e.target.value); onChange(parse(e.target.value)); }} />;
}

/** Popover with checkboxes; stays open so that several can be ticked. */
export function MultiSelect({ label, options, selected, onChange, render }: { label: string; options: string[]; selected: string[]; onChange: (v: string[]) => void; render?: (option: string) => ReactNode }) {
  const [search, setSearch] = useState('');
  const all = [...new Set([...options, ...selected])];
  const shown = all.filter((o) => o.toLowerCase().includes(search.toLowerCase()));
  return (
    <Popover label={label} count={selected.length}>
      {() => (
        <>
          {all.length > 8 && <input type="text" aria-label={t('common.filterList')} placeholder={t('common.filterList')} value={search} onChange={(e) => setSearch(e.target.value)} />}
          {shown.length === 0 && <span className="subtle">{t('common.none')}</span>}
          {shown.map((o) => (
            <Check key={o} label={render ? render(o) : o} checked={selected.includes(o)}
              onChange={(on) => onChange(on ? [...selected, o] : selected.filter((x) => x !== o))} />
          ))}
        </>
      )}
    </Popover>
  );
}
