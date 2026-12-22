import { useState, type ComponentType, type SVGProps } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Entry, EntryResponse, FieldFilter } from '@tailgrain/shared';
import { api } from '../lib/api';
import { levelClass } from '../lib/level';
import { formatTime } from '../lib/time';
import { useFocusTrap } from '../lib/use-focus-trap';
import { t } from '../i18n';
import { CopyButton, ErrorNotice } from '../components/ui';
import { IconChevronDown, IconChevronUp, IconFilter, IconLink, IconMinus, IconX } from '../components/icons';
import { Highlighted } from './Results';

interface Props {
  entry: Entry;
  zone: string;
  linkFields: string[];
  terms: string[];
  caseSensitive: boolean;
  onClose: () => void;
  onStep: (by: 1 | -1) => void;
  position: { first: boolean; last: boolean };
  onFilter: (f: FieldFilter) => void;
  onLabel: (label: string, value: string) => void;
  onRelated: (field: string, value: string) => void;
}

function Action({ icon: Icon, label, name, onClick }: { icon: ComponentType<SVGProps<SVGSVGElement>>; label: string; name: string; onClick: () => void }) {
  return <button type="button" className="icon-btn" title={label} aria-label={`${label}: ${name}`} onClick={onClick}><Icon /></button>;
}

export function Detail({ entry, zone, linkFields, terms, caseSensitive, onClose, onStep, position, onFilter, onLabel, onRelated }: Props) {
  // Bound to the entry, so that stepping to the next one starts without surroundings.
  const [around, setAround] = useState('');
  const context = around === entry.ref ? 20 : 0;
  const ref = useFocusTrap<HTMLElement>();
  const full = useQuery({
    queryKey: ['entry', entry.ref, context],
    queryFn: () => api<EntryResponse>('/api/entry', { ref: entry.ref, context }),
    placeholderData: (old) => (old?.entry.ref === entry.ref ? old : undefined),
  });
  const data = full.data;
  const shown = data?.entry ?? entry;
  // Link fields first: they are the usual way to follow a request.
  const fields = Object.entries(shown.fields).sort(([a], [b]) => Number(linkFields.includes(b)) - Number(linkFields.includes(a)));

  return (
    <aside className="detail" ref={ref} aria-label={t('detail.title')}>
      <div className="detail-head">
        <button type="button" className="icon-btn" aria-label={t('detail.previous')} title={`${t('detail.previous')} (K)`} disabled={position.first} onClick={() => onStep(-1)}><IconChevronUp /></button>
        <button type="button" className="icon-btn" aria-label={t('detail.next')} title={`${t('detail.next')} (J)`} disabled={position.last} onClick={() => onStep(1)}><IconChevronDown /></button>
        <button type="button" className="icon-btn detail-close" aria-label={t('common.close')} title={`${t('common.close')} (Esc)`} onClick={onClose}><IconX /></button>
      </div>
      <div className="detail-meta">
        <span className={levelClass(shown.level)}>{shown.level?.toUpperCase() ?? '–'}</span>
        <span className="mono">{formatTime(shown.time, zone)}{shown.timeEstimated && ` (${t('results.estimated')})`}</span>
        <span className="subtle">{shown.source}</span>
      </div>
      {full.error && <ErrorNotice error={full.error} onRetry={() => void full.refetch()} />}

      <h3>{t('detail.raw')}</h3>
      <pre className="raw"><Highlighted text={data?.entry.raw ?? entry.message} terms={terms} caseSensitive={caseSensitive} /></pre>
      {data && (
        <div className="filters-row">
          <CopyButton text={data.entry.raw} />
          {data.entry.truncated && <span className="subtle">({t('results.truncated')})</span>}
        </div>
      )}

      {fields.length > 0 && <h3>{t('detail.fields')}</h3>}
      <dl className="pairs">
        {fields.map(([name, raw]) => {
          const value = String(raw);
          const linkable = raw !== null && value !== '';
          return (
            <div key={name}>
              <dt>{name}</dt>
              <dd className="mono">
                {linkable && linkFields.includes(name)
                  ? <button type="button" className="btn-link" title={t('detail.related')} onClick={() => onRelated(name, value)}>{value}</button>
                  : value}
              </dd>
              <dd className="actions">
                <Action icon={IconFilter} label={t('detail.filterBy')} name={name} onClick={() => onFilter({ field: name, op: '=', value })} />
                <Action icon={IconMinus} label={t('detail.exclude')} name={name} onClick={() => onFilter({ field: name, op: '!=', value })} />
                {linkable && <Action icon={IconLink} label={t('detail.related')} name={name} onClick={() => onRelated(name, value)} />}
              </dd>
            </div>
          );
        })}
      </dl>

      {Object.keys(shown.labels).length > 0 && <h3>{t('detail.labels')}</h3>}
      <dl className="pairs">
        {Object.entries(shown.labels).map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd className="mono">{value}</dd>
            <dd className="actions"><Action icon={IconFilter} label={t('detail.filterBy')} name={name} onClick={() => onLabel(name, value)} /></dd>
          </div>
        ))}
      </dl>

      <h3>{t('detail.path')}</h3>
      <div className="file-path"><span className="mono">{shown.file}</span><CopyButton text={shown.file} /></div>

      {context === 0 ? (
        <button type="button" className="btn" onClick={() => setAround(entry.ref)}>{t('detail.context')}</button>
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
