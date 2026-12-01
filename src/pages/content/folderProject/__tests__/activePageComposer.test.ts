import { afterEach, expect, it, vi } from 'vitest';
import { StorageKeys } from '@/core/types/common';
import type { FolderManager } from '../../folder/manager';

vi.mock('@/utils/i18n', () => ({
  getTranslationSyncUnsafe: (key: string) => key, getTranslationSync: (key: string) => key,
}));
let stop: (() => void) | null = null;
afterEach(() => { stop?.(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.useRealTimers(); });

it('mounts on the active native composer and ignores a retained page with another textbox', async () => {
  vi.useFakeTimers();
  window.history.replaceState({}, '', '/');
  document.body.innerHTML = ['false', 'true'].map(flag =>
    `<div data-app-shell-active-page="${flag}"><main><form><div contenteditable="true" role="textbox">my message</div></form></main></div>`,
  ).join('');
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 24 } as DOMRect);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
  vi.mocked(chrome.storage.sync.get).mockImplementation(((_keys: unknown, cb: (v: unknown) => void) =>
    cb({ [StorageKeys.FOLDER_PROJECT_ENABLED]: true })) as typeof chrome.storage.sync.get);
  vi.mocked(chrome.storage.local.get).mockResolvedValue({ [StorageKeys.FOLDER_PROJECT_PENDING_FOLDER_ID]: 'f' });
  vi.mocked(chrome.storage.local.remove).mockResolvedValue(undefined);
  const api = await import('../index');
  stop = api.startFolderProject({
    ensureDataLoaded: async () => {}, getFolders: () => [{ id: 'f', name: 'F', instructions: 'chosen instructions' }],
  } as unknown as FolderManager);
  await vi.advanceTimersByTimeAsync(8100);
  const active = document.querySelector('[data-app-shell-active-page="true"]')!;
  const old = document.querySelector('[data-app-shell-active-page="false"]')!;
  expect(old.querySelector('.gv-fp-chip')).toBeNull();
  expect(active.querySelector<HTMLElement>('.gv-fp-chip')?.dataset.selected).toBe('f');
  for (const root of [old,active]) root.querySelector('[role=textbox]')!.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }),
  );
  expect(old.querySelector('[role=textbox]')!.textContent).toBe('my message');
  expect(active.querySelector('[role=textbox]')!.textContent).toContain('chosen instructions');
});
