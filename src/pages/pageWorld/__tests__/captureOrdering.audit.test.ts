import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationCaptureService } from '../../../features/conversationApi/ConversationCaptureService';
import type { CapturePageInfo } from '../../../features/conversationApi/ConversationCaptureService';

vi.mock('../clipboardLatexFix', () => ({ installClipboardLatexFix: vi.fn() }));
vi.mock('../fiberReader', () => ({ installFiberReader: vi.fn() }));
vi.mock('../threadMirror', () => ({ installThreadMirror: vi.fn() }));
vi.mock('../fullConversationRequest', () => ({ installFullConversationRequest: vi.fn() }));
vi.mock('../quotaMirror', () => ({ createQuotaMirror: () => ({
  beforeFetch: () => null, afterFetch: () => undefined, fetchFailed: () => undefined,
}) }));

const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const url = (id = A) => `/backend-api/conversation/${id}`;
const page = (cursor?: string) => `/backend-api/conversations/${A}${cursor ? '/messages?before=' + cursor : '?num_turns=20'}`;
const flags = window as unknown as Record<string, unknown>;
let nativeFetch: ReturnType<typeof vi.fn>;
let events: Array<{ convId: string; data: { label: string } }>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function payloadResponse(data: unknown): Response {
  return { ok: true, clone: () => ({ json: async () => data }) } as Response;
}
function response(label: string): Response { return payloadResponse({ label }); }
async function drain() { for (let i = 0; i < 8; i++) await Promise.resolve(); }

class FakeXhr extends EventTarget {
  status = 200;
  responseType = '';
  responseText = '';
  response: unknown;
  open(_method: string, _url: string | URL, ..._rest: unknown[]) { return undefined; }
  send(_body?: unknown) { return undefined; }
  finish(label: string) {
    this.responseText = JSON.stringify({ label });
    this.response = { label };
    this.dispatchEvent(new Event('load'));
  }
}
const fakeNativeOpen = FakeXhr.prototype.open;
const fakeNativeSend = FakeXhr.prototype.send;

