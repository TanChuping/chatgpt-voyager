import { describe, expect, it, vi } from 'vitest';

import { StorageKeys } from '@/core/types/common';

import { BOOTSTRAP_SETTING_KEYS, createLazyFeatureDefinitions } from '../features';
import { LazyFeatureRuntime } from '../runtime';

describe('Drive approval opt-in loading', () => {
  it('does not load by default, starts on enable, and stops on disable', async () => {
    const feature = createLazyFeatureDefinitions({ getFolderManager: async () => null }).find(
      (entry) => entry.id === 'drive-auto-allow',
    )!;
    expect(BOOTSTRAP_SETTING_KEYS).toContain(StorageKeys.DRIVE_AUTO_ALLOW_ENABLED);
    const stop = vi.fn();
    const start = vi.fn(() => stop);
    const load = vi.fn(async () => ({ start }));
    const runtime = new LazyFeatureRuntime({
      features: [{ ...feature, load }],
      scheduleIdle: () => ({ cancel: vi.fn() }),
    });
    const flush = async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    };
    runtime.applyInitialSettings({});
    await flush();
    expect(load).not.toHaveBeenCalled();
    runtime.updateSettings({ [StorageKeys.DRIVE_AUTO_ALLOW_ENABLED]: true });
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    runtime.updateSettings({ [StorageKeys.DRIVE_AUTO_ALLOW_ENABLED]: false });
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
    runtime.updateSettings({ [StorageKeys.DRIVE_AUTO_ALLOW_ENABLED]: true });
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(2);
    await runtime.shutdown();
  });
});

it('reads the original dark setting and allocates its stylesheet only while enabled', async () => {
  const definition = createLazyFeatureDefinitions({ getFolderManager: async () => null })
    .find(setting => setting.id === 'gentle-dark');
  expect(BOOTSTRAP_SETTING_KEYS).toContain(StorageKeys.GENTLE_DARK_ENABLED);
  expect(definition).toBeDefined();
  const load = vi.fn(definition!.load);
  const runtime = new LazyFeatureRuntime({ features: [{ ...definition!, load }], scheduleIdle: () => ({ cancel() {} }) });
  try {
    runtime.applyInitialSettings({});
    expect(load).not.toHaveBeenCalled();
    runtime.updateSettings({ [StorageKeys.GENTLE_DARK_ENABLED]: true });
    await vi.waitFor(() => expect(document.getElementById('gv-gentle-dark-style')?.textContent).toContain('[data-theme="dark"]'));
    runtime.updateSettings({ [StorageKeys.GENTLE_DARK_ENABLED]: false });
    expect(document.getElementById('gv-gentle-dark-style')).toBeNull();
    runtime.updateSettings({ [StorageKeys.GENTLE_DARK_ENABLED]: true });
    await vi.waitFor(() => expect(document.querySelectorAll('#gv-gentle-dark-style')).toHaveLength(1));
    expect(load).toHaveBeenCalledTimes(1);
    expect(chrome.storage.onChanged.addListener).not.toHaveBeenCalled();
  } finally { await runtime.shutdown(); }
});
