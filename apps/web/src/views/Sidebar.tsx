import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MetaResponse } from '@tailgrain/shared';
import { api } from '../lib/api';
import { hashHref, navigate } from '../lib/router';
import { useTheme, type Theme } from '../lib/theme';
import { monogram } from '../lib/monogram';
import { emptyQuery, encodeQuery } from '../lib/url-state';
import { t } from '../i18n';
import { IconBookmark, IconFolder, IconList, IconLogOut, IconMonitor, IconMoon, IconSettings, IconSidebar, IconSun } from '../components/icons';

const NEXT_THEME: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEMES = ['light', 'dark', 'system'] as const;
const THEME_ICON = { system: IconMonitor, light: IconSun, dark: IconMoon };
const SECTIONS = [['logs', IconList], ['sources', IconFolder], ['settings', IconSettings]] as const;

export function Brand() {
  return <a className="brand" href={hashHref('/logs')}><img src="./favicon.svg" alt="" width="24" height="24" /><span>Tailgrain</span></a>;
}

export function Sidebar({ section, query, canLogout, onToggle }: { section: string; query: string; canLogout: boolean; onToggle: () => void }) {
  const client = useQueryClient();
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<MetaResponse>('/api/meta') });
  const [theme, setTheme] = useTheme();
  const ThemeIcon = THEME_ICON[theme];
  const themeLabel = t('nav.theme', { theme: t(`theme.${theme}`) });
  const views = (meta.data?.views ?? []).map((v) => ({
    name: v.name,
    query: encodeQuery({ ...emptyQuery(), filter: v.filter, range: v.range, columns: v.columns }),
  }));
  const activeView = section === 'logs' ? views.find((v) => v.query === query)?.name : undefined;

  return (
    <aside className="sidebar" id="sidebar">
      <div className="side-head">
        <Brand />
        <button type="button" className="icon-btn side-toggle" aria-label={t('nav.toggle')} title={t('nav.toggle')} onClick={onToggle}><IconSidebar /></button>
      </div>
      <nav aria-label={t('nav.main')}>
        {SECTIONS.map(([s, Icon]) => (
          <a key={s} className="side-item" href={hashHref(`/${s}`)} title={t(`nav.${s}`)} aria-label={t(`nav.${s}`)}
            aria-current={section === s && !activeView ? 'page' : undefined}><Icon /><span>{t(`nav.${s}`)}</span></a>
        ))}
      </nav>
      {views.length > 0 && (
        <nav className="side-views" aria-label={t('filter.views')}>
          <div className="side-label"><span>{t('filter.views')}</span></div>
          {views.map((v) => (
            <a key={v.name} className="side-item" href={hashHref(`/logs?${v.query}`)} title={v.name} aria-label={v.name} aria-current={v.name === activeView ? 'page' : undefined}>
              <IconBookmark /><b className="side-monogram" aria-hidden="true">{monogram(v.name)}</b><span>{v.name}</span>
            </a>
          ))}
        </nav>
      )}
      <div className="side-foot">
        {canLogout && (
          <button type="button" className="side-item" title={t('nav.logout')} aria-label={t('nav.logout')}
            onClick={() => void api('/api/logout', {}).then(() => { navigate('/logs'); return client.resetQueries(); })}>
            <IconLogOut /><span>{t('nav.logout')}</span>
          </button>
        )}
        <div className="theme-switch" role="group" aria-label={t('nav.themes')}>
          {THEMES.map((x) => {
            const Icon = THEME_ICON[x];
            return <button key={x} type="button" aria-pressed={theme === x} aria-label={t(`theme.${x}`)} title={t(`theme.${x}`)} onClick={() => setTheme(x)}><Icon /></button>;
          })}
        </div>
        {/* The collapsed sidebar has room for one button, which goes through the choices. */}
        <button type="button" className="side-item theme-cycle" title={themeLabel} aria-label={themeLabel} onClick={() => setTheme(NEXT_THEME[theme])}><ThemeIcon /></button>
      </div>
    </aside>
  );
}
