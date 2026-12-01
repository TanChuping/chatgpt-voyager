/**
 * Conversation walking + export pipeline.
 * Mapping-walk strategy adapted from pionxzh/chatgpt-exporter (MIT).
 * https://github.com/pionxzh/chatgpt-exporter
 */
import { extractConversationIdFromUrl } from '@/core/utils/conversationIdentity';

import {
  hasCompleteConversationMapping,
  walkMapping,
  walkMessagesPage,
} from './conversationParser';
import type {
  ApiConversation,
  ApiConversationPage,
  CapturePageInfo,
  LinearConversation,
  LinearMessage,
} from './types';

export interface CaptureEntry {
  /** Last raw payload: a full mapping, or (2026-09) the last page merged in. */
  api: ApiConversation | ApiConversationPage;
  linear: LinearConversation;
  capturedAt: number;
  /**
   * False while only part of a paginated conversation has been seen (the
   * oldest merged page still reports `has_previous_page`). Full mapping
   * captures are always complete.
   */
  complete: boolean;
}

interface ParsedPage {
  linear: LinearConversation;
  startCursor: string | null;
  hasPrevious: boolean;
}

interface PagedState {
  latest: ParsedPage | null;
  older: Map<string, ParsedPage>;
}

function isConversationPage(raw: unknown): raw is ApiConversationPage {
  return (
    !!raw && typeof raw === 'object' && Array.isArray((raw as { messages?: unknown }).messages)
  );
}

/**
 * Splice one page into what we already hold for the conversation.
 *
 * - An older page (`before=<id>`) goes right in front of `<id>`.
 * - The latest page replaces everything from its first message on: after a
 *   new reply, an edit or a branch switch ChatGPT re-fetches it, and its tail
 *   is authoritative.
 * - A latest page that shares nothing with what we hold starts over (the
 *   branch changed below the pages we had).
 */
export function mergeConversationPage(
  existing: readonly LinearMessage[],
  incoming: readonly LinearMessage[],
  page: CapturePageInfo,
): { messages: LinearMessage[]; replacedHead: boolean } {
  if (existing.length === 0) return { messages: [...incoming], replacedHead: true };
  const incomingIds = new Set(incoming.map((m) => m.messageId));
  if (page.kind === 'before') {
    const at = page.before ? existing.findIndex((m) => m.messageId === page.before) : -1;
    const insertAt = at >= 0 ? at : 0;
    return {
      messages: [
        ...existing.slice(0, insertAt).filter((m) => !incomingIds.has(m.messageId)),
        ...incoming,
        ...existing.slice(insertAt).filter((m) => !incomingIds.has(m.messageId)),
      ],
      replacedHead: insertAt === 0,
    };
  }
  const firstId = incoming[0]?.messageId;
  const at = firstId ? existing.findIndex((m) => m.messageId === firstId) : -1;
  if (at >= 0) return { messages: [...existing.slice(0, at), ...incoming], replacedHead: at === 0 };
  return { messages: [...incoming], replacedHead: true };
}

// Bound retained SPA history by conversation, never truncate a conversation.
const MAX_RESIDENT_CONVERSATIONS = 8;

export type CaptureListener = (convId: string, entry: CaptureEntry) => void;

/**
 * Receives the page-world `gv-conv-captured` events, normalises the payload,
 * and keeps an in-memory map for the export feature + cache primer to read.
 */
export class ConversationCaptureService {
  private readonly recent = new Set<string>();
  private readonly entries = new Map<string, CaptureEntry>();
  /**
   * User-facing records reconciled from the live ChatGPT page after the last
   * full API capture. Kept separately so an old replayed session payload
   * cannot silently erase newly appended/edited messages.
   */
  private readonly reconciledLinear = new Map<string, LinearConversation>();
  /** Merged pages per conversation (2026-09 paginated endpoints). */
  private readonly paged = new Map<string, PagedState>();
  private readonly listeners = new Set<CaptureListener>();
  private installed = false;

