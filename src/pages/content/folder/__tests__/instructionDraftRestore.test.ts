import { afterEach, expect, it, vi } from 'vitest';

import { FolderManager } from '../manager';
import type { FolderData } from '../types';

vi.mock('@/utils/i18n', () => ({
  getTranslationSyncUnsafe: (key: string) => key,
  initI18n: () => Promise.resolve(),
}));

type EditorHost = {
  data: FolderData;
  storage: { loadData: () => Promise<FolderData> };
  backupService: { createPrimaryBackup: () => Promise<void> };
  showInstructionsEditor: (id: string) => void;
  reloadFoldersFromStorage: () => Promise<boolean>;
  saveData: () => Promise<boolean>;
};

const makeData = (instructions: string): FolderData => ({
  folders: [{ id: 'f', name: 'F', instructions, parentId: null, isExpanded: true, createdAt: 1, updatedAt: 1 }],
  folderContents: { f: [] },
});

let manager: FolderManager;
afterEach(() => {
  manager?.destroy();
  document.body.replaceChildren();
  vi.useRealTimers();
});

function editor() {
  vi.useFakeTimers();
  manager = new FolderManager();
  const host = manager as unknown as EditorHost;
  host.data = makeData('old');
  host.showInstructionsEditor('f');
  const field = document.querySelector<HTMLTextAreaElement>('.gv-fi-textarea')!;
  const save = document.querySelector<HTMLButtonElement>('.gv-fi-btn-save')!;
  expect(manager.hasPendingFolderEdits()).toBe(false);
  field.value = 'draft';
  field.dispatchEvent(new Event('input'));
  return { host, field, save };
}

it('blocks folder transfer readiness only while there is an edited draft', () => {
  const { field } = editor();
  expect(manager.hasPendingFolderEdits()).toBe(true);
  field.value = 'old';
  field.dispatchEvent(new Event('input'));
  expect(manager.hasPendingFolderEdits()).toBe(false);
});

it('keeps the typed text until the user expressly saves over the restored instructions', async () => {
  const { host, field, save } = editor();
  // This is the actual reload path used by the storage-change listener.
  vi.spyOn(host.storage, 'loadData').mockResolvedValue(makeData('restored'));
  vi.spyOn(host.backupService, 'createPrimaryBackup').mockResolvedValue();
  const persist = vi.spyOn(host, 'saveData').mockResolvedValue(true);
  expect(await host.reloadFoldersFromStorage()).toBe(true);
  save.click();
  await Promise.resolve();
  expect(persist).not.toHaveBeenCalled();
  expect(host.data.folders[0].instructions).toBe('restored');
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe('draft');
  expect(document.querySelector('[role="status"]')?.textContent).toBe('folderInstructionsChangedBeforeSave');
  save.click();
  await Promise.resolve();
  expect(persist).toHaveBeenCalledOnce();
  expect(host.data.folders[0].instructions).toBe('draft');
  expect(field.isConnected).toBe(false);
});

it('retains the draft when the folder has been removed', async () => {
  const { host, field, save } = editor();
  host.data = { folders: [], folderContents: {} };
  const persist = vi.spyOn(host, 'saveData').mockResolvedValue(true);
  save.click();
  await Promise.resolve();
  expect(persist).not.toHaveBeenCalled();
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe('draft');
});
