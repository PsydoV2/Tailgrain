import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PreviewResponse, Source, SourcesResponse } from '@tailgrain/shared';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { updateSettings } from '../lib/settings-client';
import { t, setLanguage } from '../i18n';
import { Check, ErrorNotice, Field } from '../components/ui';
import { LoadingState } from '../components/LoadingState';

function useSubmit() {
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (action: () => Promise<unknown>) => (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    action().catch(setError).finally(() => setBusy(false));
  };
  return { error, busy, submit };
}

function Card({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <main className="center entrance">
      <div className={`auth ${wide ? 'auth-wide' : ''}`}>
        <div className="brand brand-large"><img src="./favicon.svg" alt="" width="34" height="34" /><span>Tailgrain</span></div>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function Login() {
  const client = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const { error, busy, submit } = useSubmit();
  return (
    <Card title={t('login.title')}>
      <form className="stack" onSubmit={submit(async () => {
        await api('/api/login', { username, password });
        await client.resetQueries();
      })}>
        <Field label={t('login.username')}>{(id) => <input id={id} type="text" autoComplete="username" autoFocus required value={username} onChange={(e) => setUsername(e.target.value)} />}</Field>
        <Field label={t('login.password')}>{(id) => <input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        {error && <ErrorNotice error={error} />}
        <button type="submit" className="btn btn-primary" disabled={busy}>{t('login.submit')}</button>
      </form>
    </Card>
  );
}

export function Setup({ accountExists }: { accountExists: boolean }) {
  const client = useQueryClient();
  const [step, setStep] = useState<'code' | 'account' | 'found'>(accountExists ? 'found' : 'code');
  const [code, setCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const { error, busy, submit } = useSubmit();

  if (step === 'code') {
    return (
      <Card title={t('setup.title')}>
        <form className="stack" onSubmit={submit(async () => {
          await api('/api/setup', { step: 'check', code: code.trim() });
          setStep('account');
        })}>
          <p className="muted">{t('setup.codeHelp')}</p>
          <Field label={t('setup.code')}>{(id) => <input id={id} type="text" className="mono" autoFocus required value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
          {error && <ErrorNotice error={error} />}
          <button type="submit" className="btn btn-primary" disabled={busy}>{t('common.next')}</button>
        </form>
      </Card>
    );
  }
  if (step === 'account') {
    const mismatch = repeat !== '' && repeat !== password;
    return (
      <Card title={t('setup.title')}>
        <form className="stack" onSubmit={submit(async () => {
          if (password !== repeat) return;
          await api('/api/setup', {
            step: 'finish', code: code.trim(), username: username.trim(), password,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: setLanguage('auto'),
          });
          // Route first: the session turns authenticated with the next request.
          navigate('/setup', true);
          setStep('found');
          await client.invalidateQueries({ queryKey: ['session'] });
        })}>
          <p className="muted">{t('setup.account')}</p>
          <Field label={t('login.username')} help={t('setup.userHelp')}>{(id) => <input id={id} type="text" autoComplete="username" autoFocus required minLength={3} maxLength={64} pattern="[a-zA-Z0-9._\-]+" value={username} onChange={(e) => setUsername(e.target.value)} />}</Field>
          <Field label={t('login.password')}>{(id) => <input id={id} type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          <Field label={t('setup.repeat')}>{(id) => <input id={id} type="password" autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />}</Field>
          {mismatch && <p className="error-text" role="alert">{t('setup.mismatch')}</p>}
          {error && <ErrorNotice error={error} />}
          <button type="submit" className="btn btn-primary" disabled={busy || mismatch}>{t('setup.create')}</button>
        </form>
      </Card>
    );
  }
  return <Found />;
}

/** Name for a source created from a mounted directory. */
const dirName = (dir: string) => dir.split('/').filter(Boolean).pop() ?? 'logs';

export function newSource(name: string, root: string): Source {
  return { name, root, paths: [], exclude_paths: [], format: 'auto', timezone: null, encoding: 'auto' };
}

function Found() {
  const found = useQuery({ queryKey: ['sources'], queryFn: () => api<SourcesResponse>('/api/sources') });
  const [off, setOff] = useState<string[]>([]);
  const { error, busy, submit } = useSubmit();
  const data = found.data;
  // Without configured sources the mounted folders are the offer.
  const offers = data
    ? data.sources.length
      ? data.sources.map((s) => ({ name: s.name, root: s.root, info: s }))
      : data.directories.map((d) => ({ name: dirName(d), root: d, info: null }))
    : [];

  const finish = submit(async () => {
    const chosen = offers.filter((o) => !off.includes(o.name));
    if (off.length || (data && !data.sources.length && chosen.length)) {
      await updateSettings((s) => ({
        ...s,
        sources: chosen.map((o) => s.sources.find((x) => x.name === o.name) ?? newSource(o.name, o.root)),
      }));
    }
    navigate('/logs', true);
  });

  return (
    <Card title={t('setup.title')} wide>
      {found.isLoading && <LoadingState />}
      {found.error && <ErrorNotice error={found.error} onRetry={() => void found.refetch()} />}
      {data && <p className="muted">{t(offers.length ? 'setup.found' : 'setup.nothing')}</p>}
      {offers.map((o) => (
        <section key={o.name} className="panel stack">
          <Check label={<><strong>{o.name}</strong> <code>{o.root}</code></>} checked={!off.includes(o.name)}
            onChange={(on) => setOff(on ? off.filter((n) => n !== o.name) : [...off, o.name])} />
          {o.info && <span className="subtle">{t('setup.fileCount', { count: o.info.filesTotal })}: {[...new Set(o.info.files.map((f) => f.format).filter(Boolean))].join(', ')}</span>}
          <Sample source={newSource(o.name, o.root)} />
        </section>
      ))}
      {error && <ErrorNotice error={error} />}
      <button type="button" className="btn btn-primary" disabled={busy || !data} onClick={() => finish()}>{t('setup.openLogs')}</button>
    </Card>
  );
}

function Sample({ source }: { source: Source }) {
  const preview = useQuery({
    queryKey: ['sample', source.root],
    queryFn: () => api<PreviewResponse>('/api/settings/preview', { source, limit: 3 }),
  });
  if (!preview.data) return null;
  return <pre className="raw">{preview.data.lines.map((l) => l.raw.slice(0, 300)).join('\n')}</pre>;
}