  private retain(convId: string): void {
    this.recent.delete(convId);
    this.recent.add(convId);
    if (this.recent.size <= MAX_RESIDENT_CONVERSATIONS) return;
    const activeId = extractConversationIdFromUrl(location.href);
    for (const oldId of this.recent) {
      if (oldId === activeId) continue;
      this.recent.delete(oldId);
      this.entries.delete(oldId);
      this.paged.delete(oldId);
      this.reconciledLinear.delete(oldId);
      break;
    }
  }

  install(): void {
    // Bridge from MAIN world (page hook) → ISOLATED world (this script) uses
    // `window.postMessage`, not CustomEvents. Synthetic CustomEvents do not
    // cross Chrome's MV3 world boundary even when dispatched on shared DOM
    // (document, body). `message` events from window.postMessage DO cross,
    // and we filter by our magic `__gvType` field.
    if (this.installed) return;
    this.installed = true;
    window.addEventListener('message', this.handleMessage);
    // COLD-START REPLAY: the page-world hook also stashes every capture in
    // sessionStorage. When ChatGPT's first conversation fetch fires before
    // our content script has booted, the postMessage is lost — but the
    // sessionStorage entry survives. Drain that buffer here, then clear it
    // so we don't re-ingest stale data on subsequent installs.
    this.drainSessionBuffer();
  }

