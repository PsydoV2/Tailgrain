import { useEffect, useRef, useState } from 'react';
import type { CustomFormat, Source } from '@tailgrain/shared';
import { buildRegex, isGroupName, segments, trimRange, type Mark, type Range } from '../../lib/format-builder';
import { t } from '../../i18n';
import { Check, CsvInput, Field } from '../../components/ui';
import { Select } from '../../components/Select';
import { newSource } from '../Auth';
import { Master } from './Master';
import { Preview, usePreview } from './Preview';
import { removeAt, replaceAt, type TabProps } from './common';

type Mode = 'delimiter' | 'mark' | 'regex';
const ANY_LINE = '^(?<message>.*)$';

export function FormatsTab({ draft, change, locked }: TabProps) {
  return (
    <Master items={draft.formats} addLabel={t('fmt.new')} emptyText={t('fmt.empty')} locked={locked} path="formats"
      create={(name): CustomFormat => ({ name, type: 'regex', regex: ANY_LINE, time_format: '', key_values: null, extract: [] })}
      onChange={(formats) => change({ ...draft, formats })}>
      {(format, set) => <FormatEditor format={format} set={set} draft={draft} />}
    </Master>
  );
}

function FormatEditor({ format, set, draft }: { format: CustomFormat; set: (f: CustomFormat) => void; draft: TabProps['draft'] }) {
  const [mode, setMode] = useState<Mode>(format.type === 'delimiter' ? 'delimiter' : 'mark');
  const [testName, setTestName] = useState(() => draft.sources.find((s) => s.format === format.name)?.name ?? draft.sources[0]?.name ?? '');
  const base = { name: format.name, time_format: format.time_format, key_values: format.key_values, extract: format.extract };
  const switchMode = (next: Mode) => {
    setMode(next);
    if (next === 'delimiter' && format.type !== 'delimiter') set({ ...base, type: 'delimiter', delimiter: '|', columns: ['time', 'level', 'message'] });
    if (next !== 'delimiter' && format.type !== 'regex') set({ ...base, type: 'regex', regex: ANY_LINE });
  };
  const source = draft.sources.find((s) => s.name === testName);
  const kv = format.key_values;

  return (
    <>
      <div className="filters-row" role="group" aria-label={t('fmt.level')}>
        {(['delimiter', 'mark', 'regex'] as const).map((m) => (
          <button key={m} type="button" className={`btn ${mode === m ? 'btn-accent' : ''}`} aria-pressed={mode === m} onClick={() => switchMode(m)}>{t(`fmt.${m}`)}</button>
        ))}
      </div>
      {draft.sources.length > 0 && (
        <Field label={t('fmt.testSource')}>
          {(id) => <Select id={id} value={testName} options={draft.sources.map((s) => ({ value: s.name, label: s.name }))} onChange={setTestName} />}
        </Field>
      )}
      {format.type === 'delimiter' ? (
        <div className="grid">
          <Field label={t('fmt.delimiter')}>{(id) => <input id={id} type="text" className="mono" maxLength={16} value={format.delimiter} onChange={(e) => set({ ...format, delimiter: e.target.value })} />}</Field>
          <Field label={t('fmt.columns')} help={t('fmt.columnsHelp')}>{(id) => <CsvInput id={id} keepEmpty value={format.columns} onChange={(columns) => set({ ...format, columns })} />}</Field>
        </div>
      ) : (
        <>
          {mode === 'mark' && <Marker source={source} onRegex={(regex) => set({ ...format, regex })} />}
          <Field label={t('fmt.regex')} help={t('fmt.regexHelp')}>
            {(id) => <textarea id={id} className="mono" rows={3} spellCheck={false} value={format.regex} onChange={(e) => set({ ...format, regex: e.target.value })} />}
          </Field>
        </>
      )}
      <Field label={t('fmt.timeFormat')}>{(id) => <input id={id} type="text" className="mono" value={format.time_format} onChange={(e) => set({ ...format, time_format: e.target.value })} />}</Field>
      <Check label={t('fmt.keyValues')} checked={!!kv} onChange={(on) => set({ ...format, key_values: on ? { separator: ' ', only_head: false } : null })} />
      {kv && (
        <div className="filters-row">
          <label className="inline">{t('fmt.separator')}<input type="text" className="mono narrow" maxLength={16} value={kv.separator} onChange={(e) => set({ ...format, key_values: { ...kv, separator: e.target.value } })} /></label>
          <Check label={t('fmt.onlyHead')} checked={kv.only_head} onChange={(only_head) => set({ ...format, key_values: { ...kv, only_head } })} />
        </div>
      )}
      <h3>{t('fmt.extract')}</h3>
      {format.extract.map((x, i) => (
        <div className="filters-row" key={i}>
          <input type="text" aria-label={t('fmt.field')} placeholder={t('fmt.field')} value={x.field} onChange={(e) => set({ ...format, extract: replaceAt(format.extract, i, { ...x, field: e.target.value }) })} />
          <input type="text" className="mono grow" aria-label={t('fmt.regex')} placeholder={t('fmt.regex')} value={x.regex} onChange={(e) => set({ ...format, extract: replaceAt(format.extract, i, { ...x, regex: e.target.value }) })} />
          <button type="button" className="btn" onClick={() => set({ ...format, extract: removeAt(format.extract, i) })}>{t('common.remove')}</button>
        </div>
      ))}
      <button type="button" className="btn" onClick={() => set({ ...format, extract: [...format.extract, { field: '', regex: '' }] })}>+ {t('common.add')}</button>
      {source && <FormatPreview source={{ ...source, format: format.name }} draft={draft} />}
    </>
  );
}

