import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionInfo, Warning } from '@tailgrain/shared';
import { api, UNAUTHORIZED } from './lib/api';
import { hashHref, navigate, useRoute } from './lib/router';
import { useTheme, type Theme } from './lib/theme';
import { setLanguage, t } from './i18n';
import { LoadingState } from './components/LoadingState';
import { ErrorNotice } from './components/ui';
import { IconAlertTriangle, IconLogOut, IconMonitor, IconMoon, IconSun } from './components/icons';
import { Login, Setup } from './views/Auth';
import { Logs } from './views/Logs';
import { Sources } from './views/Sources';
import { SettingsPage } from './views/settings/SettingsPage';

const NEXT_THEME: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_ICON = { system: IconMonitor, light: IconSun, dark: IconMoon };

export function App() {
  const client = useQueryClient();
  const session = useQuery({ queryKey: ['session'], queryFn: () => api<SessionInfo>('/api/session') });
  const route = useRoute();
  const [theme, setTheme] = useTheme();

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
  const ThemeIcon = THEME_ICON[theme];
  const themeLabel = t('nav.theme', { theme: t(`theme.${theme}`) });
  return (
    <div className="app" key={language}>
      <Warnings warnings={data.warnings} />
      <header className="topbar">
        <a className="brand" href={hashHref('/logs')}><img src="./logo.svg" alt="" width="26" height="26" /><span>Tailgrain</span></a>
        <nav aria-label={t('nav.main')}>
          {(['logs', 'sources', 'settings'] as const).map((s) => (
            <a key={s} href={hashHref(`/${s}`)} aria-current={section === s ? 'page' : undefined}>{t(`nav.${s}`)}</a>
          ))}
        </nav>
        <button type="button" className="icon-btn" onClick={() => setTheme(NEXT_THEME[theme])} aria-label={themeLabel} title={themeLabel}>
          <ThemeIcon />
        </button>
        {!data.authDisabled && (
          <button type="button" className="icon-btn" aria-label={t('nav.logout')} title={t('nav.logout')}
            onClick={() => void api('/api/logout', {}).then(() => { navigate('/logs'); return client.resetQueries(); })}>
            <IconLogOut />
          </button>
        )}
      </header>
      <main>
        {section === 'logs' && <Logs query={route.path[0] === 'logs' ? route.query : ''} />}
        {section === 'sources' && <Sources />}
        {section === 'settings' && <SettingsPage tab={route.path[1]} query={route.query} />}
      </main>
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
