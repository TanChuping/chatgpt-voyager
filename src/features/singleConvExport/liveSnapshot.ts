import { DOMContentExtractor } from '../export/services/DOMContentExtractor';
import { findActiveConversationRoot } from '@/pages/content/chatgptDom';

import type { LinearConversation, LinearMessage } from '../conversationApi/types';
import { isSimpleVisibleMessage } from './simpleFilter';

export const EXPORT_TAIL_COMPARE_SIZE = 5;

export interface LiveConversationMessage {
  host: HTMLElement;
  message: LinearMessage;
  order: number;
  /**
   * 2026-09 layout: the exchange's `data-turn-key` (its user message id).
   * Mounted rows change as the virtual list scrolls, so callers that merge
   * several collections re-order by the thread-mirror anchors at the end.
   */
  turnKey?: string;
}

export type TailReconciliationKind = 'fresh' | 'incremental' | 'rebuild';

export interface TailReconciliation {
  kind: TailReconciliationKind;
  liveTail: LiveConversationMessage[];
  changed: LiveConversationMessage[];
  unchangedAnchors: number;
  sharedIdAnchors: number;
}

const LIVE_MESSAGE_SELECTOR = '[data-message-id][data-message-author-role]';
const RICH_CONTENT_SELECTOR = 'p, br, a, code, pre, table, li, strong, em, [role="math"], .katex, [data-math-source]';
const NON_CONTENT_SELECTOR = [
  'button',
  'script',
  'style',
  'svg',
  '[aria-hidden="true"]',
  '[data-gv-export-pick]',
  '.gv-export-pick-checkbox',
  '.gv-export-msg-selector',
].join(',');

function normalizeRole(raw: string | null): LinearMessage['role'] | null {
  const role = (raw || '').toLowerCase();
  if (role === 'user') return 'user';
  if (role === 'assistant' || role === 'model') return 'assistant';
  return null;
}

function pickContentRoot(host: HTMLElement, role: LinearMessage['role']): HTMLElement {
  const selectors =
    role === 'user'
      ? [
          '[data-message-content]',
          '.user-message-bubble-color',
          '.whitespace-pre-wrap',
          'message-content',
        ]
      : [
          '[data-message-content]',
          'message-content',
          '.markdown-main-panel',
          '.markdown',
          '.prose',
        ];

  for (const selector of selectors) {
    const candidate = host.querySelector<HTMLElement>(selector);
    if (candidate) return candidate;
  }
  return host;
}

function readContentText(host: HTMLElement, role: LinearMessage['role']): string {
  const root = pickContentRoot(host, role);
  if (role === 'assistant' && root.querySelector(RICH_CONTENT_SELECTOR)) {
    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('button, script, style, [data-gv-export-pick], .gv-export-pick-checkbox').forEach(node => node.remove());
    // Reuse the exporter that preserves semantic links, code and KaTeX in
    // newly mounted replies. Its per-call traversal leaves the live host alone.
    clone.classList.add('markdown');
    return DOMContentExtractor.extractAssistantContent(clone).text;
  }
  if (!root.querySelector(NON_CONTENT_SELECTOR)) {
    return (root.textContent || '').replace(/\u00a0/g, ' ').trim();
  }
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(NON_CONTENT_SELECTOR).forEach((node) => node.remove());
  return (clone.textContent || '').replace(/\u00a0/g, ' ').trim();
}

function readCreateTime(host: HTMLElement): number | null {
  const raw =
    host.getAttribute('data-message-timestamp') ||
    host.querySelector('time')?.getAttribute('datetime') ||
    '';
  if (!raw) return null;
  const numeric = Number(raw);
  if (Number.isFinite(numeric)) return numeric > 10_000_000_000 ? numeric / 1000 : numeric;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed / 1000 : null;
}

const THREAD_ROW_SELECTOR = '[data-turn-key]';
const THREAD_ANCHOR_SELECTOR = '[data-gv-thread-anchor]';

/** Exchange index by turn key, from the thread-mirror anchors (every loaded exchange). */
export function readThreadTurnOrder(
  root: ParentNode | null = findActiveConversationRoot(),
): Map<string, number> {
  const order = new Map<string, number>();
  if (!root) return order;
  root.querySelectorAll(THREAD_ANCHOR_SELECTOR).forEach((anchor, index) => {
    const key = anchor.getAttribute('data-gv-thread-anchor');
    if (key && !order.has(key)) order.set(key, index);
  });
  return order;
}

/** Position of a message within the whole thread, given the exchange order. */
export function threadMessageOrder(
  turnOrder: ReadonlyMap<string, number>,
  turnKey: string | undefined,
  role: LinearMessage['role'],
): number | null {
  const index = turnKey ? turnOrder.get(turnKey) : undefined;
  return index === undefined ? null : index * 2 + (role === 'user' ? 0 : 1);
}

