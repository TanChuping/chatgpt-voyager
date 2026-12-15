import { describe, expect, it, vi } from 'vitest';

import { StorageKeys } from '@/core/types/common';

import {
  BACKUPABLE_SYNC_SETTINGS_DEFAULTS,
  exportBackupableSyncSettings,
  filterBackupableSyncSettings,
  restoreBackupableSyncSettings,
} from '../SettingsBackupService';

const FORMAT = StorageKeys.FORMULA_COPY_FORMAT;
const INLINE = StorageKeys.FORMULA_COPY_ANKI_INLINE;

describe('formula copy settings backup', () => {
  it('keeps old defaults and never invents missing keys on legacy restore', async () => {
    expect(BACKUPABLE_SYNC_SETTINGS_DEFAULTS[FORMAT]).toBe('latex');
    expect(BACKUPABLE_SYNC_SETTINGS_DEFAULTS[INLINE]).toBe(false);
    const area = { get: vi.fn(), set: vi.fn() };
    for (const value of ['latex', 'unicodemath', 'no-dollar', 'notion', 'desmos']) {
      await restoreBackupableSyncSettings({ [FORMAT]: value }, area);
      expect(area.set).toHaveBeenLastCalledWith({ [FORMAT]: value });
    }
  });

  it.each([true, false])('round trips the Anki format with inline set to %s', async (value) => {
    const values = { [FORMAT]: 'anki', [INLINE]: value };
    const area = { get: vi.fn().mockResolvedValue(values), set: vi.fn() };
    const result = await exportBackupableSyncSettings(area);
    expect(result.data).toEqual(values);
    await restoreBackupableSyncSettings(result.data, area);
    expect(area.set).toHaveBeenCalledWith(values);
  });

  it('rejects unknown formats and non-boolean toggles', () => {
    expect(filterBackupableSyncSettings({ [FORMAT]: 'unknown', [INLINE]: 'true' })).toEqual({});
    expect(filterBackupableSyncSettings({ [FORMAT]: 'anki', [INLINE]: 1 })).toEqual({
      [FORMAT]: 'anki',
    });
  });
});