function FormatPreview({ source, draft }: { source: Source; draft: TabProps['draft'] }) {
  const preview = usePreview(source, draft.formats);
  return <Preview preview={preview} zone={draft.general.timezone} />;
}

/** Sample lines of a source, read as plain text. */
function Samples({ source, onPick }: { source: Source; onPick: (line: string) => void }) {
  const lines = usePreview({ ...source, format: 'text' }, []);
  return (
    <div className="samples">
      {lines.data?.lines.slice(0, 5).map((l, i) => <button key={i} type="button" className="mono" onClick={() => onPick(l.raw)}>{l.raw.slice(0, 200)}</button>)}
    </div>
  );
}

function Marker({ source, onRegex }: { source: Source | undefined; onRegex: (regex: string) => void }) {
  const [sample, setSample] = useState('');
  const [marks, setMarks] = useState<Mark[]>([]);
  const [own, setOwn] = useState('');
  // Kept here, because the browser drops the highlight once another field has the focus.
  const [selection, setSelection] = useState<Range | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // React's onSelect misses selections made with touch handles.
  useEffect(() => {
    const onChange = () => {
      const el = input.current;
      if (el && document.activeElement === el) setSelection(trimRange(el.value, { start: el.selectionStart, end: el.selectionEnd }));
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, []);

  const load = (line: string) => {
    setSample(line);
    setMarks([]);
    setSelection(null);
  };
  const apply = (next: Mark[]) => {
    setMarks(next);
    onRegex(next.length ? buildRegex(sample, next) : ANY_LINE);
  };
  const assign = (name: string) => {
    if (!selection || !isGroupName(name)) return;
    const { start, end } = selection;
    setSelection(null);
    apply([...marks.filter((m) => m.name !== name && (m.end <= start || m.start >= end)), { start, end, name }]);
  };

  const assignOwn = () => {
    if (!selection || !isGroupName(own)) return;
    assign(own);
    setOwn('');
  };

  return (
    <div className="stack">
      <Samples source={source ?? newSource('sample', '/logs')} onPick={load} />
      <Field label={t('fmt.sample')} help={t('fmt.sampleHelp')}>
        {(id) => (
          <div className="sample-line">
            <div className="mono" aria-hidden="true">
              {segments(sample, marks, selection).map((s, i) => <span key={i} className={`${s.mark ? 'is-marked' : ''} ${s.selected ? 'is-picked' : ''}`}>{s.text}</span>)}{'\u200b'}
            </div>
            <textarea id={id} ref={input} rows={1} className="mono" spellCheck={false} value={sample}
              onChange={(e) => load(e.target.value.replace(/[\r\n]+/g, ''))} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} />
          </div>
        )}
      </Field>
      <div className="filters-row">
        <span>{t('fmt.assign')}</span>
        {['time', 'level', 'message', 'id'].map((n) => <button key={n} type="button" className="btn btn-small" disabled={!selection} onClick={() => assign(n)}>{n}</button>)}
        <input type="text" className="narrow" aria-label={t('fmt.own')} placeholder={t('fmt.own')} value={own} onChange={(e) => setOwn(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && assignOwn()} />
        <button type="button" className="btn btn-small" disabled={!selection || !isGroupName(own)} onClick={assignOwn}>{t('fmt.assignOwn')}</button>
      </div>
      <ul className="chips">
        {marks.map((m) => (
          <li key={m.name}>
            <span><strong>{m.name}</strong> <span className="mono">{sample.slice(m.start, m.end)}</span></span>
            <button type="button" aria-label={`${t('common.remove')}: ${m.name}`} onClick={() => apply(marks.filter((x) => x !== m))}>×</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