  private drainSessionBuffer(): void {
    try {
      const keys: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('gv-cap-')) keys.push(k);
      }
      for (const k of keys) {
        const raw = sessionStorage.getItem(k);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as {
            convId?: string;
            data?: unknown;
            page?: CapturePageInfo;
          };
          if (parsed && typeof parsed.convId === 'string') {
            this.ingest(parsed.convId, parsed.data, parsed.page);
          }
        } catch {
          /* malformed entry — fall through to remove */
        }
        try {
          sessionStorage.removeItem(k);
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* sessionStorage unavailable — postMessage path is primary anyway */
    }
  }

  uninstall(): void {
    if (!this.installed) return;
    this.installed = false;
    window.removeEventListener('message', this.handleMessage);
  }

  /** Manually feed a payload (used by tests and by direct content-script callers). */
  ingest(convId: string, raw: unknown, page?: CapturePageInfo): CaptureEntry | null {
    if (!convId) return null;
    if (isConversationPage(raw)) return this.ingestPage(convId, raw, page ?? { kind: 'latest' });
    const api = raw as ApiConversation;
    if (!api || typeof api !== 'object' || !api.mapping || !api.current_node) return null;
    let linear: LinearConversation;
    try {
      linear = walkMapping(api);
    } catch (err) {
      console.warn('[GPT-Voyager] conversation parser failed', err);
      return null;
    }
    this.retain(convId);
    const complete = hasCompleteConversationMapping(api);
    if (page && !this.paged.has(convId)) {
      this.paged.set(convId, { latest: null, older: new Map() });
    }
    if (!complete && this.isComplete(convId)) return this.entries.get(convId) ?? null;
    const previousLatest = this.paged.get(convId)?.latest;
    if (complete && previousLatest) {
      // A late before-page may still arrive from the old branch. Without its
      // matching latest page it can only be buffered, never become current.
      const ids = new Set(linear.messages.map(message => message.messageId));
      if (previousLatest.linear.messages.some(message => !ids.has(message.messageId))) {
        this.paged.set(convId, { latest: null, older: new Map() });
      }
    }
    return this.commit(convId, api, linear, complete);
  }

  private ingestPage(
    convId: string,
    api: ApiConversationPage,
    page: CapturePageInfo,
  ): CaptureEntry | null {
    let incoming: ParsedPage;
    try {
      incoming = {
        linear: walkMessagesPage(api),
        startCursor: api.page_info?.start_cursor || api.messages[0]?.id || null,
        hasPrevious: api.page_info?.has_previous_page !== false,
      };
    } catch (err) {
      console.warn('[GPT-Voyager] conversation page parser failed', err);
      return null;
    }
    this.retain(convId);
    const state = this.paged.get(convId) ?? { latest: null, older: new Map() };
    this.paged.set(convId, state);
    if (page.kind === 'before') {
      if (!page.before) return this.entries.get(convId) ?? null;
      state.older.set(page.before, incoming);
    } else {
      state.latest = incoming;
    }

    // An older response is useful only when its request cursor connects it to
    // the latest page. A first-page response alone may have missing pages
    // between it and the current tail. Raw cursors can refer to hidden nodes.
    if (!state.latest) return null;
    const pages = [state.latest];
    const seen = new Set<string>();
    let head = state.latest;
    while (head.hasPrevious) {
      const cursor = head.startCursor;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
      const older = state.older.get(cursor);
      if (!older) break;
      pages.push(older);
      head = older;
    }
    const complete = !head.hasPrevious;

    const chain = new Map<string, LinearMessage>();
    for (const item of pages.reverse()) {
      for (const message of item.linear.messages) chain.set(message.messageId, message);
    }
    const linear = {
      ...state.latest.linear,
      id: state.latest.linear.id || convId,
      messages: Array.from(chain.values()),
    };

    const existing = this.entries.get(convId);
    if (!complete && existing?.complete && !isConversationPage(existing.api)) {
      const oldIds = new Set(existing.linear.messages.map(message => message.messageId));
      if (linear.messages.every(message => oldIds.has(message.messageId))) {
        // A replay of this full branch cannot shorten it.
        return existing;
      }
    }
    return this.commit(convId, api, linear, complete);
  }

  hasPagedCapture(convId: string): boolean {
    return this.paged.has(convId);
  }

  private commit(
    convId: string,
    api: ApiConversation | ApiConversationPage,
    linear: LinearConversation,
    complete: boolean,
  ): CaptureEntry {
    const reconciled = this.reconciledLinear.get(convId);
    if (reconciled) {
      const firstKnownId = complete ? visibleMessageIds(linear)[0] : undefined;
      const missesBeginning =
        firstKnownId && !reconciled.messages.some((message) => message.messageId === firstKnownId);
      const previous = this.entries.get(convId);
      const oldBranch = complete && previous?.complete ? visibleMessageIds(previous.linear) : [];
      const newBranch = oldBranch.length ? visibleMessageIds(linear) : [];
      // An unchanged prefix can be a replay preceding a DOM-only append.
      // A different message at a shared position proves a branch change.
      const changedBranch = newBranch.some((id, i) => i < oldBranch.length && oldBranch[i] !== id);
      if (missesBeginning || changedBranch || isCaptureAtLeastAsFresh(reconciled, linear)) {
        this.reconciledLinear.delete(convId);
      }
    }
    const entry: CaptureEntry = { api, linear, capturedAt: Date.now(), complete };
    this.entries.set(convId, entry);
    for (const cb of this.listeners) {
      try {
        cb(convId, entry);
      } catch (err) {
        console.warn('[GPT-Voyager] capture listener threw', err);
      }
    }
    return entry;
  }

  /**
   * Whether the capture for `convId` covers the whole current branch. False for
   * a paginated conversation whose older pages ChatGPT hasn't loaded yet;
   * scrolling the thread to the top makes it page them in (and us capture them).
   */
  isComplete(convId: string): boolean {
    return this.entries.get(convId)?.complete ?? false;
  }

  /** API source before any live-page reconciliation. */
  getCapturedLinear(convId: string): LinearConversation | null {
    return this.entries.get(convId)?.linear ?? null;
  }

  getLatest(convId: string): LinearConversation | null {
    return this.reconciledLinear.get(convId) ?? this.entries.get(convId)?.linear ?? null;
  }

  getEntry(convId: string): CaptureEntry | null {
    const entry = this.entries.get(convId);
    if (!entry) return null;
    const reconciled = this.reconciledLinear.get(convId);
    return reconciled ? { ...entry, linear: reconciled } : entry;
  }

  /**
   * Replace the export-facing linear snapshot after reconciling mounted live
   * messages. This does not mutate the captured raw API payload and therefore
   * cannot mislead API consumers that need the original mapping.
   */
  updateLatest(
    convId: string,
    linear: LinearConversation,
    options: { force?: boolean } = {},
  ): LinearConversation {
    const current = this.getLatest(convId);
    if (!options.force && current && isClearlyOlderLinear(linear, current)) return current;
    this.retain(convId);
    this.reconciledLinear.set(convId, linear);
    return linear;
  }

  on(event: 'captured', cb: CaptureListener): () => void {
    if (event !== 'captured') return () => undefined;
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Test-only: clear in-memory state. */
  reset(): void {
    this.recent.clear();
    this.entries.clear();
    this.paged.clear();
    this.reconciledLinear.clear();
    this.listeners.clear();
  }

  private handleMessage = (event: MessageEvent): void => {
    // We deliberately do NOT check `event.source !== window`: in Chrome MV3
    // isolated worlds, the content-script's `window` is a different object
    // from the page-world's `window`, so that check would reject every
    // legitimate hook message. We rely on the magic `__gvType` field as
    // the trust gate. Worst case if an attacker spoofs it: our parser
    // sanitises any payload that doesn't match the ApiConversation shape,
    // so they can at most pollute the in-memory capture map with garbage
    // — no XSS, no exfiltration, no privilege escalation.
    const data = event.data as
      | {
          __gvType?: string;
          payload?: { convId?: string; data?: unknown; page?: CapturePageInfo };
        }
      | undefined;
    if (!data || data.__gvType !== 'gv-conv-captured' || !data.payload) return;
    const { convId, data: convData, page } = data.payload;
    if (typeof convId !== 'string') return;
    this.ingest(convId, convData, page);
    // The MAIN hook keeps a cold-start copy even after this listener is live.
    // Consume only the exact delivered snapshot; a newer request may already
    // occupy the same slot. Keys and payload shape stay unchanged, as does
    // cold-start replay when this listener is absent.
    try {
      const slot = page?.kind === 'before' ? `${convId}@${page.before ?? ''}` : convId;
      const key = 'gv-cap-' + slot;
      if (sessionStorage.getItem(key) === JSON.stringify(data.payload)) {
        sessionStorage.removeItem(key);
      }
    } catch { /* The in-memory delivery remains usable when storage is denied. */ }
  };
}

