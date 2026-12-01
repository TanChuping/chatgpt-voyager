import {
  buildConversationIdFromUrl,
  buildLegacyConversationIdFromUrl,
  buildRouteConversationIdFromUrl,
} from '@/core/utils/conversationIdentity';
import { TIMELINE_STARS_PREFIX } from './timelinePrivateStorage';

export function hostStarKeys(id: string, url: string): string[] {
  return [...new Set([id, buildConversationIdFromUrl(url), buildRouteConversationIdFromUrl(url),
    buildLegacyConversationIdFromUrl(url)].filter(Boolean).map(value => TIMELINE_STARS_PREFIX + value))];
}

export function readHostStars(keys: string[]): Set<string> {
  const ids = new Set<string>();
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every(id => typeof id === 'string')) {
        for (const id of parsed) ids.add(id);
      }
    } catch { /* Leave unrecognized source bytes available to their owner. */ }
  }
  return ids;
}

type HostEdit = { key: string; before: string | null; after: string };
type Action = 'add' | 'remove' | 'undo';

/** Also injected into an already-open same-origin tab by the popup. Keep this
 * function self-contained. Only explicit user actions call it. */
function editHostStars(origin: string, keys: string[], id: string, action: Action, undo: HostEdit[]) {
  if (location.origin !== origin || !['https:', 'http:'].includes(location.protocol)) {
    throw new Error('star_host_unavailable');
  }
  const restore = (edits: HostEdit[]) => {
    for (const edit of edits) {
      // An intervening host edit owns its new value.
      if (localStorage.getItem(edit.key) !== edit.after) continue;
      if (edit.before === null) localStorage.removeItem(edit.key);
      else localStorage.setItem(edit.key, edit.before);
    }
  };
  if (action === 'undo') { restore(undo); return []; }

  // Inspect *every* matching source before modifying any of them.
  const stored = keys.map(key => {
    const raw = localStorage.getItem(key);
    if (raw === null) return { key, raw, ids: [] as string[] };
    const ids: unknown = JSON.parse(raw);
    if (!Array.isArray(ids) || !ids.every(turn => typeof turn === 'string')) {
      throw new Error('star_host_unknown');
    }
    return { key, raw, ids: ids as string[] };
  });
  const edits: HostEdit[] = [];
  if (action === 'add' && !stored.some(row => row.ids.includes(id))) {
    const row = stored.find(source => source.raw !== null) ?? stored[0];
    edits.push({ key: row.key, before: row.raw, after: JSON.stringify([...row.ids, id]) });
  } else if (action === 'remove') {
    for (const row of stored.filter(source => source.ids.includes(id))) {
      edits.push({ key: row.key, before: row.raw, after: JSON.stringify(row.ids.filter(turn => turn !== id)) });
    }
  }
  const done: HostEdit[] = [];
  try {
    for (const edit of edits) {
      if (localStorage.getItem(edit.key) !== edit.before) throw new Error('star_host_changed');
      localStorage.setItem(edit.key, edit.after);
      done.push(edit);
    }
  } catch (error) {
    restore(done);
    throw error;
  }
  return done;
}

export async function beginHostStarEdit(url: string, keys: string[], id: string, action: 'add' | 'remove') {
  const origin = new URL(url).origin;
  let run: (op: Action, undo: HostEdit[]) => Promise<HostEdit[]>;
  if (location.origin === origin) {
    run = async (op, undo) => editHostStars(origin, keys, id, op, undo);
  } else {
    if (!/^https?:\/\//.test(origin) || !chrome.tabs?.query || !chrome.scripting?.executeScript) {
      throw new Error('star_host_unavailable');
    }
    const tabs = await chrome.tabs.query({ url: origin + '/*' });
    const tabId = tabs.find(tab => !tab.discarded && tab.id !== undefined)?.id;
    if (tabId === undefined) throw new Error('star_host_unavailable');
    run = async (op, undo) => {
      const result = await chrome.scripting.executeScript({
        target: { tabId }, func: editHostStars, args: [origin, keys, id, op, undo],
      });
      if (!Array.isArray(result[0]?.result)) throw new Error('star_host_unavailable');
      return result[0].result;
    };
  }
  const changes = await run(action, []);
  return async () => { if (changes.length) await run('undo', changes); };
}
