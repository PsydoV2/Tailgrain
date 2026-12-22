import { memo, useMemo } from 'react';
import type { Entry } from '@tailgrain/shared';
import { splitHighlights } from '../lib/highlight';
import { columnTracks } from '../lib/columns';
import { levelClass } from '../lib/level';
import { formatTime } from '../lib/time';
import { t } from '../i18n';

export function Highlighted({ text, terms, caseSensitive }: { text: string; terms: string[]; caseSensitive: boolean }) {
  if (!terms.length) return text;
  return splitHighlights(text, terms, caseSensitive).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text));
}

interface RowProps {
  entry: Entry;
  zone: string;
  columns: string[];
  template: string;
  terms: string[];
  caseSensitive: boolean;
  selected: boolean;
  onOpen: (entry: Entry) => void;
}

const Row = memo(function Row({ entry, zone, columns, template, terms, caseSensitive, selected, onOpen }: RowProps) {
  const [date, time] = formatTime(entry.time, zone).split(' ');
  return (
    <li>
      <button type="button" className={`row ${selected ? 'is-selected' : ''}`} style={{ gridTemplateColumns: template }} data-ref={entry.ref}
        aria-current={selected || undefined} onClick={() => onOpen(entry)}>
        <span className="cell-time" title={entry.timeEstimated ? t('results.estimated') : undefined}>
          {entry.timeEstimated && <><span aria-hidden="true">~ </span><span className="sr-only">{t('results.estimated')} </span></>}
          <span className="cell-date">{date}</span> {time}
        </span>
        <span className={levelClass(entry.level)}>{entry.level?.toUpperCase() ?? '–'}</span>
        <span className="cell-source" title={entry.file}>{entry.source}</span>
        {columns.map((c) => <span key={c} className="cell-field" title={`${c}: ${String(entry.fields[c] ?? '')}`}>{String(entry.fields[c] ?? '')}</span>)}
        <span className="cell-message">
          <Highlighted text={entry.message} terms={terms} caseSensitive={caseSensitive} />
          {entry.truncated && <span className="subtle"> ({t('results.truncated')})</span>}
        </span>
      </button>
    </li>
  );
});

type ResultsProps = Omit<RowProps, 'entry' | 'template' | 'selected'> & { entries: Entry[]; selected: string | null; /** Off: messages stay on their line and the list scrolls sideways. */ wrap: boolean };

export function Results({ entries, columns, selected, wrap, ...rest }: ResultsProps) {
  const { template, minWidth } = useMemo(() => columnTracks(entries, columns, wrap), [entries, columns, wrap]);
  return (
    <div className={`results ${wrap ? '' : 'is-nowrap'}`} style={{ minWidth }}>
      <div className="row row-head" style={{ gridTemplateColumns: template }} aria-hidden="true">
        <span className="cell-time">{t('results.time')}</span><span>{t('results.level')}</span><span>{t('results.source')}</span>
        {columns.map((c) => <span key={c} title={c}>{c}</span>)}
        <span>{t('results.message')}</span>
      </div>
      <ul aria-label={t('results.label')}>
        {entries.map((e) => <Row key={e.ref} {...rest} entry={e} columns={columns} template={template} selected={selected === e.ref} />)}
      </ul>
    </div>
  );
}
