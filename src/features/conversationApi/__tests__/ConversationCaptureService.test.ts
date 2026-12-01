import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ConversationCaptureService,
  __resetConversationCaptureServiceForTests,
} from '../ConversationCaptureService';
import type { ApiConversation } from '../types';

function makeApi(id: string): ApiConversation {
  const messageId = '11111111-1111-1111-1111-111111111111';
  return {
    conversation_id: id,
    title: 'Hi',
    create_time: 0,
    update_time: 0,
    current_node: messageId,
    mapping: {
      [messageId]: {
        id: messageId,
        message: {
          id: messageId,
          author: { role: 'user' },
          create_time: 0,
          content: { content_type: 'text', parts: ['hello'] },
        },
        parent: null,
        children: [],
      },
    },
  };
}

function makeApiWithMessages(id: string, count: number, updateTime = 0): ApiConversation {
  const mapping: ApiConversation['mapping'] = {};
  let parent: string | null = null;
  for (let index = 0; index < count; index += 1) {
    const messageId = `11111111-1111-1111-1111-${String(index + 1).padStart(12, '0')}`;
    mapping[messageId] = {
      id: messageId,
      message: {
        id: messageId,
        author: { role: index % 2 === 0 ? 'user' : 'assistant' },
        create_time: index,
        content: { content_type: 'text', parts: [`message ${index + 1}`] },
      },
      parent,
      children: [],
    };
    if (parent) mapping[parent].children.push(messageId);
    parent = messageId;
  }
  return {
    conversation_id: id,
    title: 'Hi',
    create_time: 0,
    update_time: updateTime,
    current_node: parent || '',
    mapping,
  };
}

describe('ConversationCaptureService', () => {
  beforeEach(() => {
    __resetConversationCaptureServiceForTests();
  });

  it('ingests and exposes via getLatest', () => {
    const svc = new ConversationCaptureService();
    svc.ingest('conv-1', makeApi('conv-1'));
    const linear = svc.getLatest('conv-1');
    expect(linear).not.toBeNull();
    expect(linear?.messages[0].text).toBe('hello');
  });

  it('keeps incomplete mappings incomplete when a parent is missing or is a paginated root', () => {
    const svc = new ConversationCaptureService();
    const api = makeApi('conv-1');
    api.mapping[api.current_node].parent = 'missing';
    svc.ingest('conv-1', api);
    expect(svc.isComplete('conv-1')).toBe(false);
    api.mapping[api.current_node].parent = 'paginated-root:conv-1';
    api.mapping['paginated-root:conv-1'] = {
      id: 'paginated-root:conv-1',
      parent: null,
      children: [api.current_node],
      message: null,
    };
    svc.ingest('conv-1', api);
    expect(svc.isComplete('conv-1')).toBe(false);
  });

  it('fires captured event once per ingest', () => {
    const svc = new ConversationCaptureService();
    const cb = vi.fn();
    svc.on('captured', cb);
    svc.ingest('conv-1', makeApi('conv-1'));
    svc.ingest('conv-2', makeApi('conv-2'));
    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb.mock.calls[0][0]).toBe('conv-1');
    expect(cb.mock.calls[1][0]).toBe('conv-2');
  });

  it('install() ignores messages with the wrong magic type', () => {
    const svc = new ConversationCaptureService();
    svc.install();
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: window.location.origin,
        data: { type: 'something-else', detail: { convId: 'nope' } },
      }),
    );
    expect(svc.getLatest('nope')).toBeNull();
    svc.uninstall();
  });

  it('rejects malformed payloads', () => {
    const svc = new ConversationCaptureService();
    expect(svc.ingest('conv-1', null)).toBeNull();
    expect(svc.ingest('conv-1', { foo: 'bar' })).toBeNull();
    expect(svc.ingest('', makeApi('x'))).toBeNull();
  });

  it('unsubscribe handle removes listener', () => {
    const svc = new ConversationCaptureService();
    const cb = vi.fn();
    const off = svc.on('captured', cb);
    off();
    svc.ingest('conv-1', makeApi('conv-1'));
    expect(cb).not.toHaveBeenCalled();
  });

  it('keeps a reconciled longer snapshot when an older capture is replayed', () => {
    const svc = new ConversationCaptureService();
    svc.ingest('conv-1', makeApiWithMessages('conv-1', 18, 18));
    const current = svc.getLatest('conv-1');
    expect(current).not.toBeNull();
    svc.updateLatest('conv-1', {
      ...current!,
      messages: [
        ...current!.messages,
        {
          ...current!.messages[0],
          messageId: '11111111-1111-1111-1111-000000000019',
          turnId: 'u-11111111-1111-1111-1111-000000000019',
          text: 'message 19',
        },
      ],
    });

    svc.ingest('conv-1', makeApiWithMessages('conv-1', 18, 18));
    expect(svc.getLatest('conv-1')?.messages).toHaveLength(19);
  });

  it('accepts a newer authoritative capture after a reconciled snapshot', () => {
    const svc = new ConversationCaptureService();
    svc.ingest('conv-1', makeApiWithMessages('conv-1', 18, 18));
    const current = svc.getLatest('conv-1')!;
    svc.updateLatest('conv-1', { ...current, messages: [...current.messages] });

    svc.ingest('conv-1', makeApiWithMessages('conv-1', 20, 20));
    expect(svc.getLatest('conv-1')?.messages).toHaveLength(20);
    expect(svc.getLatest('conv-1')?.updateTime).toBe(20);
  });
});

