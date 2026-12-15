import { afterEach, describe, expect, it, vi } from 'vitest';

import { StorageKeys } from '@/core/types/common';

import { BOOTSTRAP_SETTING_KEYS, createLazyFeatureDefinitions } from '../../bootstrap/features';
import { VISUAL_ROOT_SELECTOR, startVisualWidthAdjuster, stopVisualWidthAdjuster } from '../index';

const WIDTH = StorageKeys.VISUAL_WIDTH;
const ENABLED = StorageKeys.VISUAL_WIDTH_ENABLED;
const style = () => document.getElementById('gpt-voyager-visual-width');
const roots = () => Array.from(document.querySelectorAll(VISUAL_ROOT_SELECTOR), (el) => el.id);

function bridge() {
  let read!: (values: Record<string, unknown>) => void;
  let change!: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
  const removeListener = vi.fn();
  const set = vi.fn();
  vi.stubGlobal('chrome', {
    storage: {
      sync: {
        get: (_keys: string[], callback: typeof read) => { read = callback; },
        set,
      },
      onChanged: {
        addListener: (listener: typeof change) => { change = listener; },
        removeListener,
      },
    },
  });
  const stop = startVisualWidthAdjuster();
  return { read, change, set, stop, removeListener };
}

afterEach(() => {
  stopVisualWidthAdjuster();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('visual width', () => {
  it('requires explicit opt-in even when a width exists and chat width is enabled', () => {
    const feature = createLazyFeatureDefinitions({ getFolderManager: async () => null })
      .find((entry) => entry.id === 'visual-width')!;
    expect(BOOTSTRAP_SETTING_KEYS).toEqual(expect.arrayContaining([WIDTH, ENABLED]));
    expect(feature.isEnabled?.({})).toBe(false);
    expect(feature.isEnabled?.({ [WIDTH]: 45, [StorageKeys.CHAT_WIDTH_ENABLED]: true })).toBe(false);
    expect(feature.isEnabled?.({ [ENABLED]: true })).toBe(true);
  });

  it('limits only outer visuals, including streaming boxes, without mutating message nodes', () => {
    const { read, change } = bridge();
    document.body.innerHTML = `
      <article data-message-author-role="assistant">
        <div data-dil-response>
          <p>Prose</p><table><tbody><tr><td>Markdown</td></tr></tbody></table>
          <pre><code>Code</code></pre><img alt="ordinary">
          <div data-d-component="box"><p>Layout</p></div>
          <div data-d-component="grid"><div data-d-component="card"></div></div>
          <div><div id="flow" data-d-component="card" style="width: 120px">
            <div data-d-component="box"><div data-d-component="row"></div></div>
          </div></div>
          <div id="demo" data-d-component="card"><div data-d-component="table"></div></div>
          <div id="image" data-d-component="box"><img data-d-component="svg"></div>
          <div id="list" data-d-component="box"><div data-d-component="row"></div></div>
          <pre><div data-d-component="card"></div></pre>
          <form><div data-d-component="card"></div></form>
          <div data-message-author-role="user"><div data-d-component="card"></div></div>
        </div>
        <div data-d-component="card"></div>
      </article>
      <div data-chatgpt-search-unit-key="thread:assistant"><div data-dil-response id="new"></div></div>
      <article data-message-author-role="user">
        <div data-dil-response><div data-d-component="card"></div></div>
      </article>`;
    read({ [ENABLED]: true });
    const sheet = style()!;
    expect(sheet.textContent).toContain(VISUAL_ROOT_SELECTOR);
    expect(sheet.textContent).toContain('max-width: min(100%, var(--gv-visual-limit, 60cqi))');
    expect(sheet.textContent).toContain('margin-inline: auto');
    expect(sheet.textContent).not.toMatch(/(^|[;{])\s*width\s*:/);
    expect(roots()).toEqual(['flow', 'demo', 'image', 'list']);
    document.getElementById('new')!.innerHTML = `
      <div id="bars" data-d-component="box"><div data-d-component="box">
        <div data-d-component="row"><div data-d-component="box"></div></div>
      </div></div>`;
    expect(roots()).toEqual(['flow', 'demo', 'image', 'list', 'bars']);
    const html = document.body.innerHTML;
    change({ [ENABLED]: { newValue: false } }, 'sync');
    expect(style()).toBeNull();
    expect(document.body.innerHTML).toBe(html);
  });

  it('keeps newer settings, removes the sheet on switch deletion and ignores stale callbacks', () => {
    const { read, change, set, stop, removeListener } = bridge();
    change({ [WIDTH]: { newValue: 48 } }, 'sync');
    read({ [WIDTH]: 65, [ENABLED]: true });
    const first = style()!;
    expect(first.textContent).toContain('--gv-visual-pane-limit: 48cqi');
    change({ [WIDTH]: { newValue: 40 } }, 'local');
    expect(first.textContent).toContain('48cqi');
    change({ [WIDTH]: { newValue: 42 } }, 'sync');
    expect(style()).toBe(first);
    expect(first.textContent).toContain('42cqi');
    change({ [ENABLED]: { oldValue: true } }, 'sync');
    expect(style()).toBeNull();
    change({ [ENABLED]: { newValue: true } }, 'sync');
    expect(style()?.textContent).toContain('42cqi');
    stop();
    expect(removeListener).toHaveBeenCalledWith(change);
    read({ [ENABLED]: true });
    change({ [ENABLED]: { newValue: true } }, 'sync');
    expect(style()).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });
});
