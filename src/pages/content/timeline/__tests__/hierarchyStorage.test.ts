import { afterEach, expect, it, vi } from 'vitest';

import { TimelineManager } from '../manager';
import { StorageKeys } from '@/core/types/common';
import type { TimelineHierarchyData } from '@/pages/content/timeline/hierarchyTypes';

import {
  filterTimelineHierarchyByRouteScope,
  getTimelineHierarchyStorageKey,
  getTimelineHierarchyStorageKeysToRead,
  resolveTimelineHierarchyDataForStorageScope,
} from '../hierarchyStorage';

it('resolves the shared hierarchy key across account routes', () => {
  const data: TimelineHierarchyData = {
    conversations: {
      old: {
        conversationUrl: 'https://chatgpt.com/c/old',
        levels: { one: 2 },
        collapsed: [],
        updatedAt: 1,
      },
    },
  };
  expect(getTimelineHierarchyStorageKey()).toBe(StorageKeys.TIMELINE_HIERARCHY);
  expect(getTimelineHierarchyStorageKeysToRead()).toEqual([StorageKeys.TIMELINE_HIERARCHY]);
  const stored = resolveTimelineHierarchyDataForStorageScope({
    [StorageKeys.TIMELINE_HIERARCHY]: data,
  });
  expect(filterTimelineHierarchyByRouteScope(stored)).toEqual(data);
});

const id = 'gpt:conv:a';
const levels = 'gptTimelineLevels:' + id;
const collapsed = 'gptTimelineCollapsed:' + id;
const key = 'gptTimelineHierarchy';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

function harness(aggregate?: unknown) {
  let value = aggregate;
  const local = {
    get: vi.fn(async () => (value === undefined ? {} : { [key]: structuredClone(value) })),
    set: vi.fn(async (items) => {
      value = structuredClone(items[key]);
    }),
  };
  vi.stubGlobal('chrome', { storage: { local } });
  const manager = new TimelineManager() as unknown as {
    conversationId: string;
    markerLevels: Map<string, number>;
    loadTimelineHierarchyFromExtensionStorage(): Promise<void>;
    setMarkerLevel(turnId: string, level: number): void;
  };
  manager.conversationId = id;
  return { manager, local };
}

it('opens an old conversation without deleting or copying either host key', async () => {
  const { manager, local } = harness();
  localStorage.setItem(levels, '{"one":2}');
  localStorage.setItem(collapsed, '["one"]');
  await manager.loadTimelineHierarchyFromExtensionStorage();
  expect(manager.markerLevels.get('one')).toBe(2);
  expect(localStorage.getItem(levels)).toBe('{"one":2}');
  expect(localStorage.getItem(collapsed)).toBe('["one"]');
  expect(local.set).not.toHaveBeenCalled();
  manager.setMarkerLevel('two', 3);
  await vi.waitFor(() =>
    expect(JSON.parse(localStorage.getItem(levels)!)).toEqual({
      one: 2,
      two: 3,
    }),
  );
  expect(local.set).not.toHaveBeenCalled();
});

it('preserves a conflicting historical host copy byte-for-byte on open', async () => {
  const { manager, local } = harness({
    conversations: {
      [id]: {
        levels: { active: 3 },
        collapsed: [],
        conversationUrl: 'https://chatgpt.com/c/a',
        updatedAt: 12,
      },
    },
  });
  localStorage.setItem(levels, '{ "historical": 2 }');
  await manager.loadTimelineHierarchyFromExtensionStorage();
  expect(manager.markerLevels.get('active')).toBe(3);
  expect(localStorage.getItem(levels)).toBe('{ "historical": 2 }');
  expect(local.set).not.toHaveBeenCalled();
});
