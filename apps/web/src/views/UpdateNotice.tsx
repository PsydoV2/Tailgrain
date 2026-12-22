import { useState } from 'react';
import type { UpdateInfo } from '@tailgrain/shared';
import { t } from '../i18n';
import { IconArrowUp, IconX } from '../components/icons';

const DISMISSED_KEY = 'tailgrain-update-dismissed';
const readDismissed = () => {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
};

/** Dismissing hides this version only; the next one shows up again. */
export function UpdateNotice({ update }: { update: UpdateInfo }) {
  const [dismissed, setDismissed] = useState(readDismissed);
  if (dismissed === update.version) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, update.version);
    } catch {
      // Storage may be unavailable; the choice then lasts for this visit.
    }
    setDismissed(update.version);
  };
  return (
    <div className="update" role="status">
      <IconArrowUp />
      <span><strong>{t('update.available', { version: update.version })}</strong> {t('update.current', { version: update.current })}</span>
      <a href={update.url} target="_blank" rel="noreferrer">{t('update.notes')}</a>
      <button type="button" className="icon-btn" aria-label={t('update.dismiss')} title={t('update.dismiss')} onClick={dismiss}><IconX /></button>
    </div>
  );
}
