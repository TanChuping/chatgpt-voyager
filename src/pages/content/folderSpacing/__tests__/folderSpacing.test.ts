import { afterEach, describe, expect, it, vi } from 'vitest';

import { startFolderSpacingAdjuster, stopFolderSpacingAdjuster } from '../index';

const css = () => document.getElementById('gv-folder-spacing-style')?.textContent;

function start(stored: unknown) {
  vi.mocked(chrome.storage.sync.get).mockImplementation(((_keys, callback) =>
    callback({ gvFolderSpacing: stored })) as typeof chrome.storage.sync.get);
  startFolderSpacingAdjuster();
  return vi.mocked(chrome.storage.onChanged.addListener).mock.lastCall![0];
}

afterEach(() => {
  stopFolderSpacingAdjuster();
  vi.clearAllMocks();
});

describe('ChatGPT folder row spacing', () => {
  it.each([
    ['invalid', 0, 6],
    [-4, 0, 5],
    [2, 0, 6],
    [10, 8, 10],
    [30, 14, 13],
  ])('renders stored spacing %s without rewriting it', (stored, gap, padding) => {
    start(stored);
    expect(css()).toContain('.gv-folder-list');
    expect(css()).toContain('.gv-folder-conversation');
    expect(css()).toContain(`gap: ${gap}px`);
    expect(css()).toContain(`padding-top: ${padding}px`);
    expect(css()).toContain(`padding-bottom: ${padding}px`);
    expect(chrome.storage.sync.set).not.toHaveBeenCalled();
  });

  it('updates from the sync key and preserves styling until page exit', () => {
    const changed = start(2);
    changed({ gvFolderSpacing: { newValue: 8 } }, 'local');
    changed({ gvAIStudioFolderSpacing: { newValue: 8 } }, 'sync');
    expect(css()).toContain('gap: 0px');
    changed({ gvFolderSpacing: { newValue: 8 } }, 'sync');
    expect(css()).toContain('gap: 6px');
    window.dispatchEvent(new Event('beforeunload'));
    expect(css()).toContain('gap: 6px');
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    expect(css()).toBeUndefined();
  });
});
