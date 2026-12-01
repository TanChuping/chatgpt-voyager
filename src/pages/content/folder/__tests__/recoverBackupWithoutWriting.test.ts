import { afterEach, expect, it, vi } from 'vitest';
import { FolderImportExportService } from '@/features/folder/services/FolderImportExportService';
import { startFolderManager } from '../index';

vi.mock('webextension-polyfill', () => ({ default: {
  storage: { sync: { get: async (defaults: object) => ({...defaults, gptFolderEnabled:true}) } },
} }));
vi.mock('@/utils/i18n', () => ({ getTranslationSync: (k: string) => k,
  getTranslationSyncUnsafe: (k: string) => k, initI18n: async () => {} }));
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

it.each(['primary', 'emergency', 'beforeUnload'])('offers the original %s backup for download without touching either library', async tier => {
  const unknown = { version: 4, items: [{ note: 'keep' }] };
  const hostRaw = JSON.stringify(unknown, null, 2);
  localStorage.setItem('gvFolderData', hostRaw);
  const old = { folders: [{ id:'historic', name:'old' }], folderContents:{ retired:[{conversationId:'x',note:'old'}] }, future: 1 };
  const raw = JSON.stringify({ data: old, metadata:{ timestamp:new Date().toISOString(),version:'1',itemCount:1,dataSize:80 } });
  const backupKey = 'gvBackup_gpt-folders_' + tier;
  localStorage.setItem(backupKey, raw);
  const set = vi.fn();
  vi.stubGlobal('chrome', { storage:{local:{get:async () => ({gvFolderData:structuredClone(unknown)}),set}} });
  const download = vi.spyOn(FolderImportExportService, 'downloadJSON').mockImplementation(() => {});
  const manager = await startFolderManager();
  try {
    const button = document.querySelector<HTMLButtonElement>('.gv-notification button');
    expect(button).not.toBeNull();
    expect(download).not.toHaveBeenCalled();
    button!.click();
    expect(download).toHaveBeenCalledWith(expect.objectContaining({data:old}));
    expect(localStorage.getItem('gvFolderData')).toBe(hostRaw);
    expect(localStorage.getItem(backupKey)).toBe(raw);
    expect(set).not.toHaveBeenCalled();
  } finally { manager?.destroy(); }
});