it('releases an overlay from the previous branch when a complete mapping forks at the same timestamp', () => {
  const svc = new ConversationCaptureService();
  const first = makeApiWithMessages('conv', 4);
  svc.ingest('conv', first);
  const old = svc.getLatest('conv')!;
  svc.updateLatest('conv', {...old, messages: [...old.messages, {...old.messages[0], messageId: 'continued'}]});
  const branch = makeApiWithMessages('conv', 4);
  const oldId = branch.current_node;
  branch.mapping.alternative = {
    ...branch.mapping[oldId],
    id: 'alternative',
    message: {...branch.mapping[oldId].message!, id: 'alternative'},
  };
  branch.mapping[branch.mapping[oldId].parent!].children.push('alternative');
  branch.current_node = 'alternative';
  svc.ingest('conv', branch);
  expect(svc.getLatest('conv')!.messages.map(message => message.messageId)).toEqual([
    ...old.messages.slice(0, -1).map(message => message.messageId), 'alternative'
  ]);
});

it('releases old tab-only raw, paged and reconciled captures together while retaining the current route', () => {
  const svc = new ConversationCaptureService();
  const currentId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  history.replaceState(null, '', '/c/' + currentId);
  try {
    svc.ingest(currentId, makeApi(currentId));
    for (let i=0; i<32; i++) {
      const id = 'other-' + i;
      const api = makeApi(id);
      svc.ingest(id, {messages:[api.mapping[api.current_node].message], page_info:{has_previous_page:false}});
      svc.updateLatest(id, svc.getLatest(id)!);
    }
    expect(svc.getLatest(currentId)?.id).toBe(currentId);
    expect(svc.getLatest('other-0')).toBeNull();
    expect(svc.getEntry('other-0')).toBeNull();
    expect(svc.hasPagedCapture('other-0')).toBe(false);
    expect(svc.getLatest('other-31')).not.toBeNull();
  } finally { history.replaceState(null, '', '/'); }
});

describe('capture bridge and cold-start storage', () => {
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const key = 'gv-cap-' + id;
  let service: ConversationCaptureService;

  function payload(text: string, capturedAt: number) {
    const data = makeApi(id);
    data.mapping[data.current_node].message!.content.parts = [text];
    return {
      convId: id, source: 'fetch', capturedAt,
      data,
    };
  }
  function receive(value: unknown) {
    window.dispatchEvent(new MessageEvent('message', {
      origin: location.origin, data: { __gvType: 'gv-conv-captured', payload: value },
    }));
  }

  beforeEach(() => { sessionStorage.clear(); service = new ConversationCaptureService(); service.install(); });
  afterEach(() => { service.uninstall(); sessionStorage.clear(); });

  it('consumes only the exact cold-start copy after its live delivery is ingested', () => {
    const value = payload('live', 100);
    sessionStorage.setItem(key, JSON.stringify(value));
    sessionStorage.setItem('gv-temp-chat-handoff', 'unrelated handoff');
    receive(value);
    expect(service.getLatest(id)?.messages[0].text).toBe('live');
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(sessionStorage.getItem('gv-temp-chat-handoff')).toBe('unrelated handoff');
  });

  it('retains a newer slot when an earlier delivered snapshot is being consumed', () => {
    const later = JSON.stringify(payload('later', 200));
    sessionStorage.setItem(key, later);
    receive(payload('earlier', 100));
    expect(sessionStorage.getItem(key)).toBe(later);
  });

  it('still replays unconsumed captures on the next install with the existing key and shape', () => {
    service.uninstall();
    sessionStorage.setItem(key, JSON.stringify(payload('cold', 100)));
    service = new ConversationCaptureService();
    service.install();
    expect(service.getLatest(id)?.messages[0].text).toBe('cold');
    expect(sessionStorage.getItem(key)).toBeNull();
  });
});
