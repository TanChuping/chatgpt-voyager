import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';
import { LocalStorageFolderAdapter, SafariFolderAdapter } from '../storage/FolderStorageAdapter';
import type { FolderData } from '../types';

vi.mock('webextension-polyfill', () => ({
  default: { storage: { local: { get: vi.fn(), set: vi.fn() } } },
}));

const key = 'gvFolderData';
function data(name: string): FolderData {
  return {
    folders: [{ id: 'legacy', name, instructions: 'unchanged', legacyField: 'keep' }],
    folderContents: { legacy: [] },
  } as unknown as FolderData;
}

describe('legacy folder storage on Chrome', () => {
  const prior = data('Before');
  let mirrored: Record<string, unknown>;
  let adapter: LocalStorageFolderAdapter;
  const get = vi.fn();
  const set = vi.fn();
  beforeEach(() => {
    mirrored = { [key]: prior };
    localStorage.setItem(key, JSON.stringify(prior));
    get.mockReset().mockImplementation(async () => structuredClone(mirrored));
    set.mockReset().mockImplementation(async (values: object) => { Object.assign(mirrored, structuredClone(values)); });
    vi.stubGlobal('chrome', { storage: { local: { get, set } } });
    adapter = new LocalStorageFolderAdapter();
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

  it('can read the existing host data during an extension read rejection', async () => {
    get.mockRejectedValue(new Error('test read rejection'));
    expect(await adapter.loadData(key)).toEqual(prior);
  });

  it('reads an extension-only library without creating a host copy', async () => {
    localStorage.removeItem(key);
    expect(await adapter.loadData(key)).toEqual(prior);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('does not claim the edit was stored while the next reload can return the prior value', async () => {
    const changed = data('User edit');
    set.mockRejectedValue(new Error('test extension quota'));
    const saved = await adapter.saveData(key, changed);
    const reloaded = await new LocalStorageFolderAdapter().loadData(key);
    expect(saved).toBe(false);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(reloaded);
    expect(mirrored[key]).toEqual(prior);
  });

  it('keeps already-divergent valid host bytes intact during a read', async () => {
    const fromLegacy = JSON.stringify(data('Prior host-only edit'));
    localStorage.setItem(key, fromLegacy);
    expect(await adapter.loadData(key)).toEqual(prior);
    expect(localStorage.getItem(key)).toBe(fromLegacy);
  });

  it('writes existing keys, data forms and unknown fields in both places on success', async () => {
    const next = data('After');
    expect(await adapter.saveData(key, next)).toBe(true);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(next);
    expect(mirrored).toEqual({ [key]: next });
  });

  it.each(['host', 'extension'])('writes only the existing %s copy on rename', async origin => {
    if (origin === 'host') delete mirrored[key];
    else localStorage.removeItem(key);
    const edited = data('After');
    expect(await adapter.saveData(key, edited, prior)).toBe(true);
    expect(mirrored[key]).toEqual(origin === 'extension' ? edited : undefined);
    expect(localStorage.getItem(key)).toBe(origin === 'host' ? JSON.stringify(edited) : null);
  });

  it.each([null, { incomplete: true }, { folders: [], folderContents: { future: { rows: [] } } }])(
    'reads the host but refuses to overwrite an unsupported extension value %j', async unknown => {
      mirrored[key] = unknown;
      const raw = localStorage.getItem(key);
      expect(await adapter.loadData(key)).toEqual(prior);
      await expect(adapter.saveData(key, data('After'), prior)).rejects.toThrow();
      expect(set).not.toHaveBeenCalled();
      expect(localStorage.getItem(key)).toBe(raw);
    },
  );
});

it('changes only the existing Safari extension string and leaves its old migration flag alone', async () => {
  const old = data('Before');
  const edited = data('After');
  const values: Record<string, unknown> = { [key]: JSON.stringify(old), [key + '_migrated']: 'true' };
  vi.spyOn(browser.storage.local, 'get').mockImplementation(async () => ({ ...values }));
  vi.spyOn(browser.storage.local, 'set').mockImplementation(async x => { Object.assign(values, x); });
  const adapter = new SafariFolderAdapter();
  await adapter.init(key);
  expect(await adapter.loadData(key)).toEqual(old);
  expect(await adapter.saveData(key, edited, old)).toBe(true);
  expect(values).toEqual({ [key]: JSON.stringify(edited), [key + '_migrated']: 'true' });
  expect(localStorage.getItem(key)).toBe(null);
});
