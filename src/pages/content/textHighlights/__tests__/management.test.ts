import { afterEach, expect, it, vi } from 'vitest';

import { branchSignal, observeHighlightAction } from '../../../pageWorld/highlightSignals';
import { HIGHLIGHTS_PREFIX, type TextHighlight, readHighlights } from '../anchors';
import { matchingMounted } from '../index';
import { copy, deleted, manage, restore } from '../management';

const uuid = (n: number) => '11111111-1111-1111-1111-11111111111' + n;
const a = uuid(1),
  b = uuid(2),
  end = uuid(3);
const k = HIGHLIGHTS_PREFIX;
const r: TextHighlight = {
  id: 'old',
  messageId: end,
  start: 0,
  end: 2,
  quote: 'ok',
  color: 'blue',
  note: 'memo',
  updatedAt: 1,
};
const set = (id: string, x: unknown) => localStorage.setItem(k + id, JSON.stringify(x));
const get = (id: string) => JSON.parse(localStorage.getItem(k + id)!);
afterEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});
it('limits branch to the selected ancestry, rejects missing and cyclic paths', () => {
  const node = (id: string, parent: string | null) => ({
    parent,
    message: { id, author: { role: 'assistant' } },
  });
  const c = {
    conversation_id: b,
    current_node: end,
    mapping: {
      [end]: node(end, 'before'),
      before: node('before', null),
      sibling: node('sibling', 'before'),
      after: node('after', end),
    },
  };
  expect(branchSignal(a, end, c)?.ids).toEqual([end, 'before']);
  c.mapping.before.parent = 'missing';
  expect(branchSignal(a, end, c)).toBeUndefined();
  c.mapping.before.parent = end;
  expect(branchSignal(a, end, c)).toBeUndefined();
});
it('copies old notes independently, keeps source byte-for-byte, preserves unknown fields and never overwrites target', () => {
  const old = { ...r, future: true };
  set(a, [old, null]);
  const original = localStorage.getItem(k + a);
  copy(a, b, [old], 'branch', true);
  const [saved] = readHighlights(k + b);
  expect(saved).toMatchObject({
    future: true,
    conversationTitle: 'branch',
    note: 'memo',
    color: 'blue',
    messageId: end,
  });
  expect(saved.id).not.toEqual(old.id);
  manage(b, [saved], 'changed');
  copy(a, b, [old]);
  expect(get(b)).toHaveLength(1);
  expect(get(b)[0].note).toBe('changed');
  expect(localStorage.getItem(k + a)).toBe(original);
  manage(a, [old]);
  expect(get(a)).toEqual([null]);
  expect(get(b)[0].note).toBe('changed');
});
it('stale edits and deletes leave storage unchanged, group removal preserves new or unreadable records', () => {
  const other = { ...r, id: 'new' };
  set(a, [r, other, null]);
  expect(() => manage(a, [{ ...r, note: '' }])).toThrow();
  expect(get(a)).toEqual([r, other, null]);
  manage(a, [r]);
  expect(get(a)).toEqual([other, null]);
  set(a, [r]);
  manage(a, [r]);
  restore(a, r);
  expect(get(a)).toEqual([r]);
});
it('refuses damaged targets, duplicate ids or failed writes', () => {
  set(a, [r]);
  localStorage.setItem(k + b, 'bad');
  expect(() => copy(a, b, [r])).toThrow();
  expect(localStorage.getItem(k + b)).toBe('bad');
  set(a, [r, r]);
  expect(() => manage(a, [r])).toThrow();
  set(a, [r]);
  set(b, []);
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw Error();
  });
  expect(() => copy(a, b, [r])).toThrow();
  expect(get(a)).toEqual([r]);
  expect(get(b)).toEqual([]);
});
it('manual catch-up matches active message and exact excerpt only', () => {
  const msg = (id: string) =>
    '<div data-message-id="' + id + '" data-message-author-role="user">ok</div>';
  document.body.innerHTML =
    '<main data-app-shell-active-page="false">' +
    msg(end) +
    '</main><main data-app-shell-active-page="true">' +
    msg(a) +
    '</main>';
  expect(matchingMounted([r])).toEqual([]);
  document.body.innerHTML = '<main>' + msg(end) + '</main>';
  expect(matchingMounted([r, { ...r, quote: 'no' }])).toEqual([r]);
});
it('only a successful individual deletion marks its own group and leaves records alone', async () => {
  set(a, [r]);
  set(b, [r]);
  const path = '/backend-api/conversation/id/' + a;
  const obs = observeHighlightAction(path, { method: 'DELETE' })!;
  await obs(new Response('{}', { status: 403 }));
  await obs(new Response('{"success":false}'));
  await observeHighlightAction(path, { method: 'PATCH', body: '{"is_archived":true}' })!(
    new Response('{}'),
  );
  expect(deleted(a)).toBe(false);
  await obs(new Response('{}'));
  expect(deleted(a)).toBe(true);
  expect(deleted(b)).toBe(false);
  expect(get(a)).toEqual([r]);
});
