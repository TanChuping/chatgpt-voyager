import { StorageKeys } from '@/core/types/common';
import { extractConversationIdFromUrl as route } from '@/core/utils/conversationIdentity';

import { findActiveConversationRoot } from '../chatgptDom';
import type { TextHighlight } from './anchors';
import { HIGHLIGHTS_PREFIX, readHighlights } from './anchors';
import { getHighlightConversationTitle } from './history';
import { copy, isPermanent } from './management';

type Pending = {
  source: string;
  target: string;
  boundary: string;
  ids: Set<string>;
  records: TextHighlight[];
  draft?: string;
  user?: string;
  entry?: string;
  since: number;
  final?: string;
};
const entry = () =>
  (window as Window & { navigation?: { currentEntry?: { key: string } } }).navigation?.currentEntry
    ?.key;
const enabled = async () => {
  const { default: browser } = await import('webextension-polyfill');
  const k = StorageKeys.HIGHLIGHT_BRANCH_COPY;
  return (await browser.storage.sync.get(k))[k] !== false;
};
export function startInheritance() {
  let p: Pending | undefined,
    stopped = false,
    generation = 0,
    timer: number | undefined;
  const clear = () => {
    window.clearInterval(timer);
    p = undefined;
  };
  function tick() {
    if (!p) return;
    const id = route(location.href),
      age = Date.now() - p.since;
    if (!id || age > 3600000 || (!p.draft && age > 20000)) return clear();
    if (id === p.source) {
      if (p.draft) clear();
      return;
    }
    if (id === p.draft && p.entry && entry() === p.entry) return;
    const root = findActiveConversationRoot();
    const hasSource =
      root &&
      Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/c/"]')).some(
        (a) => a.origin === location.origin && route(a.href) === p?.source,
      );
    const boundary = root?.querySelector(
      '[data-message-id="' +
        p.boundary +
        '"],[data-chatgpt-selection-message-id="' +
        p.boundary +
        '"]',
    );
    if (/^local-chatgpt%3a/i.test(id)) {
      if (p.final || (p.draft && p.draft !== id)) return clear();
      if (!hasSource || !boundary) return;
      p.draft = id;
      p.entry = entry();
      const next = Array.from(root!.querySelectorAll<HTMLElement>('[data-message-id]')).find(
        (e) =>
          (e.dataset.messageAuthorRole === 'user' ||
            e.dataset.chatgptSearchUnitKey?.endsWith(':user')) &&
          boundary.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING &&
          !p!.ids.has(e.dataset.messageId!),
      );
      if (next && isPermanent(next.dataset.messageId!)) p.user = next.dataset.messageId;
      return;
    }
    if (!isPermanent(id) || (p.final && id !== p.final)) return clear();
    if (id !== p.target) {
      if (!p.draft) return clear();
      if (!p.final) {
        p.final = id;
        p.since = Date.now();
      }
      if (Date.now() - p.since > 20000) return clear();
      // The draft history entry must have been replaced, or its new user message must survive.
      if (
        !(p.entry && entry() === p.entry) &&
        !(p.user && root?.querySelector('[data-message-id="' + p.user + '"]'))
      )
        return;
      if (!hasSource || !boundary) return;
    }
    const snapshot = p,
      token = generation;
    clear();
    void enabled()
      .then((ok) => {
        if (ok && !stopped && generation === token && route(location.href) === id)
          copy(snapshot.source, id, snapshot.records, getHighlightConversationTitle(id), true);
      })
      .catch(() => {});
  }
  function receive(e: MessageEvent) {
    if (
      e.source !== window ||
      e.origin !== location.origin ||
      e.data?.__gvType !== 'gv-highlight-branch'
    )
      return;
    const { source, target, boundary, ids } = e.data;
    if (
      ![source, target, boundary].every((x) => typeof x === 'string' && isPermanent(x)) ||
      !Array.isArray(ids) ||
      ids.length > 50000 ||
      !ids.includes(boundary)
    )
      return;
    const token = ++generation;
    clear();
    const set = new Set<string>(ids);
    const records = readHighlights(HIGHLIGHTS_PREFIX + source).filter((r) => set.has(r.messageId));
    if (!records.length) return;
    void enabled()
      .then((ok) => {
        if (stopped || generation !== token || !ok) return;
        p = { source, target, boundary, ids: set, records, since: Date.now() };
        timer = window.setInterval(tick, 350);
        tick();
      })
      .catch(() => {});
  }
  window.addEventListener('message', receive);
  return () => {
    stopped = true;
    clear();
    window.removeEventListener('message', receive);
  };
}
