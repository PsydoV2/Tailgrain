import { Fragment, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MetaResponse, Settings, SettingsResponse, SourcesResponse } from '@tailgrain/shared';
import { api, ApiFailure } from '../../lib/api';
import { loadSettings, saveSettings } from '../../lib/settings-client';
import { reapply, same } from '../../lib/diff';
import { hashHref } from '../../lib/router';
import { t } from '../../i18n';
import { ErrorNotice, Notice } from '../../components/ui';
import { LoadingState } from '../../components/LoadingState';
import { Popup } from '../../components/Popup';
import { SourcesTab } from './SourcesTab';
import { FormatsTab } from './FormatsTab';
import { AdvancedTab, GeneralTab, HistoryTab, LinksTab, PasswordTab, PresetsTab, TransferTab, ViewsTab } from './OtherTabs';

const GROUPS = [
  { title: 'set.groupLogs', tabs: ['sources', 'formats', 'presets', 'views', 'links'] },
  { title: 'set.groupSystem', tabs: ['general', 'password', 'advanced'] },
  { title: 'set.groupBackup', tabs: ['history', 'transfer'] },
] as const;
const TABS = GROUPS.flatMap((g) => [...g.tabs]);

export function SettingsPage({ tab, query }: { tab: string | undefined; query: string }) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: loadSettings, gcTime: 0 });
  if (settings.error) return <ErrorNotice error={settings.error} onRetry={() => void settings.refetch()} />;
  if (!settings.data) return <LoadingState />;
  return <Editor server={settings.data} tab={TABS.find((x) => x === tab) ?? 'sources'} query={new URLSearchParams(query)} />;
}

function Editor({ server, tab, query }: { server: SettingsResponse; tab: (typeof TABS)[number]; query: URLSearchParams }) {
  const client = useQueryClient();
  const sources = useQuery({ queryKey: ['sources'], queryFn: () => api<SourcesResponse>('/api/sources') });
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<MetaResponse>('/api/meta') });
  const [state, setState] = useState({ base: server.settings, draft: server.settings, revision: server.revision, version: 0 });
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = !same(state.base, state.draft);
  const change = (draft: Settings) => {
    setSaved(false);
    setState((s) => ({ ...s, draft }));
  };

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // On small screens the tabs scroll sideways; the current one may be out of sight.
  useEffect(() => {
    document.querySelector('.tabs [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [tab]);

  /** Adopts the server state; `version` remounts editors with local state. */
  const reload = async () => {
    const next = await loadSettings();
    // A new language remounts the whole app, which must not start from the old settings.
    client.setQueryData(['settings'], next);
    setState((s) => ({ base: next.settings, draft: next.settings, revision: next.revision, version: s.version + 1 }));
    setConflict(false);
    await Promise.all(['session', 'meta', 'sources'].map((key) => client.invalidateQueries({ queryKey: [key] })));
  };

  const save = async (settings: Settings, revision: string) => {
    setError(null);
    try {
      await saveSettings(settings, revision);
      await reload();
      setSaved(true);
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'SETTINGS_CHANGED') setConflict(true);
      else setError(e as Error);
    }
  };
  const mergeAndSave = async () => {
    setConflict(false);
    try {
      const next = await loadSettings();
      await save(reapply(state.base, state.draft, next.settings), next.revision);
    } catch (e) {
      setError(e as Error);
    }
  };

  const props = { draft: state.draft, change, locked: server.locked, sources: sources.data, query };
  const editable = !['password', 'history', 'transfer'].includes(tab);
  return (
    <div className="page settings">
      <nav className="tabs" aria-label={t('nav.settings')}>
        {GROUPS.map((g) => (
          <Fragment key={g.title}>
            <div className="side-label">{t(g.title)}</div>
            {g.tabs.map((x) => <a key={x} className="side-item" href={hashHref(`/settings/${x}`)} aria-current={x === tab ? 'page' : undefined}>{t(`set.${x}`)}</a>)}
          </Fragment>
        ))}
      </nav>
      <div className="stack">
        <h1>{t(`set.${tab}`)}</h1>
        {server.readOnly && <Notice tone="warning">{t('set.readOnly')}</Notice>}
        <fieldset className="stack plain" disabled={server.readOnly && editable} key={state.version}>
          {tab === 'sources' && <SourcesTab {...props} formatNames={meta.data?.formats ?? []} />}
          {tab === 'formats' && <FormatsTab {...props} />}
          {tab === 'presets' && <PresetsTab {...props} />}
          {tab === 'views' && <ViewsTab {...props} />}
          {tab === 'links' && <LinksTab {...props} />}
          {tab === 'general' && <GeneralTab {...props} />}
          {tab === 'advanced' && <AdvancedTab {...props} />}
        </fieldset>
        {tab === 'password' && <PasswordTab />}
        {tab === 'history' && <HistoryTab revision={state.revision} zone={state.base.general.timezone} readOnly={server.readOnly} onRestored={() => void reload()} />}
        {tab === 'transfer' && <TransferTab draft={state.draft} readOnly={server.readOnly} onImport={(s) => void save(s, state.revision)} />}
        {error && <ErrorNotice error={error} />}
        {saved && <div role="status"><Notice>{t('set.saved')}</Notice></div>}
        {dirty && !server.readOnly && (
          <div className="savebar">
            <span>{t('set.unsaved')}</span>
            <button type="button" className="btn" onClick={() => setState((s) => ({ ...s, draft: s.base, version: s.version + 1 }))}>{t('set.discard')}</button>
            <button type="button" className="btn btn-primary" onClick={() => void save(state.draft, state.revision)}>{t('common.save')}</button>
          </div>
        )}
      </div>
      {conflict && (
        <Popup title={t('set.changedTitle')} onClose={() => setConflict(false)}
          footer={<>
            <button type="button" className="btn" onClick={() => void reload()}>{t('set.reload')}</button>
            <button type="button" className="btn btn-primary" onClick={() => void mergeAndSave()}>{t('set.reapply')}</button>
          </>}>
          <p>{t('set.changedText')}</p>
        </Popup>
      )}
    </div>
  );
}
