import { beforeEach, expect, it, vi } from 'vitest';
import { PLAIN_RECOVERY_KEY as key, type RecoveryDraft } from '@/core/types/plainTextRecovery';
import { updatePlainTextRecovery as write } from '../plainTextRecovery';

let stored: Record<string, unknown>;
const slot = 'page:send:composer';
const make = (routeKey: string, text: string): RecoveryDraft => ({
  createdAt: Date.now(),
  routeKey,
  slotKey: slot,
  text,
});
const id = (draft: RecoveryDraft) => draft.routeKey + '\n' + draft.slotKey;

beforeEach(() => {
  stored = {};
  vi.mocked(chrome.storage.local.get).mockImplementation((async () => ({
    [key]: structuredClone(stored),
  })) as typeof chrome.storage.local.get);
  vi.mocked(chrome.storage.local.set).mockImplementation(async (update) => {
    stored = structuredClone(update[key]);
  });
});

it('serializes overlapping tab saves and rejects a stale removal or rewrite', async () => {
  const a = make('/c/A', 'first'),
    b = make('/c/B', 'second');
  await expect(
    Promise.all([write({ expected: null, next: a }), write({ expected: null, next: b })]),
  ).resolves.toEqual([true, true]);
  const newer = { ...a, text: 'new edit' };
  await expect(write({ expected: a, next: newer })).resolves.toBe(true);
  await expect(write({ expected: a, next: null })).resolves.toBe(false);
  await expect(write({ expected: a, next: { ...a, text: 'stale edit' } })).resolves.toBe(false);
  expect(stored).toEqual({ [id(a)]: newer, [id(b)]: b });
  await expect(write({ expected: newer, next: null })).resolves.toBe(true);
  expect(stored).toEqual({ [id(b)]: b });
});

it('retains future fields, unsupported root values and unrelated rows', async () => {
  const old = { ...make('/c/A', 'old'), opaque: ['keep'] };
  stored[id(old)] = old;
  stored['future:id'] = { unknown: [1, 2] };
  await expect(write({ expected: old, next: make('/c/A', 'new') })).resolves.toBe(true);
  expect(stored[id(old)]).toMatchObject({ text: 'new', opaque: ['keep'] });
  expect(stored['future:id']).toEqual({ unknown: [1, 2] });
  vi.mocked(chrome.storage.local.get).mockResolvedValueOnce({ [key]: 'future root' });
  vi.mocked(chrome.storage.local.set).mockClear();
  await expect(write({ expected: null, next: make('/c/B', 'unsent') })).resolves.toBe(false);
  expect(chrome.storage.local.set).not.toHaveBeenCalled();
});

it('keeps twenty live entries intact when a new slot cannot safely be saved', async () => {
  for (let i = 0; i < 20; i++) {
    const entry = make('/c/' + i, 'kept');
    stored[id(entry)] = entry;
  }
  const old = structuredClone(stored);
  await expect(write({ expected: null, next: make('/c/21', 'unsent') })).resolves.toBe(false);
  expect(stored).toEqual(old);
});
