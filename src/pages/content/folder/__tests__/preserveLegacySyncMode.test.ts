import { expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';

import { startFolderManager } from '../index';

vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      sync: { get: async (defaults: object) => ({ ...defaults, gptFolderEnabled: false }) },
      local: { get: async (defaults: object) => ({ ...defaults }) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: { id: 'test-extension', onMessage: { addListener: vi.fn(), removeListener: vi.fn() } },
  },
}));
vi.mock('@/utils/i18n', () => ({
  getTranslationSync: (key: string) => key,
  getTranslationSyncUnsafe: (key: string) => key,
  initI18n: async () => {},
}));

it('keeps the previous sync mode when a user opens ChatGPT with folders turned off', async () => {
  const stored: Record<string, unknown> = {
    gvSyncMode: 'auto',
    gvFolderData: { folders: [], folderContents: {} },
  };
  vi.mocked(chrome.storage.local.get).mockImplementation(async (key) =>
    typeof key === 'string' && key in stored ? { [key]: stored[key] } : {},
  );
  vi.mocked(chrome.storage.local.set).mockImplementation(async (items) => {
    Object.assign(stored, items);
  });

  const manager = await startFolderManager();
  try {
    // The disabled UI still listens for settings and messages after an actual initialization.
    expect(browser.runtime.onMessage.addListener).toHaveBeenCalled();
    expect(stored.gvSyncMode).toBe('auto');
  } finally {
    manager?.destroy();
  }
});
