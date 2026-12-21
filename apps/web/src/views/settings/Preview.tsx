import { useQuery } from '@tanstack/react-query';
import type { CustomFormat, PreviewResponse, Source } from '@tailgrain/shared';
import { api } from '../../lib/api';
import { formatTime } from '../../lib/time';
import { t } from '../../i18n';
import { ErrorNotice, useDebounced } from '../../components/ui';
import { LoadingState } from '../../components/LoadingState';
import { ProblemList } from '../Sources';

export function usePreview(source: Source, formats: CustomFormat[]) {
  const body = useDebounced(JSON.stringify({ source, formats, limit: 20 }));
  return useQuery({
    queryKey: ['preview', body],
    queryFn: () => api<PreviewResponse>('/api/settings/preview', JSON.parse(body)),
    placeholderData: (old) => old,
  });
}

export function Preview({ preview, zone }: { preview: ReturnType<typeof usePreview>; zone: string }) {
  const data = preview.data;
  return (
    <div className="stack" aria-live="polite">
      <h3>{t('preview.title')}</h3>
      {preview.error && <ErrorNotice error={preview.error} />}
      {!data ? (!preview.error && <LoadingState />) : (
        <>
          <p>{t('preview.summary', { matched: data.filesMatched, unmatched: data.filesUnmatched })}</p>
          {data.unmatched.length > 0 && <details><summary>{t('preview.unmatched')}</summary><pre className="raw">{data.unmatched.join('\n')}</pre></details>}
          {Object.entries(data.labels).map(([label, values]) => <p key={label} className="subtle">{label}: {values.slice(0, 20).join(', ')}</p>)}
          <ProblemList problems={data.problems} />
          {!data.lines.length && <p className="muted">{t('preview.noLines')}</p>}
          {data.lines.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">{t('preview.raw')}</th><th scope="col">{t('preview.recognised')}</th></tr></thead>
                <tbody>
                  {data.lines.map((l, i) => (
                    <tr key={i}>
                      <td className="mono wrap" title={l.file}>{l.raw}</td>
                      <td className="mono wrap">
                        {l.matched ? (
                          <>
                            {l.time !== null && <div>{formatTime(l.time, zone)}</div>}
                            {l.level && <div>{l.level.toUpperCase()}</div>}
                            <div>{l.message}</div>
                            <div className="subtle">{Object.entries(l.fields).map(([k, v]) => `${k}=${String(v)}`).join('  ')}</div>
                          </>
                        ) : l.continuation ? <span className="subtle">{t('preview.continuation')}</span>
                          : <span className="warning-text">{t('preview.notMatched')}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
