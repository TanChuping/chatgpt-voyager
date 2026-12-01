import { afterEach, expect, it, vi } from 'vitest';
import { StarredMessagesService } from '../StarredMessagesService';
import { hostStarKeys, readHostStars } from '../hostStars';
import { TimelineManager } from '../manager';

const id = 'gpt:conv:A';
const url = location.origin + '/c/A';
const original = url + '?old=1';
const [key, route, legacy] = hostStarKeys(id, original);
const row = { conversationId: id, conversationUrl: original, turnId: 'target', starredAt: 1 };

function worker(options: { rejectRemove?: boolean; tabs?: object[] } = {}) {
  const commands: string[] = [];
  const executeScript = vi.fn(async () => [{ result: [] }]);
  vi.stubGlobal('chrome', { runtime: { sendMessage: (message: { type: string }, respond: (val: object) => void) => {
    commands.push(message.type);
    if (message.type === 'gv.starred.getAll') respond({ ok: true, data: { messages: { [id]: [row] } } });
    else respond({ ok: !options.rejectRemove, removed: true, added: true });
  } }, tabs: { query: vi.fn(async () => options.tabs ?? []) }, scripting: { executeScript } });
  return { commands, executeScript };
}
afterEach(() => {
  localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

it('removes just this turn in real matching URL aliases, including an older query, before restart', async () => {
  const { commands } = worker();
  const other = hostStarKeys('gpt:conv:B', location.origin + '/c/B')[0];
  localStorage.setItem(other, '["target"]');
  localStorage.setItem(route, '["one","target","one"]');
  localStorage.setItem(legacy, '["target","two"]');
  await StarredMessagesService.removeStarredMessage(id, 'target', url);
  expect(commands).toEqual(['gv.starred.getAll', 'gv.starred.remove']);
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem(other)).toBe('["target"]');
  expect(localStorage.getItem(route)).toBe('["one","one"]');
  expect(localStorage.getItem(legacy)).toBe('["two"]');
  expect(readHostStars(hostStarKeys(id, original))).toEqual(new Set(['one', 'two']));
});
it('supports explicitly adding to an old-only record in place', async () => {
  worker();
  localStorage.setItem(legacy, '["previous","previous"]');
  await StarredMessagesService.addStarredMessage({ ...row, content: 'new' });
  expect(localStorage.getItem(key)).toBe(null);
  expect(localStorage.getItem(legacy)).toBe('["previous","previous","target"]');
});
it('refuses an unknown coexisting source before modifying any record or shared index', async () => {
  const { commands } = worker();
  localStorage.setItem(route, '["target"]');
  localStorage.setItem(key, '{"v":9,"future":["target"]}');
  await expect(StarredMessagesService.removeStarredMessage(id, 'target', url)).rejects.toThrow();
  expect(commands).not.toContain('gv.starred.remove');
  expect(localStorage.getItem(route)).toBe('["target"]');
  expect(localStorage.getItem(key)).toBe('{"v":9,"future":["target"]}');
});
it('restores host bytes when a shared write rejects', async () => {
  worker({ rejectRemove: true });
  localStorage.setItem(legacy, '[  "target", "keep" ]');
  await expect(StarredMessagesService.removeStarredMessage(id, 'target', url)).rejects.toThrow();
  expect(localStorage.getItem(legacy)).toBe('[  "target", "keep" ]');
});
it('keeps shared data when popup has no open origin and targets an existing tab when available', async () => {
  const foreign = 'https://chatgpt.com/c/A';
  const unavailable = worker();
  await expect(StarredMessagesService.removeStarredMessage(id, 'target', foreign)).rejects.toThrow();
  expect(unavailable.commands).not.toContain('gv.starred.remove');
  const ready = worker({ tabs: [{ id: 8 }] });
  await StarredMessagesService.removeStarredMessage(id, 'target', foreign);
  expect(ready.executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 8 } }));
  expect(ready.commands).toContain('gv.starred.remove');
});
it('combines canonical, old hash and shared records for display without changing stored bytes', async () => {
  history.replaceState(null, '', original);
  const manager = new TimelineManager({ conversationUrl: original }) as unknown as {
    conversationId: string; starred: Set<string>; loadStars(): Promise<void>;
    applySharedStarredData(data: unknown): void;
  };
  manager.conversationId = id;
  localStorage.setItem(key, '[]');
  localStorage.setItem(legacy, '[ "only-host" ]');
  await manager.loadStars();
  manager.applySharedStarredData({ messages: { [id]: [row] } });
  expect(manager.starred).toEqual(new Set(['only-host', 'target']));
  manager.applySharedStarredData({ messages: { [id]: { version: 3 } } });
  expect(manager.starred).toEqual(new Set(['only-host', 'target']));
  expect(localStorage.getItem(legacy)).toBe('[ "only-host" ]');
  expect(localStorage.getItem(key)).toBe('[]');
});
it('displays the old official domain by native ID and never matches an unrelated origin', async () => {
  const { findMatchingStarredMessages } = await import('../starredLookup');
  const current = 'https://chatgpt.com/c/A';
  const historical = { ...row, content: '', conversationUrl: 'https://chat.openai.com/c/A' };
  const unrelated = { ...historical, turnId: 'other', conversationUrl: 'https://example.test/c/A' };
  const data = { messages: { [id]: [historical, unrelated] } };
  expect(findMatchingStarredMessages(data, id, current).messages).toEqual([historical]);
});
it('keeps the shared index when one proven official host is unavailable', async () => {
  const commands: string[] = [];
  const query = vi.fn(async (filter: {url: string}) => filter.url.startsWith('https://chatgpt.com/') ? [{id: 6}] : []);
  const executeScript = vi.fn(async () => [{ result: [] }]);
  vi.stubGlobal('chrome', { runtime: { sendMessage: (msg: {type: string}, reply: (v: object) => void) => {
    commands.push(msg.type);
    reply({ ok: true, data: { messages: { old: [{ ...row, conversationUrl: 'https://chat.openai.com/c/A' }] } } });
  } }, tabs: { query }, scripting: { executeScript } });
  await expect(StarredMessagesService.removeStarredMessage(id, 'target', 'https://chatgpt.com/c/A')).rejects.toThrow();
  expect(query).toHaveBeenCalledWith({url:'https://chat.openai.com/*'});
  expect(commands).not.toContain('gv.starred.remove');
});
