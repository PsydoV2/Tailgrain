import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionInfo, Warning } from '@tailgrain/shared';
import { api, UNAUTHORIZED } from './lib/api';
import { hashHref, useRoute } from './lib/router';
import { setLanguage, t } from './i18n';
import { LoadingState } from './components/LoadingState';
import { ErrorNotice } from './components/ui';
import { IconAlertTriangle, IconMenu } from './components/icons';
import { Login, Setup } from './views/Auth';
import { Logs } from './views/Logs';
import { Brand, Sidebar } from './views/Sidebar';
import { Sources } from './views/Sources';
import { UpdateNotice } from './views/UpdateNotice';
import { SettingsPage } from './views/settings/SettingsPage';

const COLLAPSED_KEY = 'tailgrain-sidebar-collapsed';
const readCollapsed = () => {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
};

export function App() {
  const client = useQueryClient();
  const session = useQuery({ queryKey: ['session'], queryFn: () => api<SessionInfo>('/api/session') });
  const route = useRoute();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [menu, setMenu] = useState(false);
  const place = `${route.path.join('/')}?${route.query}`;
  useEffect(() => setMenu(false), [place]);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu]);

  useEffect(() => {
    const onUnauthorized = () => void client.resetQueries({ queryKey: ['session'] });
    window.addEventListener(UNAUTHORIZED, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED, onUnauthorized);
  }, [client]);

  const language = setLanguage(session.data?.language ?? 'auto');
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const data = session.data;
  // The wizard continues after the account exists, so it is tracked in the route.
  const wizard = route.path[0] === 'setup';
  if (session.error) return <main className="center"><ErrorNotice error={session.error} onRetry={() => void session.refetch()} /></main>;
  if (!data) return <LoadingState />;
  if (data.setupRequired || (wizard && data.authenticated)) return <Setup key={language} accountExists={!data.setupRequired} />;
  if (!data.authenticated && !data.authDisabled) return <Login key={language} />;

  const section = route.path[0] === 'sources' || route.path[0] === 'settings' ? route.path[0] : 'logs';
  const toggle = () => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '0' : '1');
    } catch {
      // Storage may be unavailable; the choice then lasts for this visit.
    }
    setCollapsed(!collapsed);
  };
  return (
    <div className={`app ${collapsed ? 'is-collapsed' : ''} ${menu ? 'nav-open' : ''}`} key={language}>
      <Sidebar section={section} query={route.query} canLogout={!data.authDisabled} onToggle={toggle} />
      <div className="side-backdrop" onClick={() => setMenu(false)} />
      <div className={`main ${section === 'logs' ? 'is-fixed' : ''}`}>
        <header className="mobile-bar">
          <button type="button" className="icon-btn" aria-label={t('nav.menu')} aria-expanded={menu} aria-controls="sidebar" onClick={() => setMenu(true)}><IconMenu /></button>
          <Brand />
        </header>
        <Warnings warnings={data.warnings} />
        {section === 'logs' && data.update && <UpdateNotice update={data.update} />}
        <main>
          {section === 'logs' && <Logs query={route.path[0] === 'logs' ? route.query : ''} />}
          {section === 'sources' && <Sources />}
          {section === 'settings' && <SettingsPage tab={route.path[1]} query={route.query} />}
        </main>
      </div>
    </div>
  );
}

function Warnings({ warnings }: { warnings: Warning[] }) {
  if (!warnings.length) return null;
  return (
    <ul className="warnings" aria-label={t('warning.label')}>
      {warnings.map((w) => (
        <li key={w.code + (w.detail ?? '')}>
          <IconAlertTriangle />
          <span>{t(`warning.${w.code}`, { detail: w.detail ?? '' })}</span>
          {w.code === 'UNKNOWN_PROXY' && w.detail && (
            <a href={hashHref(`/settings/general?proxy=${encodeURIComponent(w.detail)}`)}>{t('warning.trustProxy')}</a>
          )}
        </li>
      ))}
    </ul>
  );
}
