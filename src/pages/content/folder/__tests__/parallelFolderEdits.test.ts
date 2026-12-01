import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderManager } from '../manager';
import type { Folder, FolderData } from '../types';

vi.mock('@/utils/i18n', () => ({
  getTranslationSync: (key: string) => key, getTranslationSyncUnsafe: (key: string) => key,
  initI18n: () => Promise.resolve(),
}));

interface EditableManager {
  data: FolderData;
  loadData(): Promise<void>;
  saveData(): Promise<boolean>;
  reloadFoldersFromStorage(): Promise<boolean>;
  destroy(): void;
  storage: { saveData(key: string, value: FolderData, expected?: FolderData): Promise<boolean> };
}
const row = (id: string): Folder => ({ id, name: id, parentId: null, isExpanded: false,
  createdAt: 1, updatedAt: 1, sortIndex: 0 });
const empty = (): FolderData => ({ folders: [row('a'), row('b')], folderContents: { a: [], b: [] } });
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

describe('editing shared legacy gvFolderData from live managers', () => {
  let value: FolderData;
  let get: ReturnType<typeof vi.fn>;
  let left: EditableManager;
  let right: EditableManager;
  beforeEach(async () => {
    localStorage.clear();
    value = empty();
    get = vi.fn(async () => ({ gvFolderData: structuredClone(value) }));
    vi.stubGlobal('chrome', { storage: { local: { get, set: async (change: { gvFolderData: FolderData }) => {
      value = structuredClone(change.gvFolderData);
    } } } });
    let next = Promise.resolve();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_name: string, callback: () => Promise<unknown>) => {
        const run = next.then(callback); next = run.then(() => {}, () => {}); return run;
      },
    } });
    left = new FolderManager() as unknown as EditableManager;
    right = new FolderManager() as unknown as EditableManager;
    await Promise.all([left.loadData(), right.loadData()]);
  });
  afterEach(() => {
    left.destroy(); right.destroy(); vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'locks'); document.body.replaceChildren(); localStorage.clear();
  });

  it('keeps edits on different records when both tabs start from the same snapshot', async () => {
    left.data.folders[0].instructions = 'Tab A instructions';
    right.data.folders[1].name = 'B renamed';
    expect(await Promise.all([left.saveData(), right.saveData()])).toEqual([true, true]);
    expect(value.folders[0].instructions).toBe('Tab A instructions');
    expect(value.folders[1].name).toBe('B renamed');
  });

  it('combines independent fields of the same record and retains old unknown fields', async () => {
    Object.assign(left.data.folders[0], { historicalProperty: 'older extension' });
    right.data.folders[0].instructions = 'other tab edit';
    await left.saveData(); await right.saveData();
    expect(value.folders[0]).toMatchObject({ historicalProperty: 'older extension', instructions: 'other tab edit' });
  });

  it('does not silently replace another tab’s new instructions with a conflicting note', async () => {
    left.data.folders[0].instructions = 'A text';
    right.data.folders[0].instructions = 'B text';
    expect(await left.saveData()).toBe(true);
    expect(await right.saveData()).toBe(false);
    expect(value.folders[0].instructions).toBe('A text');
    expect(right.data.folders[0].instructions).toBe('B text');
  });

  it('does not apply an old asynchronous reload on top of a later edit', async () => {
    const gate = deferred();
    const before = structuredClone(value);
    get.mockImplementationOnce(async () => { await gate.promise; return { gvFolderData: before }; });
    const load = right.reloadFoldersFromStorage();
    right.data.folders[0].instructions = 'new unsaved text';
    const saved = right.saveData();
    gate.release();
    await load; await saved;
    expect(right.data.folders[0].instructions).toBe('new unsaved text');
  });
  it('preserves both existing divergent legacy copies when a fresh user edit cannot be based on both', async () => {
    const hostOnly = structuredClone(value);
    hostOnly.folders[0].name = 'Older unmirrored change';
    localStorage.setItem('gvFolderData', JSON.stringify(hostOnly));
    left.data.folders[1].name = 'A new edit';
    expect(await left.saveData()).toBe(false);
    expect(JSON.parse(localStorage.getItem('gvFolderData')!)).toEqual(hostOnly);
    expect(value.folders[1].name).toBe('b');
    expect(left.data.folders[1].name).toBe('A new edit');
  });

  it.each([true, false])('handles an external edit between queued saves (same field %s)', async same => {
    const entered = deferred();
    const resume = deferred();
    const save = left.storage.saveData.bind(left.storage);
    vi.spyOn(left.storage, 'saveData').mockImplementationOnce(async (...args) => {
      const result = await save(...args);
      entered.release();
      await resume.promise;
      if (same) value.folders[0].name = 'outside';
      else value.folders[0].instructions = 'outside';
      return result;
    });

    left.data.folders[0].name = 'first';
    const pending = left.saveData();
    await entered.promise;
    left.data.folders[0].name = 'second';
    const queued = left.saveData();
    resume.release();
    expect(await pending).toBe(!same);
    await queued;
    expect(value.folders[0].name).toBe(same ? 'outside' : 'second');
    if (!same) expect(value.folders[0].instructions).toBe('outside');
  });
});
