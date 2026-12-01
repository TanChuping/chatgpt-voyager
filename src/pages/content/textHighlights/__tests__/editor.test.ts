import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HIGHLIGHTS_PREFIX, readHighlights } from '../anchors';
import { jumpToSavedHighlight, startTextHighlights } from '../index';

vi.mock('@/utils/i18n', () => ({ getTranslationSync: (key: string) => key }));

const legacyMarkup =
  '<div data-message-id="message" data-message-author-role="assistant"><p class="markdown">one two</p></div>';
const key = HIGHLIGHTS_PREFIX + 'test-highlight';
let registry: Map<string, Set<Range>>;
let stop: (() => void) | undefined;
const originalRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');

beforeEach(() => {
  registry = new Map();
  vi.stubGlobal('CSS', { ...globalThis.CSS, highlights: registry });
  vi.stubGlobal(
    'Highlight',
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 200, 20);
  history.replaceState(null, '', '/c/test-highlight');
});

afterEach(() => {
  stop?.();
  stop = undefined;
  localStorage.clear();
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
  if (originalRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', originalRect);
  else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  vi.unstubAllGlobals();
});

function mount(markup: string) {
  stop?.();
  document.body.innerHTML = `<main><div class="thread-scroll-container">${markup}</div></main>`;
  stop = startTextHighlights();
}

function selectQuote() {
  const paragraph = document.querySelector('p')!;
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  paragraph.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}

it.each([
  ['legacy', legacyMarkup, 'message'],
  [
    'native user',
    '<div data-turn-key="user-turn"><div data-chatgpt-search-unit-key="unit:user" data-chatgpt-search-message-ids="user-id"><p data-user-message-bubble="true">one two</p></div></div>',
    'user-id',
  ],
  [
    'native assistant',
    '<div data-turn-key="user-turn"><div data-chatgpt-search-unit-key="unit:assistant" data-chatgpt-search-message-ids="tool-id"><div data-chatgpt-selection-message-id="answer-id"><p data-markdown-text-style="">one two</p></div></div></div>',
    'answer-id',
  ],
  [
    'turn fallback',
    '<div data-turn-key="user-turn"><p data-markdown-text-style="">one two</p></div>',
    'turn:user-turn:assistant',
  ],
])('persists, remounts, edits, and deletes a %s highlight', (_, markup, messageId) => {
  mount(markup);
  const click = (key: string) => {
    const button = [...document.querySelectorAll('button')].find(
      (node) => node.textContent === key || node.getAttribute('aria-label') === key,
    );
    expect(button).toBeDefined();
    button!.click();
  };

  selectQuote();
  click('textHighlightAdd');
  expect(document.querySelector('textarea')!.hidden).toBe(true);
  click('textHighlightNote');
  expect(document.querySelector('textarea')!.hidden).toBe(false);
  document.querySelector('textarea')!.value = 'First note';
  click('textHighlightSave');
  expect(readHighlights(key)).toMatchObject([
    { messageId, quote: 'one two', color: 'yellow', note: 'First note' },
  ]);

  stop?.();
  stop = undefined;
  expect(registry.size).toBe(0);
  mount(markup);
  expect([...registry.get('gv-text-yellow')!][0].toString()).toBe('one two');
  const scroller = document.querySelector('.thread-scroll-container')!;
  jumpToSavedHighlight('test-highlight', new URL(location.href), readHighlights(key)[0]);
  expect(scroller.scrollTop).toBe(10);

  selectQuote();
  click('textHighlightEdit');
  const blue = document.querySelector<HTMLInputElement>('.gv-hl-palette input[value="blue"]')!;
  blue.click();
  expect(blue.checked).toBe(true);
  expect([...registry.get('gv-draft-blue')!][0].toString()).toBe('one two');
  expect(readHighlights(key)[0].color).toBe('yellow');
  document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
  expect(registry.has('gv-draft-blue')).toBe(false);
  expect(registry.get('gv-text-yellow')!.size).toBe(1);
  selectQuote();
  click('textHighlightEdit');
  document.querySelector<HTMLInputElement>('.gv-hl-palette input[value="blue"]')!.click();
  document.querySelector('textarea')!.value = 'Changed note';
  click('textHighlightSave');
  expect(readHighlights(key)).toMatchObject([{ color: 'blue', note: 'Changed note' }]);
  expect(registry.get('gv-text-yellow')!.size).toBe(0);
  expect(registry.get('gv-text-blue')!.size).toBe(1);

  selectQuote();
  click('textHighlightEdit');
  click('textHighlightDelete');
  expect(readHighlights(key)).toEqual([]);
  expect(registry.get('gv-text-blue')!.size).toBe(0);

  stop?.();
  stop = undefined;
  history.replaceState(null, '', '/c/another-chat');
  mount(markup);
  selectQuote();
  click('textHighlightAdd');
  const selectedColor = () => document.querySelector<HTMLInputElement>('input:checked')?.value;
  expect(selectedColor()).toBe('blue');
  document.querySelector<HTMLInputElement>('input[value="pink"]')!.click();
  document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
  selectQuote();
  click('textHighlightAdd');
  expect(selectedColor()).toBe('blue');
  document.querySelector<HTMLInputElement>('input[value="green"]')!.click();
  click('textHighlightSave');
  expect(readHighlights(HIGHLIGHTS_PREFIX + 'another-chat')[0].color).toBe('green');
  history.replaceState(null, '', '/c/test-highlight');
  selectQuote();
  click('textHighlightAdd');
  expect(selectedColor()).toBe('green');
});

const baseline = {
  id: 'h1',
  messageId: 'message',
  quote: 'one two',
  start: 0,
  end: 7,
  note: 'before',
  color: 'yellow',
  updatedAt: 1,
};

function openEditor(records: unknown[]) {
  localStorage.setItem(key, JSON.stringify(records));
  mount(legacyMarkup);
  selectQuote();
  document.querySelector<HTMLButtonElement>('.gv-hl-chip')!.click();
  document.querySelector('textarea')!.value = 'my open draft';
}

it('edits a supported note without deleting unrelated opaque entries', () => {
  const unknown = { id: 'future', color: 'violet', note: 'preserve historical note' };
  openEditor([unknown, baseline]);
  document.querySelector<HTMLButtonElement>('.gv-hl-save')!.click();
  expect(JSON.parse(localStorage.getItem(key)!)).toContainEqual(unknown);
  expect(JSON.parse(localStorage.getItem(key)!)).toContainEqual(
    expect.objectContaining({ id: 'h1', note: 'my open draft' }),
  );
});

it.each([
  ['external edit', [{ ...baseline, note: 'other tab', updatedAt: 2 }]],
  ['external delete', []],
])('preserves both durable data and the open draft after %s', (_, remote) => {
  openEditor([baseline]);
  localStorage.setItem(key, JSON.stringify(remote));
  window.dispatchEvent(new StorageEvent('storage', { key }));
  document.querySelector<HTMLButtonElement>('.gv-hl-save')!.click();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(remote);
  expect(document.querySelector('textarea')?.value).toBe('my open draft');
  expect(document.querySelector('.gv-hl-panel [role="alert"]')).not.toBeNull();
});

it('does not replace a malformed value with an apparently empty conversation', () => {
  openEditor([]);
  localStorage.setItem(key, 'invalid');
  document.querySelector<HTMLButtonElement>('.gv-hl-save')!.click();
  expect(localStorage.getItem(key)).toBe('invalid');
  expect(document.querySelector('textarea')?.value).toBe('my open draft');
});
