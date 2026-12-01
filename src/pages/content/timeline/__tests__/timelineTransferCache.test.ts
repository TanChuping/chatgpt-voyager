import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  TIMELINE_STARS_PREFIX,
  TIMELINE_TEXT_PINS_PREFIX,
  getTimelinePrivateItemSync,
  resetTimelinePrivateStorageForTests,
  setTimelinePrivateItem,
} from '../timelinePrivateStorage';

describe('revisiting a conversation after another tab has restored it', () => {
  afterEach(() => {
    resetTimelinePrivateStorageForTests();
    vi.unstubAllGlobals();
  });

  it.each([TIMELINE_TEXT_PINS_PREFIX, TIMELINE_STARS_PREFIX])(
    'reads current %s data when the active conversation missed its storage event',
    async (prefix) => {
      const storage = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      });
      const key = prefix + 'chat-a';
      const original = JSON.stringify(['before']);
      const restored = JSON.stringify(['before', 'restored']);
      await setTimelinePrivateItem(key, original);
      expect(getTimelinePrivateItemSync(key)).toBe(original);

      // Browser storage is shared. The tab now viewing B ignores A's storage events.
      storage.set(key, restored);
      expect(getTimelinePrivateItemSync(key)).toBe(restored);
      storage.delete(key);
      expect(getTimelinePrivateItemSync(key)).toBeNull();
    },
  );
});