function visibleMessageIds(linear: LinearConversation): string[] {
  return linear.messages
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => message.messageId);
}

function isCaptureAtLeastAsFresh(
  reconciled: LinearConversation,
  candidate: LinearConversation,
): boolean {
  if (
    candidate.updateTime != null &&
    reconciled.updateTime != null &&
    candidate.updateTime > reconciled.updateTime
  ) {
    return true;
  }
  const candidateIds = new Set(visibleMessageIds(candidate));
  const requiredTail = visibleMessageIds(reconciled).slice(-5);
  return requiredTail.length > 0 && requiredTail.every((id) => candidateIds.has(id));
}

/** Candidate-first ordering: true means candidate must not replace current. */
export function isClearlyOlderLinear(
  candidate: LinearConversation,
  current: LinearConversation,
): boolean {
  if (
    candidate.updateTime != null &&
    current.updateTime != null &&
    candidate.updateTime < current.updateTime
  ) {
    return true;
  }

  const candidateIds = new Set(visibleMessageIds(candidate));
  const currentIds = visibleMessageIds(current);
  if (candidateIds.size >= currentIds.length) return false;
  return currentIds.slice(-5).some((id) => !candidateIds.has(id));
}

let singleton: ConversationCaptureService | null = null;

export function getConversationCaptureService(): ConversationCaptureService {
  if (!singleton) {
    singleton = new ConversationCaptureService();
  }
  return singleton;
}

/** Test-only: reset singleton. */
export function __resetConversationCaptureServiceForTests(): void {
  singleton = null;
}