describe('MAIN capture order and native request non-interference', () => {
  beforeEach(async () => {
    vi.resetModules();
    delete flags.__gvFetchHooked;
    delete flags.__gvXhrHooked;
    sessionStorage.clear();
    events = [];
    nativeFetch = vi.fn();
    FakeXhr.prototype.open = fakeNativeOpen;
    FakeXhr.prototype.send = fakeNativeSend;
    vi.stubGlobal('fetch', nativeFetch);
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.spyOn(window, 'postMessage').mockImplementation((message) => {
      if (message.__gvType === 'gv-conv-captured') events.push(message.payload);
    });
    await import('../conversationHook');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete flags.__gvFetchHooked;
    delete flags.__gvXhrHooked;
    sessionStorage.clear();
  });

  it('does not publish an older full response after a newer request for that conversation', async () => {
    const old = deferred<Response>();
    const latest = deferred<Response>();
    nativeFetch.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    const olderCall = window.fetch(url());
    const newerCall = window.fetch(url());
    const newerResponse = response('new');
    latest.resolve(newerResponse);
    expect(await newerCall).toBe(newerResponse);
    await drain();
    const oldResponse = response('old');
    old.resolve(oldResponse);
    expect(await olderCall).toBe(oldResponse);
    await drain();
    expect(events.map((event) => event.data.label)).toEqual(['new']);
    expect(JSON.parse(sessionStorage.getItem('gv-cap-' + A)!).data.label).toBe('new');
  });

  it('checks order after JSON parsing, while retaining independent conversations', async () => {
    const oldJson = deferred<unknown>();
    nativeFetch.mockResolvedValueOnce({ ok: true, clone: () => ({ json: () => oldJson.promise }) })
      .mockResolvedValueOnce(response('other')).mockResolvedValueOnce(response('new'));
    await window.fetch(url());
    await window.fetch(url(B));
    await window.fetch(url());
    oldJson.resolve({ label: 'old-json' });
    await drain();
    expect(events.map((event) => [event.convId, event.data.label])).toEqual([[B, 'other'], [A, 'new']]);
  });

  it('does not capture non-GET or cross-origin lookalike endpoints', async () => {
    nativeFetch.mockResolvedValue(response('unrelated'));
    await window.fetch(url(), { method: 'POST' });
    await window.fetch('https://unrelated.example' + url());
    await drain();
    expect(events).toEqual([]);
  });

  it('does not suppress distinct older pages in one branch', async () => {
    const left = deferred<Response>();
    nativeFetch.mockResolvedValueOnce(response('latest')).mockReturnValueOnce(left.promise)
      .mockResolvedValueOnce(response('older-two'));
    await window.fetch(page());
    const firstPage = window.fetch(page('one'));
    await window.fetch(page('two'));
    left.resolve(response('older-one'));
    await firstPage;
    await drain();
    expect(events.map((event) => event.data.label)).toEqual(['latest', 'older-two', 'older-one']);
  });

  it('retains a cursor page begun before a later head refresh for downstream branch validation', async () => {
    const oldPage = deferred<Response>();
    nativeFetch.mockReturnValueOnce(oldPage.promise).mockResolvedValueOnce(response('new-head'));
    const oldCall = window.fetch(page('old-cursor'));
    await window.fetch(page());
    oldPage.resolve(response('cursor-page'));
    await oldCall;
    await drain();
    expect(events.map((event) => event.data.label)).toEqual(['new-head', 'cursor-page']);
  });

  it('keeps the original response even if its clone cannot be read', async () => {
    const original = { ok: true, clone: () => { throw new Error('Body already used'); } } as unknown as Response;
    nativeFetch.mockResolvedValue(original);
    expect(await window.fetch(url())).toBe(original);
    expect(events).toEqual([]);
  });

  it('reopening one XHR neither duplicates capture nor keeps the old conversation target', () => {
    const xhr = new XMLHttpRequest() as unknown as FakeXhr;
    xhr.open('GET', url());
    xhr.send();
    xhr.finish('first');
    xhr.open('GET', url(B));
    xhr.send();
    xhr.finish('second');
    expect(events.map((event) => [event.convId, event.data.label])).toEqual([[A, 'first'], [B, 'second']]);
    xhr.open('GET', '/not-a-conversation');
    xhr.send();
    xhr.finish('unrelated');
    expect(events).toHaveLength(2);
  });

  it('coordinates XHR and fetch requests for the same conversation', async () => {
    const xhr = new XMLHttpRequest() as unknown as FakeXhr;
    xhr.open('GET', url());
    xhr.send();
    nativeFetch.mockResolvedValue(response('new-fetch'));
    await window.fetch(url());
    xhr.finish('old-xhr');
    await drain();
    expect(events.map((event) => event.data.label)).toEqual(['new-fetch']);
  });

  it('orders an XHR by send rather than an earlier open call', async () => {
    const xhr = new XMLHttpRequest() as unknown as FakeXhr;
    xhr.open('GET', url());
    nativeFetch.mockResolvedValue(response('first-fetch'));
    await window.fetch(url());
    await drain();
    xhr.send();
    xhr.finish('later-xhr');
    expect(events.map((event) => event.data.label)).toEqual(['first-fetch', 'later-xhr']);
  });

  it.each([true, false])('joins a delayed cursor page only when the real head connects to it (%s)', async (connects) => {
    const svc = new ConversationCaptureService();
    vi.mocked(window.postMessage).mockImplementation((message) => {
      if (message.__gvType === 'gv-conv-captured') {
        const p = message.payload as { convId: string; data: unknown; page?: CapturePageInfo };
        svc.ingest(p.convId, p.data, p.page);
      }
    });
    const msg = (n: number) => ({
      id: `22222222-2222-2222-2222-${String(n).padStart(12, '0')}`,
      author: { role: n % 2 ? 'user' : 'assistant' }, create_time: n,
      content: { content_type: 'text', parts: ['message ' + n] },
    });
    const oldPage = deferred<Response>();
    const start = connects ? 3 : 5;
    nativeFetch.mockReturnValueOnce(oldPage.promise).mockResolvedValueOnce(payloadResponse({
      conversation_id: A, messages: [msg(start), msg(start + 1)],
      page_info: { start_cursor: msg(start).id, has_previous_page: true },
    }));
    const oldCall = window.fetch(page(msg(3).id));
    await window.fetch(page());
    await drain();
    expect(svc.isComplete(A)).toBe(false);
    oldPage.resolve(payloadResponse({
      conversation_id: A, messages: [msg(1), msg(2)],
      page_info: { start_cursor: msg(1).id, has_previous_page: false },
    }));
    await oldCall;
    await drain();
    expect(svc.isComplete(A)).toBe(connects);
    expect(svc.getLatest(A)?.messages.map((m) => m.text)).toEqual(connects
      ? ['message 1', 'message 2', 'message 3', 'message 4']
      : ['message 5', 'message 6']);
  });
});
