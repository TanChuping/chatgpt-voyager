import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetConversationCaptureServiceForTests,
  getConversationCaptureService,
} from '@/features/conversationApi/ConversationCaptureService';
import type { ApiConversation, LinearMessage } from '@/features/conversationApi/types';
import { collectLiveConversationMessages } from '@/features/singleConvExport/liveSnapshot';

import { hydrateConversationHistory } from '../historyHydrator';
import { prepareWholeConversationExport } from '../prepareExport';
import { requestFullConversationCapture } from '../requestFullCapture';

vi.mock('../requestFullCapture', () => ({
  requestFullConversationCapture: vi.fn().mockResolvedValue(false),
}));

vi.mock('../historyHydrator', async (importOriginal) => {
  const original = await importOriginal<typeof import('../historyHydrator')>();
  return { ...original, hydrateConversationHistory: vi.fn() };
});

const hydrateMock = vi.mocked(hydrateConversationHistory);
const CONV_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

function api(count: number): ApiConversation {
  const mapping: ApiConversation['mapping'] = {};
  let parent: string | null = null;
  for (let index = 1; index <= count; index += 1) {
    const id = `11111111-1111-1111-1111-${String(index).padStart(12, '0')}`;
    mapping[id] = {
      id,
      parent,
      children: [],
      message: {
        id,
        author: { role: index % 2 === 0 ? 'assistant' : 'user' },
        create_time: index,
        content: { content_type: 'text', parts: [`message ${index}`] },
        channel: index % 2 === 0 ? 'final' : null,
      },
    };
    if (parent) mapping[parent].children.push(id);
    parent = id;
  }
  return {
    conversation_id: CONV_ID,
    title: 'Prepare export',
    update_time: count,
    current_node: parent || '',
    mapping,
  };
}

function mount(messages: Array<Pick<LinearMessage, 'messageId' | 'role' | 'text'>>): void {
  document.body.innerHTML = messages
    .map(
      (message, index) =>
        `<article data-testid="conversation-turn-${index}"><div data-message-id="${
          message.messageId
        }" data-message-author-role="${message.role}"><div class="${
          message.role === 'assistant' ? 'markdown' : 'whitespace-pre-wrap'
        }">${message.text}</div></div></article>`,
    )
    .join('');
}

describe('whole export preparation', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    __resetConversationCaptureServiceForTests();
    hydrateMock.mockReset();
    vi.mocked(requestFullConversationCapture).mockReset().mockResolvedValue(false);
  });

  it('still loads a paginated thread to the top when the complete API mapping is available', async () => {
    const capture = getConversationCaptureService();
    const whole = api(6);
    const tail = Object.values(whole.mapping)
      .slice(-2)
      .map((node) => node.message!);
    capture.ingest(
      CONV_ID,
      {
        conversation_id: CONV_ID,
        title: whole.title,
        messages: tail,
        page_info: { has_previous_page: true },
      },
      { kind: 'latest' },
    );
    mount(
      tail.map((message) => ({
        messageId: message.id,
        role: message.author.role as 'user' | 'assistant',
        text: String(message.content.parts?.[0]),
      })),
    );
    document.body.insertAdjacentHTML('beforeend', '<div data-gv-thread-anchor="current"></div>');
    vi.mocked(requestFullConversationCapture).mockImplementation(async () => {
      capture.ingest(CONV_ID, whole);
      return true;
    });
    hydrateMock.mockImplementation(async (options) => {
      await Promise.resolve();
      expect(capture.isComplete(CONV_ID)).toBe(true);
      expect(options?.isComplete?.()).toBe(false);
      const firstId = Object.keys(whole.mapping)[0];
      document.body.insertAdjacentHTML(
        'afterbegin',
        `<div data-gv-thread-anchor="${firstId}"></div>`,
      );
      expect(options?.isComplete?.()).toBe(true);
      return { messages: collectLiveConversationMessages(), reachedTop: true };
    });
    const result = await prepareWholeConversationExport(CONV_ID);
    expect(result.messages).toHaveLength(6);
    expect(requestFullConversationCapture).toHaveBeenCalledWith(CONV_ID);
    expect(hydrateMock).toHaveBeenCalledTimes(1);
  });

  it('refuses to export a cached paginated conversation when native history never reaches the top', async () => {
    const capture = getConversationCaptureService();
    capture.ingest(CONV_ID, api(6));
    document.body.innerHTML = '<div data-turn-key="latest"></div>';
    hydrateMock.mockResolvedValue({ messages: [], reachedTop: false });
    await expect(prepareWholeConversationExport(CONV_ID)).rejects.toThrow('beginning');
    expect(hydrateMock).toHaveBeenCalledTimes(1);
    expect(requestFullConversationCapture).not.toHaveBeenCalled();
  });

  it('requests full history even when the initial API capture or thread anchors are not ready', async () => {
    const capture = getConversationCaptureService();
    const whole = api(6);
    const tail = Object.values(whole.mapping)
      .slice(-2)
      .map((node) => node.message!);
    mount(
      tail.map((message) => ({
        messageId: message.id,
        role: message.author.role as 'user' | 'assistant',
        text: String(message.content.parts?.[0]),
      })),
    );
    vi.mocked(requestFullConversationCapture).mockImplementation(async () => {
      capture.ingest(CONV_ID, whole);
      return true;
    });
    expect((await prepareWholeConversationExport(CONV_ID)).messages).toHaveLength(6);
    expect(requestFullConversationCapture).toHaveBeenCalledWith(CONV_ID);
    expect(hydrateMock).not.toHaveBeenCalled();
  });

  it('patches a short tail delta without loading to the top', async () => {
    const capture = getConversationCaptureService();
    capture.ingest(CONV_ID, api(18));
    const cached = capture.getLatest(CONV_ID)!;
    mount([
      ...cached.messages.slice(-3),
      {
        messageId: '11111111-1111-1111-1111-000000000019',
        role: 'user',
        text: 'message 19',
      },
      {
        messageId: '11111111-1111-1111-1111-000000000020',
        role: 'assistant',
        text: 'message 20',
      },
    ]);

    const prepared = await prepareWholeConversationExport(CONV_ID);
    expect(hydrateMock).not.toHaveBeenCalled();
    expect(prepared.messages.slice(-2).map((message) => message.text)).toEqual([
      'message 19',
      'message 20',
    ]);
  });

  it('loads to the top when all five live tail records disagree', async () => {
    const capture = getConversationCaptureService();
    capture.ingest(CONV_ID, api(18));
    const allCurrent = capture.getLatest(CONV_ID)!.messages.map((message) => ({ ...message }));
    for (let index = 19; index <= 23; index += 1) {
      allCurrent.push({
        ...allCurrent[index % 2],
        messageId: `11111111-1111-1111-1111-${String(index).padStart(12, '0')}`,
        turnId: `u-11111111-1111-1111-1111-${String(index).padStart(12, '0')}`,
        role: index % 2 === 0 ? 'assistant' : 'user',
        text: `message ${index}`,
      });
    }
    mount(allCurrent.slice(-5));
    hydrateMock.mockResolvedValue({
      messages: collectLiveConversationMessages(),
      reachedTop: true,
    });

    await prepareWholeConversationExport(CONV_ID);
    expect(hydrateMock).toHaveBeenCalledTimes(1);
  });
});

