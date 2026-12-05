/**
 * Page-world fetch/XHR hook.
 *
 * Runs in MAIN world so it can wrap ChatGPT's own `window.fetch` and
 * `XMLHttpRequest.prototype.open`. Whenever ChatGPT issues
 *   GET /backend-api/conversation/<uuid>
 * we clone the response body, parse it as JSON, and dispatch the payload via
 * a `CustomEvent('gv-conv-captured')` on `window` so the content-script-world
 * code can pick it up.
 *
 * We piggyback because the endpoint requires `Authorization: Bearer <jwt>`
 * plus several proprietary headers (oai-client-version, oai-device-id,
 * oai-session-id, x-oai-is) that aren't readable from outside ChatGPT's
 * JS runtime. ChatGPT auto-fires this fetch every time the user opens a
 * conversation, so as long as we install our wrapper before that fetch,
 * capture is silent and automatic.
 */
import { installClipboardLatexFix } from './clipboardLatexFix';
import { installFiberReader } from './fiberReader';
import { installFullConversationRequest } from './fullConversationRequest';
import { createQuotaMirror } from './quotaMirror';
import { installThreadMirror } from './threadMirror';

// Match the bare conversation endpoint only — NOT sub-resources like
// `/conversation/<uuid>/stream_status` or `/conversation/<uuid>/textdocs`,
// which also return JSON but with empty / unrelated payloads that would
// overwrite our useful capture with garbage.
const CONV_RE =
  /^\/backend-api\/conversation\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;

// ChatGPT 2026-09 pages conversations instead: the latest page from
// `/backend-api/conversations/<uuid>?num_turns=N`, each older one from
// `/backend-api/conversations/<uuid>/messages?before=<message id>`.
const PAGE_RE =
  /^\/backend-api\/conversations\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(\/messages)?$/i;

interface CaptureTarget {
  convId: string;
  /** Absent for the classic whole-conversation endpoint. */
  page?: { kind: 'latest' | 'before'; before?: string | null };
}

function extractTarget(url: string | URL | undefined | null): CaptureTarget | null {
  if (!url) return null;
  let parsed: URL;
  try { parsed = new URL(String(url), window.location.href); } catch { return null; }
  if (parsed.origin !== window.location.origin) return null;
  const full = CONV_RE.exec(parsed.pathname);
  if (full) return { convId: full[1] };
  const paged = PAGE_RE.exec(parsed.pathname);
  if (!paged) return null;
  if (!paged[2]) return { convId: paged[1], page: { kind: 'latest' } };
  const before = parsed.searchParams.get('before');
  return { convId: paged[1], page: { kind: 'before', before } };
}

// Request-start order, shared by fetch, XHR, and explicit full export. Only
// small tickets live here; this map never changes stored user data. Cursor
// pages have independent slots: a later head refresh does not prove a fork.
const MAX_CAPTURE_TICKETS = 256;
const captureTickets = new Map<string, number>();
let captureSequence = 0;
function beginCapture(target: CaptureTarget): () => boolean {
  const slot = target.page?.kind === 'before'
    ? `before:${target.convId}:${target.page.before ?? ''}`
    : `head:${target.convId}`;
  const ticket = ++captureSequence;
  captureTickets.delete(slot);
  captureTickets.set(slot, ticket);
  while (captureTickets.size > MAX_CAPTURE_TICKETS) {
    const oldest = captureTickets.keys().next().value;
    if (oldest === undefined) break;
    captureTickets.delete(oldest);
  }
  return () => captureTickets.get(slot) === ticket;
}

const SESSION_KEY_PREFIX = 'gv-cap-';

function dispatchCaptured(target: CaptureTarget, data: unknown, source: 'fetch' | 'xhr'): void {
  const { convId, page } = target;
  // Two delivery channels:
  //
  // 1. `window.postMessage` — for the LIVE case where the content-script
  //    listener is already installed when this fires. Chrome bridges
  //    postMessage between main world and isolated content-script world.
  //
  // 2. `sessionStorage` — for the COLD-START case. The page's first fetch
  //    for the conversation typically fires before our content script has
  //    booted (the script runs after the page's own bundle, despite
  //    `run_at: document_start` for the hook). A bare postMessage would be
  //    lost. By stashing the payload in sessionStorage under a magic key
  //    prefix, the content-script can re-ingest it on init, then clear.
  //    sessionStorage is shared across worlds in the same tab and dies on
  //    tab close — no cross-session pollution.
  const payload = { convId, data, source, page, capturedAt: Date.now() };
  try {
    window.postMessage({ __gvType: 'gv-conv-captured', payload }, window.location.origin);
  } catch {
    /* swallow — never break ChatGPT */
  }
  try {
    // One slot per page, so a cold start replays every page it missed.
    const slot = page?.kind === 'before' ? `${convId}@${page.before ?? ''}` : convId;
    sessionStorage.setItem(SESSION_KEY_PREFIX + slot, JSON.stringify(payload));
  } catch {
    /* quota exceeded / private mode — postMessage is still our primary */
  }
}

