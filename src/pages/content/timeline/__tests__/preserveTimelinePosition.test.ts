import { afterEach, expect, it, vi } from 'vitest';
import { TimelineManager } from '../manager';

const key = 'gptTimelinePosition';

function setup(initial: Record<string, unknown>) {
  const values = structuredClone(initial);
  const get = vi.fn(async () => structuredClone(values));
  const set = vi.fn(async (changes: object) => { Object.assign(values, changes); });
  vi.stubGlobal('chrome', { storage: { sync: { get, set } } });
  const manager = new TimelineManager() as unknown as {
    ui: { timelineBar: HTMLElement }; applyStoredPosition(value: unknown): void;
    savePosition(): Promise<void>;
  };
  const bar = document.createElement('div');
  manager.ui.timelineBar = bar;
  vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 80, 20, 200));
  return { manager, values, set, get, bar };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it.each([
  { top: 10, left: 20, custom: ['keep'] },
  { version: 1, top: 10, left: 20, custom: ['keep'] },
])('displays historical pixels and edits just their two coordinates', async (old) => {
  const { manager, values, set, bar } = setup({ [key]: old });
  manager.applyStoredPosition(old);
  expect(bar.style.top).toBe('10px');
  expect(bar.style.left).toBe('20px');
  expect(set).not.toHaveBeenCalled();
  await manager.savePosition();
  expect(values[key]).toEqual({ ...old, top: 80, left: 100 });
});
it('keeps restored v2 metadata and computes percentages at the end of drag', async () => {
  const old = { version: 2, topPercent: 1, leftPercent: 2, metadata: { scale: 4 } };
  const { manager, values } = setup({ [key]: old });
  await manager.savePosition();
  expect(values[key]).toEqual({ ...old, topPercent: 80 / innerHeight * 100, leftPercent: 100 / innerWidth * 100 });
});
it.each([null, 'unrecognized', { version: 3, top: 7, left: 3 }, { version: 2, leftPercent: '20' }])(
  'leaves an existing unsupported value intact', async old => {
    const { manager, values, set } = setup({ [key]: old });
    manager.applyStoredPosition(old);
    await manager.savePosition();
    expect(set).not.toHaveBeenCalled();
    expect(values[key]).toEqual(old);
  });
it('uses v2 only for a proven absent key', async () => {
  const { manager, values, get, set } = setup({});
  get.mockRejectedValueOnce(new Error('storage unavailable'));
  await manager.savePosition();
  expect(set).not.toHaveBeenCalled();
  await manager.savePosition();
  expect(values[key]).toMatchObject({ version: 2 });
});
it('a pointer release without movement does not create or rewrite the stored position', () => {
  const { manager, get, set } = setup({});
  const drag = manager as unknown as { endBarDrag(event: Event): void };
  drag.endBarDrag(new Event('pointerup'));
  expect(get).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
});
