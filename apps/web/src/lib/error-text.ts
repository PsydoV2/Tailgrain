import { t } from '../i18n';
import { en, type Key } from '../i18n/en';
import { ApiFailure } from './api';

export function errorText(error: Error): string {
  if (error instanceof ApiFailure && `err.${error.code}` in en) {
    return t(`err.${error.code}` as Key, { seconds: error.retryAfter || 60 });
  }
  return t('common.error', { message: error.message });
}
