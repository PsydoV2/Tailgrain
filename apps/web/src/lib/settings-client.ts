import type { Settings, SettingsResponse } from '@tailgrain/shared';
import { api } from './api';

export const loadSettings = () => api<SettingsResponse>('/api/settings');

export const saveSettings = (settings: Settings, revision: string) =>
  api<unknown>('/api/settings', { settings, revision });

/** Read-modify-write for one-off additions outside the settings page. */
export async function updateSettings(change: (s: Settings) => Settings): Promise<void> {
  const current = await loadSettings();
  await saveSettings(change(current.settings), current.revision);
}
