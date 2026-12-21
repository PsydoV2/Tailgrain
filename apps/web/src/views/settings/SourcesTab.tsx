import type { Source } from '@tailgrain/shared';
import { t } from '../../i18n';
import { CopyButton, Field, Lines } from '../../components/ui';
import { Select } from '../../components/Select';
import { newSource } from '../Auth';
import { Master } from './Master';
import { PathBuilder } from './PathBuilder';
import { Preview, usePreview } from './Preview';
import type { TabProps } from './common';

const ENCODINGS: Source['encoding'][] = ['auto', 'utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-15'];
const COMPOSE = '      - /path/on/server:/logs/name:ro';

export function TimezoneInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <>
      <input id={id} type="text" list="zones" value={value} onChange={(e) => onChange(e.target.value)} />
      <datalist id="zones">{['UTC', ...Intl.supportedValuesOf('timeZone')].map((z) => <option key={z} value={z} />)}</datalist>
    </>
  );
}

export function SourcesTab({ draft, change, locked, sources, query, formatNames }: TabProps & { formatNames: string[] }) {
  return (
    <Master items={draft.sources} onChange={(items) => change({ ...draft, sources: items })} addLabel={t('src.new')} emptyText={t('sources.empty')}
      create={(name) => newSource(name, sources?.directories[0] ?? '/logs')} initial={query.get('name')} locked={locked} path="sources">
      {(source, set) => <SourceEditor source={source} set={set} draft={draft} sources={sources} formatNames={formatNames} />}
    </Master>
  );
}

function SourceEditor({ source, set, draft, sources, formatNames }: Pick<TabProps, 'draft' | 'sources'> & { source: Source; set: (s: Source) => void; formatNames: string[] }) {
  const preview = usePreview(source, draft.formats);
  const directories = [...new Set([...(sources?.directories ?? []), source.root])];
  const paths = [...new Set([
    ...(preview.data?.unmatched ?? []),
    ...(preview.data?.files.map((f) => f.file) ?? []),
    ...(sources?.sources.find((s) => s.root === source.root)?.files.map((f) => f.file) ?? []),
  ])];
  const formats = [...new Set(['auto', ...formatNames, ...draft.formats.map((f) => f.name), source.format])];
  return (
    <>
      <Field label={t('src.root')} help={<>{t('src.rootHelp')} <code>{COMPOSE.trim()}</code> <CopyButton text={COMPOSE} /></>}>
        {(id) => <Select id={id} value={source.root} options={directories.map((d) => ({ value: d, label: d }))} onChange={(root) => set({ ...source, root })} />}
      </Field>
      <Field label={t('src.paths')} help={t('src.pathsHelp')}>{(id) => <Lines id={id} value={source.paths} onChange={(p) => set({ ...source, paths: p })} />}</Field>
      <PathBuilder key={source.root} paths={paths} onAdd={(p) => set({ ...source, paths: [...new Set([...source.paths, p])] })} />
      <Field label={t('src.excludes')} help={t('src.excludesHelp')}>{(id) => <Lines id={id} value={source.exclude_paths} onChange={(p) => set({ ...source, exclude_paths: p })} rows={2} />}</Field>
      <div className="grid">
        <Field label={t('sources.format')}>
          {(id) => <Select id={id} value={source.format} options={formats.map((f) => ({ value: f, label: f === 'auto' ? t('src.auto') : f }))} onChange={(format) => set({ ...source, format })} />}
        </Field>
        <Field label={t('src.timezone')} help={t('src.timezoneHelp')}>{(id) => <TimezoneInput id={id} value={source.timezone ?? ''} onChange={(v) => set({ ...source, timezone: v || null })} />}</Field>
        <Field label={t('src.encoding')}>
          {(id) => <Select id={id} value={source.encoding} options={ENCODINGS.map((e) => ({ value: e, label: e === 'auto' ? t('src.auto') : e }))} onChange={(encoding) => set({ ...source, encoding })} />}
        </Field>
      </div>
      <Preview preview={preview} zone={draft.general.timezone} />
    </>
  );
}
