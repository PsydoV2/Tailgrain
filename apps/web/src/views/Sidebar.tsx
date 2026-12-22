import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MetaResponse } from '@tailgrain/shared';
import { api } from '../lib/api';
import { hashHref, navigate } from '../lib/router';
import { useTheme, type Theme } from '../lib/theme';
import { emptyQuery, encodeQuery } from '../lib/url-state';
import { t } from '../i18n';
import { IconBookmark, IconFolder, IconList, IconLogOut, IconMonitor, IconMoon, IconSettings, IconSidebar, IconSun } from '../components/icons';

const NEXT_THEME: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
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
          <div className="side-label">{t('filter.views')}</div>
          {views.map((v) => (
            <a key={v.name} className="side-item" href={hashHref(`/logs?${v.query}`)} title={v.name} aria-current={v.name === activeView ? 'page' : undefined}>
              <IconBookmark /><span>{v.name}</span>
            </a>
          ))}
        </nav>
      )}
      <div className="side-foot">
        <button type="button" className="side-item" title={themeLabel} aria-label={themeLabel} onClick={() => setTheme(NEXT_THEME[theme])}><ThemeIcon /><span>{themeLabel}</span></button>
        {canLogout && (
          <button type="button" className="side-item" title={t('nav.logout')} aria-label={t('nav.logout')}
            onClick={() => void api('/api/logout', {}).then(() => { navigate('/logs'); return client.resetQueries(); })}>
            <IconLogOut /><span>{t('nav.logout')}</span>
          </button>
        )}
      </div>
    </aside>
  );
}
