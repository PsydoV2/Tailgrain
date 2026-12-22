import { useQuery } from '@tanstack/react-query';
import type { MetaResponse, Problem, SourceInfo, SourcesResponse } from '@tailgrain/shared';
import { api } from '../lib/api';
import { hashHref } from '../lib/router';
import { formatTime } from '../lib/time';
import { t } from '../i18n';
import { CopyButton, ErrorNotice } from '../components/ui';
import { LoadingState } from '../components/LoadingState';
import { EmptyState } from '../components/EmptyState';
import { IconAlertTriangle, IconFolder, IconPlus } from '../components/icons';

const size = (bytes: number) => {
  const unit = bytes >= 1 << 30 ? 3 : bytes >= 1 << 20 ? 2 : bytes >= 1024 ? 1 : 0;
  return `${(bytes / 1024 ** unit).toFixed(unit ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][unit]}`;
};

const ADVANCED = ['ARCHIVE_TOO_LARGE', 'LIMIT_FILES', 'LIMIT_DEPTH'];
const IN_SOURCE = ['BINARY_SKIPPED', 'LIMIT_FILES', 'ROOT_MISSING', 'ROOT_NOT_ALLOWED', 'FORMAT_UNKNOWN', 'SYMLINK_SKIPPED'];

export const sourceHref = (name: string) => hashHref(`/settings/sources?name=${encodeURIComponent(name)}`);

export function ProblemList({ problems }: { problems: Problem[] }) {
  return (
    <ul className="problems">
      {problems.map((p, i) => {
        const fix = p.code === 'NOT_READABLE' && p.detail ? `LOG_GROUP=${p.detail}` : null;
        return (
          <li key={i}>
            <IconAlertTriangle />
            <div>
              {p.file && <code>{p.file}</code>}
              <p>{t(`problem.${p.code}`)}{p.detail && !fix && ` (${p.detail})`}</p>
              {fix && <p><code>{fix}</code> <CopyButton text={fix} /></p>}
              {IN_SOURCE.includes(p.code) && <a href={sourceHref(p.source)}>{t('sources.configure')}</a>}
              {p.code === 'FORMAT_TOO_SLOW' && <a href={hashHref('/settings/formats')}>{t('set.formats')}</a>}
              {ADVANCED.includes(p.code) && <> <a href={hashHref('/settings/advanced')}>{t('set.advanced')}</a></>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function Sources() {
  const sources = useQuery({ queryKey: ['sources'], queryFn: () => api<SourcesResponse>('/api/sources') });
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<MetaResponse>('/api/meta') });
  if (sources.error) return <ErrorNotice error={sources.error} onRetry={() => void sources.refetch()} />;
  if (!sources.data) return <LoadingState />;
  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('nav.sources')}</h1>
        <a className="btn btn-primary" href={hashHref('/settings/sources')}><IconPlus /> {t('src.new')}</a>
      </div>
      {!sources.data.sources.length && <EmptyState icon={IconFolder} message={t('sources.empty')} />}
      {sources.data.sources.map((s) => <SourceCard key={s.name} source={s} zone={meta.data?.timezone ?? 'UTC'} />)}
    </div>
  );
}

function SourceCard({ source, zone }: { source: SourceInfo; zone: string }) {
  const low = source.files.some((f) => f.format !== '' && f.hitRate < 0.8);
  const time = (ms: number | null) => (ms === null ? '…' : formatTime(ms, zone, false));
  return (
    <section className="panel stack">
      <div className="source-head">
        <h2>{source.name}</h2>
        <span className={`badge ${source.problems.length ? 'badge-warning' : ''}`}>{source.problems.length ? t('sources.issues', { count: source.problems.length }) : t('sources.ok')}</span>
        <span className="subtle">{t('setup.fileCount', { count: source.filesTotal })}</span>
        <code className="muted">{source.root}</code>
        <a className="btn btn-small" href={sourceHref(source.name)}>{t('sources.configure')}</a>
      </div>
      <ProblemList problems={source.problems} />
      {low && <p className="warning-text">{t('sources.lowRate')} <a href={sourceHref(source.name)}>{t('sources.configure')}</a></p>}
      {source.files.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr>{(['file', 'format', 'hitRate', 'range', 'size'] as const).map((k) => <th key={k} scope="col">{t(`sources.${k}`)}</th>)}</tr></thead>
            <tbody>
              {source.files.map((f) => (
                <tr key={f.file}>
                  <td className="mono">{f.file}{f.archived && <span className="subtle"> ({t('sources.archived')})</span>}</td>
                  <td>{f.format || '–'}</td>
                  <td className={f.format && f.hitRate < 0.8 ? 'warning-text' : ''}>
                    {f.format ? <><span className={`meter ${f.hitRate < 0.8 ? 'is-low' : ''}`} aria-hidden="true"><i style={{ width: `${f.hitRate * 100}%` }} /></span>{Math.round(f.hitRate * 100)} %</> : '–'}
                  </td>
                  <td className="mono">{f.from === null && f.to === null ? '–' : `${time(f.from)} – ${time(f.to)}`}</td>
                  <td>{size(f.size)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {source.filesTotal > source.files.length && <span className="subtle">{t('sources.more', { shown: source.files.length, total: source.filesTotal })}</span>}
    </section>
  );
}
