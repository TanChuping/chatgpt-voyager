import { afterEach, expect, it, vi } from 'vitest';
import { findMatchingStarredMessages } from '../starredLookup';
import { TimelineManager } from '../manager';
import { StarredMessagesService } from '../StarredMessagesService';
import type { StarredMessagesData } from '../starredTypes';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

function legacy(chat: string): StarredMessagesData {
  return { messages: { old: [{ conversationId:'old', turnId: 'turn-' + chat, content: 'saved',
    conversationUrl: location.origin + '/c/' + chat, starredAt: 1 }] } };
}
function start() {
  history.replaceState(null, '', '/c/A');
  const manager = new TimelineManager({ conversationUrl: location.href }) as unknown as {
    conversationId: string; syncStarredFromService(): Promise<void>; starred: Set<string>
  };
  manager.conversationId = 'gpt:conv:A';
  return manager;
}

it('reads legacy stars for display without asking the worker to rewrite any bucket', async () => {
  const manager = start();
  vi.spyOn(StarredMessagesService,'getAllStarredMessages').mockResolvedValue(legacy('A'));
  const commands = vi.fn((_message, callback) => callback({ok: true, messages: []}));
  vi.stubGlobal('chrome', { ...chrome, runtime: { ...chrome.runtime, sendMessage: commands } });
  await manager.syncStarredFromService();
  expect([...manager.starred]).toEqual(['turn-A']);
  expect(commands).not.toHaveBeenCalled();
});

it('does not adopt B or send a reconciliation for A after A loses the page', async () => {
  const manager = start();
  let resolve!: (value: StarredMessagesData) => void;
  vi.spyOn(StarredMessagesService,'getAllStarredMessages').mockReturnValue(new Promise(r => resolve = r));
  const commands = vi.fn((_message, callback) => callback({ok: true, messages: []}));
  vi.stubGlobal('chrome', { ...chrome, runtime: { ...chrome.runtime, sendMessage: commands } });
  const loading = manager.syncStarredFromService();
  history.replaceState(null, '', '/c/B');
  resolve(legacy('B'));
  await loading;
  expect(commands).not.toHaveBeenCalled();
  expect(manager.starred.size).toBe(0);
});

it('displays the newest matching turn across stable and historical query aliases', () => {
  const url = 'https://chatgpt.com/c/A';
  const base = { conversationId: 'gpt:conv:A', conversationUrl: url, turnId: 'same', starredAt: 1, content: 'old' };
  const newer = { ...base, conversationId: 'old-id', conversationUrl: url + '?old=1', starredAt: 2, content: 'newer' };
  const data = { messages: { 'gpt:conv:A': [base], 'old-id': [newer] } };
  const result = findMatchingStarredMessages(data, 'gpt:conv:A', url + '?current=1');
  expect(result.messages).toEqual([newer]);
  expect(result.sourceConversationIds.sort()).toEqual(['gpt:conv:A', 'old-id']);
});
