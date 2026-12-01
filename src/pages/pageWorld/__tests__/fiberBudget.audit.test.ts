import { afterEach, beforeAll, expect, it, vi } from 'vitest';

import { installFiberReader } from '../fiberReader';

const hook = window as unknown as { __gvReadFiberConversation: () => Array<{ id: string; text: string }> };
beforeAll(() => installFiberReader());
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; });

function seed(messages: unknown[]) {
  document.body.innerHTML = '<main></main>';
  const main = document.querySelector('main') as unknown as Record<string, unknown>;
  main.__reactFiber$audit = { memoizedState: messages };
}
function message(n: number) {
  return {
    id: `22222222-2222-2222-2222-${String(n).padStart(12, '0')}`,
    author: { role: 'user' }, content: { parts: ['message ' + n] },
  };
}

it('consults the shared deadline inside one large fiber state, preserving already read turns', () => {
  let modeledMilliseconds = 0;
  const messages = Array.from({ length: 1200 }, (_, i) => {
    const entry = message(i);
    const id = entry.id;
    Object.defineProperty(entry, 'id', { enumerable: true, get: () => {
      modeledMilliseconds += 5;
      return id;
    } });
    return entry;
  });
  seed(messages);
  vi.spyOn(performance, 'now').mockImplementation(() => modeledMilliseconds);
  const result = hook.__gvReadFiberConversation();
  expect(result.length).toBeGreaterThan(0);
  // This is a deterministic clock model, not a real Chrome timing claim.
  expect(modeledMilliseconds).toBeLessThan(500);
  expect(result.length).toBeLessThan(messages.length);
  expect(result[0].text).toBe('message 0');
});

it('keeps ordinary small cached conversations complete', () => {
  seed([message(1), message(2), message(3)]);
  expect(hook.__gvReadFiberConversation().map((turn) => turn.text)).toEqual([
    'message 1', 'message 2', 'message 3',
  ]);
});

it('abandons an unfinished multi-part prompt without caching its truncated text', () => {
  let modeledMilliseconds = 0;
  const entry = message(2);
  entry.content.parts = Array.from({ length: 1000 }, (_, i) => String(i));
  entry.content.parts.forEach((value, index, parts) => {
    Object.defineProperty(parts, index, { get: () => { modeledMilliseconds += 5; return value; } });
  });
  seed([message(1), entry]);
  vi.spyOn(performance, 'now').mockImplementation(() => modeledMilliseconds);
  expect(hook.__gvReadFiberConversation().map((turn) => turn.text)).toEqual(['message 1']);
  expect(modeledMilliseconds).toBeLessThan(600);
});

it('leaves oversized fallback prompts absent and never extracts assistant bodies', () => {
  const large = message(1);
  large.content.parts = ['x'.repeat(1_000_001)];
  const assistant = { ...message(2), author: { role: 'assistant' } };
  seed([large, assistant, message(3)]);
  expect(hook.__gvReadFiberConversation().map((turn) => turn.text)).toEqual(['message 3']);
});