it('keeps canonical assistant Markdown, code spacing, LaTeX and attachment metadata during live reconciliation', async () => {
  __resetConversationCaptureServiceForTests();
  const capture = getConversationCaptureService();
  const whole = api(2);
  const final = whole.mapping[whole.current_node].message!;
  const source = 'See [manual](/help).\n\n```js\nline1\n\n\nline4\n```\n\n\\(x^2\\)';
  final.content.parts = [source];
  final.metadata = {attachments: [{name: 'notes.txt', mimeType: 'text/plain'}]};
  capture.ingest(CONV_ID, whole);
  mount([
    {messageId: whole.current_node, role: 'assistant', text: '<p>See <a href="/help">manual</a>.</p><pre><code>line1\n\n\nline4</code></pre><span role="math">x²</span>'},
    {messageId: 'additional', role: 'user', text: 'next question'},
  ]);
  const result = await prepareWholeConversationExport(CONV_ID);
  expect(result.messages[1].text).toBe(source);
  expect(result.messages[1].attachments).toEqual([{name: 'notes.txt', mimeType: 'text/plain'}]);
  expect(result.messages.at(-1)?.messageId).toBe('additional');
});

it('refreshes a regenerated answer and exports just the active branch', async () => {
  __resetConversationCaptureServiceForTests();
  const capture = getConversationCaptureService();
  const original = api(2);
  capture.ingest(CONV_ID, original);
  const old = capture.getLatest(CONV_ID)!.messages;
  const branch = api(2);
  const alternative = 'alternative-answer';
  const originalNode = branch.mapping[branch.current_node];
  branch.mapping[alternative] = { ...originalNode, id: alternative, message: {
    ...originalNode.message!, id: alternative, content: {content_type: 'text', parts: ['alternative answer source']},
  }};
  branch.mapping[originalNode.parent!].children.push(alternative);
  branch.current_node = alternative;
  mount([old[0], {messageId: alternative, role: 'assistant', text: 'alternative answer source'}]);
  vi.mocked(requestFullConversationCapture).mockReset().mockImplementation(async () => {
    capture.ingest(CONV_ID, branch);
    return true;
  });
  const result = await prepareWholeConversationExport(CONV_ID);
  expect(result.messages.map(m => m.messageId)).toEqual([old[0].messageId, alternative]);
});

it('declines an unverified alternate answer if the API still reports the old branch', async () => {
  __resetConversationCaptureServiceForTests();
  const capture = getConversationCaptureService();
  capture.ingest(CONV_ID, api(2));
  const [user] = capture.getLatest(CONV_ID)!.messages;
  mount([user, {messageId: 'regenerated', role: 'assistant', text: 'alternative'}]);
  vi.mocked(requestFullConversationCapture).mockReset().mockResolvedValue(false);
  await expect(prepareWholeConversationExport(CONV_ID)).rejects.toThrow();
  expect(capture.getLatest(CONV_ID)!.messages.some(m => m.messageId === 'regenerated')).toBe(false);
});
