import { useEffect, useState } from 'react';
import { buildPattern, mergeBlocks, tokenizePath, type Block, type Role } from '../../lib/path-pattern';
import { t } from '../../i18n';
import { Field } from '../../components/ui';
import { Select } from '../../components/Select';

type Choice = 'fixed' | 'app' | 'date' | 'level' | 'own' | 'any' | 'deep';
const CHOICES: Choice[] = ['fixed', 'app', 'date', 'level', 'own', 'any', 'deep'];

const choiceOf = (r: Role): Choice => (r.kind !== 'name' ? r.kind : r.name === 'app' || r.name === 'level' ? r.name : 'own');

function roleOf(choice: Choice, block: Block): Role {
  switch (choice) {
    case 'app':
    case 'level': return { kind: 'name', name: choice };
    case 'own': return { kind: 'name', name: 'name' };
    case 'date': return { kind: 'date', format: block.role.kind === 'date' ? block.role.format : '%Y-%m-%d' };
    default: return { kind: choice };
  }
}

export function PathBuilder({ paths, onAdd }: { paths: string[]; onAdd: (pattern: string) => void }) {
  const [path, setPath] = useState('');
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const load = (next: string) => {
    setPath(next);
    setBlocks(next ? tokenizePath(next) : []);
    setActive(null);
  };
  const first = paths[0] ?? '';
  // Real paths arrive after the first render.
  useEffect(() => {
    if (!path && first) load(first);
  }, [first]);

  const block = active === null ? undefined : blocks[active];
  const setRole = (role: Role) => setBlocks(blocks.map((b, i) => (i === active ? { ...b, role } : b)));
  const pattern = buildPattern(blocks);

  return (
    <div className="stack">
      <h3>{t('builder.title')}</h3>
      <Field label={t('builder.path')} help={t('builder.help')}>
        {(id) => (
          <>
            <input id={id} type="text" className="mono" list={`${id}-paths`} value={path} onChange={(e) => load(e.target.value)} />
            <datalist id={`${id}-paths`}>{paths.map((p) => <option key={p} value={p} />)}</datalist>
          </>
        )}
      </Field>
      <div className="blocks">
        {blocks.map((b, i) => (
          <span key={i}>
            <span className="mono subtle">{b.sep}</span>
            {b.text && (
              <button type="button" className={`block block-${b.role.kind}`} aria-pressed={active === i} onClick={() => setActive(i)}>
                <span className="mono">{b.text}</span>
                <small>{choiceOf(b.role) === 'own' && b.role.kind === 'name' ? b.role.name : t(`builder.${choiceOf(b.role)}`)}</small>
              </button>
            )}
          </span>
        ))}
      </div>
      {block && active !== null && (
        <div className="filters-row">
          <span>{t('builder.role')}</span>
          <Select ariaLabel={t('builder.role')} value={choiceOf(block.role)} options={CHOICES.map((c) => ({ value: c, label: t(`builder.${c}`) }))}
            onChange={(c) => setRole(roleOf(c, block))} />
          {choiceOf(block.role) === 'own' && block.role.kind === 'name' && (
            <input type="text" aria-label={t('builder.own')} value={block.role.name} onChange={(e) => setRole({ kind: 'name', name: e.target.value.replace(/[^\w.-]/g, '') })} />
          )}
          {block.role.kind === 'date' && (
            <input type="text" className="mono" aria-label={t('builder.format')} value={block.role.format} onChange={(e) => setRole({ kind: 'date', format: e.target.value })} />
          )}
          {blocks[active + 1] && !blocks[active + 1]!.sep.includes('/') && (
            <button type="button" className="btn btn-small" onClick={() => setBlocks(mergeBlocks(blocks, active))}>{t('builder.merge')}</button>
          )}
        </div>
      )}
      {pattern && (
        <div className="filters-row">
          <code className="grow">{pattern}</code>
          <button type="button" className="btn" onClick={() => onAdd(pattern)}>{t('builder.use')}</button>
        </div>
      )}
    </div>
  );
}
