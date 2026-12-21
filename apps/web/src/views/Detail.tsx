import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Entry, EntryResponse, FieldFilter } from '@tailgrain/shared';
import { api } from '../lib/api';
import { formatTime } from '../lib/time';
import { useFocusTrap } from '../lib/use-focus-trap';
import { t } from '../i18n';
import { CopyButton, ErrorNotice } from '../components/ui';
import { LoadingState } from '../components/LoadingState';
import { IconX } from '../components/icons';
import { Highlighted, levelClass } from './Results';

interface Props {
  entry: Entry;
  zone: string;
  linkFields: string[];
  terms: string[];
  caseSensitive: boolean;
  onClose: () => void;
  onFilter: (f: FieldFilter) => void;
  onLabel: (label: string, value: string) => void;
  onRelated: (field: string, value: string) => void;
}

export function Detail({ entry, zone, linkFields, terms, caseSensitive, onClose, onFilter, onLabel, onRelated }: Props) {
  const [context, setContext] = useState(0);
  const ref = useFocusTrap<HTMLElement>();
  const full = useQuery({
    queryKey: ['entry', entry.ref, context],
    queryFn: () => api<EntryResponse>('/api/entry', { ref: entry.ref, context }),
    placeholderData: (old) => old,
  });
  const data = full.data;
  const shown = data?.entry ?? entry;
  // Link fields first: they are the usual way to follow a request.
  const fields = Object.entries(shown.fields).sort(([a], [b]) => Number(linkFields.includes(b)) - Number(linkFields.includes(a)));

  return (
    <aside className="detail" ref={ref} aria-label={t('detail.title')}>
      <div className="detail-head">
        <span className={levelClass(shown.level)}>{shown.level?.toUpperCase() ?? '–'}</span>
        <span className="mono">{formatTime(shown.time, zone)}{shown.timeEstimated && ` (${t('results.estimated')})`}</span>
        <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={onClose}><IconX /></button>
      </div>
      {full.error && <ErrorNotice error={full.error} onRetry={() => void full.refetch()} />}

      <h3>{t('detail.raw')}</h3>
      {data ? (
        <>
          <pre className="raw"><Highlighted text={data.entry.raw} terms={terms} caseSensitive={caseSensitive} /></pre>
          <div className="filters-row">
            <CopyButton text={data.entry.raw} />
            {data.entry.truncated && <span className="subtle">({t('results.truncated')})</span>}
          </div>
        </>
      ) : (!full.error && <LoadingState />)}

      {fields.length > 0 && <h3>{t('detail.fields')}</h3>}
      <dl className="pairs">
        {fields.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd className="mono">{String(value)}</dd>
            <dd className="actions">
              <button type="button" className="btn btn-small" onClick={() => onFilter({ field: name, op: '=', value: String(value) })}>{t('detail.filterBy')}</button>
              <button type="button" className="btn btn-small" onClick={() => onFilter({ field: name, op: '!=', value: String(value) })}>{t('detail.exclude')}</button>
              {value !== null && String(value) !== '' && (
                <button type="button" className={`btn btn-small ${linkFields.includes(name) ? 'btn-accent' : ''}`} onClick={() => onRelated(name, String(value))}>{t('detail.related')}</button>
              )}
            </dd>
          </div>
        ))}
      </dl>

      {Object.keys(shown.labels).length > 0 && <h3>{t('detail.labels')}</h3>}
      <dl className="pairs">
        {Object.entries(shown.labels).map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd className="mono">{value}</dd>
            <dd className="actions"><button type="button" className="btn btn-small" onClick={() => onLabel(name, value)}>{t('detail.filterBy')}</button></dd>
          </div>
        ))}
      </dl>

      <h3>{t('detail.path')}</h3>
      <p className="mono">{shown.source} / {shown.file} <CopyButton text={shown.file} /></p>

      {context === 0 ? (
        <button type="button" className="btn" onClick={() => setContext(20)}>{t('detail.context')}</button>
      ) : data && (
        <ol className="context">
          {[...data.before, data.entry, ...data.after].map((e) => (
            <li key={e.ref} className={e === data.entry ? 'is-selected' : ''}>
              <span className="subtle">{formatTime(e.time, zone)}</span> <span className={levelClass(e.level)}>{e.level?.toUpperCase()}</span> {e.message}
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
