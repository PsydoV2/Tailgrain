import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { MetaResponse, Preset } from '@tailgrain/shared';
import type { QueryState } from '../lib/url-state';
import { updateSettings } from '../lib/settings-client';
import { t } from '../i18n';
import { Popup } from '../components/Popup';
import { Check, ErrorNotice, Field } from '../components/ui';
import { defaultPresets } from './FilterBar';

/** A preset hides what the current search finds. `lossy`: a condition has no
 *  preset form. Dropping it would hide more than the search shows. */
function presetExclude(f: QueryState['filter']): { exclude: Preset['exclude']; empty: boolean; lossy: boolean } {
  const exclude: Preset['exclude'] = {};
  let lossy = f.sources.length > 0 || f.exclude !== '' || (f.q !== '' && f.case);
  const add = (key: string, value: string) => {
    if (key in exclude || ['level', 'text', 'regex'].includes(key)) lossy = true;
    else exclude[key] = value;
  };
  for (const x of f.fields) add(x.field, x.op === '=' ? x.value : `${x.op}${x.value}`);
  for (const [label, values] of Object.entries(f.labels)) {
    if (values.some((v) => v.includes(','))) lossy = true;
    else if (values.length) add(label, values.join(','));
  }
  if (f.levels.length) exclude.level = f.levels;
  if (f.q) exclude[f.regex ? 'regex' : 'text'] = f.q;
  return { exclude, empty: Object.keys(exclude).length === 0, lossy };
}

export function SaveDialog({ kind, query, meta, onClose }: { kind: 'preset' | 'view'; query: QueryState; meta: MetaResponse; onClose: () => void }) {
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [active, setActive] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const { exclude, empty, lossy } = presetExclude(query.filter);
  const blocked = kind === 'preset' && (empty || lossy);

  const save = async () => {
    const item = name.trim();
    const replace = <T extends { name: string }>(list: T[], next: T) => [...list.filter((x) => x.name !== next.name), next];
    try {
      await updateSettings((s) => kind === 'preset'
        ? { ...s, presets: replace(s.presets, { name: item, default: active, exclude }) }
        : { ...s, views: replace(s.views, {
            name: item,
            filter: { ...query.filter, presets: query.filter.presets ?? defaultPresets(meta) },
            range: query.range === 'custom' ? '' : query.range,
            columns: query.columns,
          }) });
      await client.invalidateQueries({ queryKey: ['meta'] });
      onClose();
    } catch (e) {
      setError(e as Error);
    }
  };

  return (
    <Popup title={t(kind === 'preset' ? 'filter.savePreset' : 'filter.saveView')} onClose={onClose}
      footer={<button type="button" className="btn btn-primary" disabled={!name.trim() || blocked} onClick={() => void save()}>{t('common.save')}</button>}>
      {kind === 'preset' && <p className="muted">{t(lossy ? 'filter.presetLossy' : empty ? 'filter.presetEmpty' : 'filter.savePresetHelp')}</p>}
      <Field label={t('common.name')}>{(id) => <input id={id} type="text" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      {kind === 'preset' && <Check label={t('preset.default')} checked={active} onChange={setActive} />}
      {error && <ErrorNotice error={error} />}
    </Popup>
  );
}