(function installFetchHook() {
  if ((window as unknown as { __gvFetchHooked?: boolean }).__gvFetchHooked) return;
  (window as unknown as { __gvFetchHooked?: boolean }).__gvFetchHooked = true;

  const originalFetch = window.fetch.bind(window);
  installFullConversationRequest(
    originalFetch,
    (convId, data) => dispatchCaptured({ convId }, data, 'fetch'),
    (convId) => beginCapture({ convId }),
  );
  const quotaMirror = createQuotaMirror();
  window.fetch = async function gvHookedFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    let action: ReturnType<typeof observeHighlightAction>;
    try { action = observeHighlightAction(input,init); } catch { /* optional */ }
    const quotaTicket = quotaMirror.beforeFetch(input, init);
    let target: CaptureTarget | null = null;
    let isCurrent: (() => boolean) | null = null;
    try {
      const request = typeof input === 'string' || input instanceof URL ? null : input;
      const method = init?.method ?? request?.method ?? 'GET';
      if (method.toUpperCase() === 'GET') {
        target = extractTarget(request ? request.url : input as string | URL);
        if (target) isCurrent = beginCapture(target);
      }
    } catch { /* Native fetch remains responsible for invalid arguments. */ }
    let response: Response;
    try {
      response = await originalFetch(input as RequestInfo, init);
    } catch (error) {
      quotaMirror.fetchFailed(quotaTicket);
      throw error;
    }
    quotaMirror.afterFetch(quotaTicket, response);
    try {
      if (target && isCurrent && response.ok) {
        const capturedTarget = target;
        const stillCurrent = isCurrent;
        // Clone so we don't consume the body the app needs.
        response
          .clone()
          .json()
          .then((data) => { if (stillCurrent()) dispatchCaptured(capturedTarget, data, 'fetch'); })
          .catch(() => undefined);
      }
    } catch {
      /* ignore */
    }
    void action?.(response).catch(()=>{});
    return response;
  };
})();

(function installXhrHook() {
  if ((window as unknown as { __gvXhrHooked?: boolean }).__gvXhrHooked) return;
  (window as unknown as { __gvXhrHooked?: boolean }).__gvXhrHooked = true;

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const requests = new WeakMap<XMLHttpRequest, {
    target: CaptureTarget;
    loaded: EventListener;
    isCurrent: (() => boolean) | null;
  }>();
  XMLHttpRequest.prototype.open = function gvHookedOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    const previous = requests.get(this);
    if (previous) {
      this.removeEventListener('load', previous.loaded);
      requests.delete(this);
    }
    const result = originalOpen.call(this, method, url as string, ...(rest as [boolean, string?, string?]));
    try {
      const target = method.toUpperCase() === 'GET' ? extractTarget(url) : null;
      if (target) {
        const request = { target, loaded: (() => undefined) as EventListener, isCurrent: null as (() => boolean) | null };
        const loaded: EventListener = () => {
          if (requests.get(this) !== request) return;
          requests.delete(this);
          try {
            if (this.status >= 200 && this.status < 300 && request.isCurrent?.()) {
              const text =
                this.responseType === '' || this.responseType === 'text' ? this.responseText : null;
              if (text) {
                const parsed = JSON.parse(text);
                dispatchCaptured(target, parsed, 'xhr');
              }
            }
          } catch {
            /* ignore */
          }
        };
        request.loaded = loaded;
        requests.set(this, request);
        this.addEventListener('load', loaded, { once: true });
      }
    } catch {
      /* ignore */
    }
    return result;
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function gvHookedSend(body?: Document | XMLHttpRequestBodyInit | null) {
    const request = requests.get(this);
    if (request) request.isCurrent = beginCapture(request.target);
    return originalSend.call(this, body);
  };
})();

// React-fiber fallback reader: answers `gv-fiber-request` from the isolated
// content script for conversations opened from client cache (no network
// capture). Pull-on-demand, fully guarded — see fiberReader.ts.
installFiberReader();

// Mirror ChatGPT's virtualised thread (2026-09 layout) into invisible,
// positioned DOM anchors the timeline can select. See threadMirror.ts.
installThreadMirror();

// Repair math delimiters in ChatGPT's own "copy message" output (it strips the
// backslash off \[ \] / \( \), breaking the LaTeX). Fully guarded — see
// clipboardLatexFix.ts.
installClipboardLatexFix();

import {observeHighlightAction} from './highlightSignals';