function readOrder(host: HTMLElement, fallback: number): number {
  const turn = host.closest<HTMLElement>('[data-testid^="conversation-turn-"]');
  const testId = turn?.getAttribute('data-testid') || '';
  const match = /conversation-turn-(\d+)/i.exec(testId);
  if (match) return Number(match[1]);

  const raw =
    host.getAttribute('data-turn') ||
    turn?.getAttribute('data-turn') ||
    host.closest<HTMLElement>('[data-turn]')?.getAttribute('data-turn');
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function createLiveMessage(
  host: HTMLElement,
  fallbackOrder: number,
  turnOrder: ReadonlyMap<string, number>,
): LiveConversationMessage | null {
  const id = host.getAttribute('data-message-id')?.trim();
  const role = normalizeRole(host.getAttribute('data-message-author-role'));
  if (!id || !role) return null;

  const text = readContentText(host, role);
  const attachmentNames = Array.from(
    host.querySelectorAll<HTMLElement>('[data-testid*="attachment"], a[download]'),
  )
    .map((node) => node.getAttribute('download') || node.textContent || '')
    .map((name) => name.trim())
    .filter(Boolean);

  const turnKey = host.closest(THREAD_ROW_SELECTOR)?.getAttribute('data-turn-key') ?? undefined;
  return {
    host,
    order: threadMessageOrder(turnOrder, turnKey, role) ?? readOrder(host, fallbackOrder),
    turnKey,
    message: {
      turnId: id,
      messageId: id,
      role,
      authorName: null,
      text,
      attachments: Array.from(new Set(attachmentNames)).map((name) => ({ name })),
      createTime: readCreateTime(host),
      contentType: 'text',
      channel: role === 'assistant' ? 'final' : null,
    },
  };
}

export function collectLiveConversationMessages(
  root: ParentNode | null = findActiveConversationRoot(),
): LiveConversationMessage[] {
  if (!root) return [];
  const byId = new Map<string, LiveConversationMessage>();
  const hosts: HTMLElement[] = [];
  if (root instanceof HTMLElement && root.matches(LIVE_MESSAGE_SELECTOR)) hosts.push(root);
  hosts.push(...Array.from(root.querySelectorAll<HTMLElement>(LIVE_MESSAGE_SELECTOR)));
  const turnOrder = readThreadTurnOrder(root);
  hosts.forEach((host, index) => {
    const live = createLiveMessage(host, index, turnOrder);
    if (!live) return;
    byId.set(live.message.messageId, live);
  });
  return Array.from(byId.values()).sort((a, b) => a.order - b.order);
}

/**
 * Canonical text used only for stale-cache comparison. ChatGPT's API contains
 * Markdown source while the DOM contains rendered text, so syntax-only
 * punctuation and whitespace cannot be treated as a modification.
 */
export function normalizeExportComparisonText(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[^\n]*\n?/g, '')
    .replace(/[`*_>#~\-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function areExportMessagesEquivalent(a: LinearMessage, b: LinearMessage): boolean {
  if (a.messageId !== b.messageId || a.role !== b.role) return false;
  const aText = normalizeExportComparisonText(a.text || '');
  const bText = normalizeExportComparisonText(b.text || '');
  if (aText !== bText) return false;
  const aAttachments = a.attachments
    .map((item) => item.name)
    .sort()
    .join('\n');
  const bAttachments = b.attachments
    .map((item) => item.name)
    .sort()
    .join('\n');
  // DOM attachment labels are not guaranteed to be mounted. Only compare them
  // when both sources supplied evidence.
  return !aAttachments || !bAttachments || aAttachments === bAttachments;
}

export function reconcileExportTail(
  cached: LinearConversation | null,
  liveMessages: LiveConversationMessage[],
  tailSize = EXPORT_TAIL_COMPARE_SIZE,
): TailReconciliation {
  const liveTail = liveMessages.slice(-tailSize);
  if (!cached) {
    return {
      kind: 'rebuild',
      liveTail,
      changed: liveTail,
      unchangedAnchors: 0,
      sharedIdAnchors: 0,
    };
  }
  if (liveTail.length === 0) {
    return { kind: 'fresh', liveTail, changed: [], unchangedAnchors: 0, sharedIdAnchors: 0 };
  }

  const cachedById = new Map(cached.messages.map((message) => [message.messageId, message]));
  const changed: LiveConversationMessage[] = [];
  let unchangedAnchors = 0;
  let sharedIdAnchors = 0;
  for (const live of liveTail) {
    const cachedMessage = cachedById.get(live.message.messageId);
    if (cachedMessage) sharedIdAnchors += 1;
    if (cachedMessage && areExportMessagesEquivalent(cachedMessage, live.message)) {
      unchangedAnchors += 1;
    } else {
      changed.push(live);
    }
  }

  // Message identity is the ordering/completeness anchor. API Markdown and
  // rendered DOM text can legitimately differ (especially formula-heavy
  // replies), so a same-id text mismatch is an incremental modification, not
  // proof that the entire cached tail belongs to an obsolete branch.
  if (sharedIdAnchors === 0) {
    return { kind: 'rebuild', liveTail, changed, unchangedAnchors, sharedIdAnchors };
  }
  if (changed.length > 0) {
    return { kind: 'incremental', liveTail, changed, unchangedAnchors, sharedIdAnchors };
  }
  return { kind: 'fresh', liveTail, changed, unchangedAnchors, sharedIdAnchors };
}

/** A mounted answer to the same user exchange can replace its previous branch.
 * An unseen later question or a virtual window without a user anchor is not proof.
 */
export function hasConflictingLiveAnswer(
  api: LinearConversation | null,
  mounted: LiveConversationMessage[],
): boolean {
  if (!api || mounted.length === 0) return false;
  const answers = new Map<string, Set<string>>();
  let userId: string | undefined;
  for (const message of api.messages) {
    if (message.role === 'user') userId = message.messageId;
    else if (userId && isSimpleVisibleMessage(message)) {
      const known = answers.get(userId) ?? new Set<string>();
      known.add(message.messageId);
      answers.set(userId, known);
    }
  }
  userId = undefined;
  for (const item of mounted) {
    if (item.message.role === 'user') userId = item.message.messageId;
    else {
      const owner = item.turnKey ?? userId;
      const known = owner ? answers.get(owner) : undefined;
      if (known && !known.has(item.message.messageId)) return true;
    }
  }
  return false;
}

function preserveRicherFields(cached: LinearMessage, live: LinearMessage): LinearMessage {
  return {
    ...cached,
    text: live.text,
    attachments: live.attachments.length > 0
      ? live.attachments.map(item => cached.attachments.find(previous => previous.name === item.name) ?? item)
      : cached.attachments,
    createTime: live.createTime ?? cached.createTime,
  };
}

/** Merge live user-facing records using nearby live IDs as ordering anchors. */
export function mergeLiveConversationMessages(
  cached: LinearConversation,
  liveMessages: LiveConversationMessage[],
  apiSource?: LinearConversation | null,
): LinearConversation {
  const sourceById = new Map(apiSource?.messages.map(message => [message.messageId, message]));
  const knownIndex = new Map(cached.messages.map((message, index) => [message.messageId, index]));
  const updated = [...cached.messages];
  const sorted = [...liveMessages].sort((a, b) => a.order - b.order);
  const mountedById = new Map(sorted.map(live => [live.message.messageId, live]));
  const insertions = new Map<number, LinearMessage[]>();
  let previousIndex: number | undefined;
  let pending: LinearMessage[] = [];

  const flush = (nextIndex: number) => {
    if (!pending.length) return;
    const slot = previousIndex === undefined ? nextIndex : previousIndex + 1;
    const earlier = insertions.get(slot);
    if (earlier) {
      for (const message of pending) earlier.push(message);
    } else {
      insertions.set(slot, pending);
    }
    pending = [];
  };

  for (const [id, live] of mountedById) {
    const index = knownIndex.get(id);
    if (index === undefined) {
      pending.push(live.message);
      continue;
    }
    flush(index);
    previousIndex = index;
    const existing = updated[index];
    if (areExportMessagesEquivalent(existing, live.message)) continue;

    const source = sourceById.get(id);
    if (source?.role === 'assistant' && source.text &&
        live.host.querySelector(RICH_CONTENT_SELECTOR)) {
      // Only a verbatim source prefix establishes an extension. A prefix of
      // flattened glyphs is insufficient evidence to replace API markup.
      if (!live.message.text.startsWith(source.text)) {
        updated[index] = source;
        continue;
      }
    }
    updated[index] = preserveRicherFields(existing, live.message);
  }
  flush(updated.length);
  if (!insertions.size) return { ...cached, messages: updated };

  const result: LinearMessage[] = [];
  for (let index = 0; index <= updated.length; index++) {
    for (const message of insertions.get(index) ?? []) result.push(message);
    if (index < updated.length) result.push(updated[index]);
  }
  return { ...cached, messages: result };
}

export function rebuildConversationFromLive(
  cached: LinearConversation | null,
  convId: string,
  title: string,
  liveMessages: LiveConversationMessage[],
): LinearConversation {
  const messages = [...liveMessages].sort((a, b) => a.order - b.order).map((item) => item.message);
  const times = messages
    .map((message) => message.createTime)
    .filter((value): value is number => value != null && Number.isFinite(value));
  return {
    id: cached?.id || convId,
    title: cached?.title || title || 'Untitled conversation',
    createTime: cached?.createTime ?? (times.length > 0 ? Math.min(...times) : null),
    updateTime: cached?.updateTime ?? (times.length > 0 ? Math.max(...times) : null),
    messages,
  };
}
