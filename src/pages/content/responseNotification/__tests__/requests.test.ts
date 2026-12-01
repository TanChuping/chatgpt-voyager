// @vitest-environment-options {"url":"https://chatgpt.com/"}
import { afterEach, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';

import { startResponseNotification, stopResponseNotification } from '../index';

vi.mock('webextension-polyfill', () => ({
  default: { runtime: { getURL: (file: string) => file, sendMessage: vi.fn() } },
}));

afterEach(() => {
  stopResponseNotification();
  document.body.replaceChildren();
  history.replaceState({}, '', '/');
  vi.clearAllMocks();
});

function announce(type: string, requestId: string): void {
  window.dispatchEvent(new MessageEvent('message', {
    source: window,
    data: { source: 'gpt-voyager-chatgpt-response-observer', type,
      payload: { requestId, pageUrl: location.href, pageTitle: document.title, ok: true, duration: 500 } },
  }));
}

it('keeps an independently submitted request in each conversation until its own completion', () => {
  document.body.innerHTML = '<form data-type="unified-composer"><textarea id="prompt-textarea"></textarea><button type="button" data-testid="send-button"></button></form>';
  startResponseNotification();
  for (const id of ['A', 'B']) {
    history.pushState({}, '', '/c/' + id);
    document.title = 'title ' + id;
    document.querySelector('textarea')!.value = 'prompt ' + id;
    document.querySelector('button')!.click();
    announce('request-start', id);
  }
  announce('request-complete', 'A');
  announce('request-complete', 'B');
  for (const id of ['A', 'B']) {
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'gv.responseComplete.notify',
      payload: expect.objectContaining({ conversationUrl: 'https://chatgpt.com/c/' + id,
        conversationTitle: 'title ' + id, userPrompt: 'prompt ' + id }),
    });
  }
});

it('uses the active native toolbar for an untracked response, ignoring card buttons and a retained page', async () => {
  vi.useFakeTimers();
  try {
    history.pushState({}, '', '/c/active');
    document.body.innerHTML = '<main data-app-shell-active-page="false"><article><div data-message-author-role="assistant"></div><button data-testid="copy-turn-action-button"></button></article></main><main data-app-shell-active-page="true"><div data-turn-key="q"><div data-chatgpt-search-unit-key="q:assistant"><div data-markdown-text-style="assistant-message">answer<button aria-label="复制"></button></div></div></div></main>';
    const active = document.querySelector<HTMLElement>('[data-markdown-text-style]')!;
    Object.defineProperty(active, 'innerText', { value: 'answer' });
    startResponseNotification();
    announce('request-start', 'untracked');
    announce('request-untracked', 'untracked');
    await vi.advanceTimersByTimeAsync(1500);
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
    active.closest('[data-turn-key]')!.insertAdjacentHTML('beforeend', '<div><button aria-label="复制"><svg></svg></button><button aria-label="反馈"><svg><use href="#codex-icon-thumb-up-thumb-down-light-20"></use></svg></button></div>');
    await vi.advanceTimersByTimeAsync(1500);
    expect(browser.runtime.sendMessage).toHaveBeenCalledTimes(1);
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({type: 'gv.responseComplete.notify', payload: expect.objectContaining({conversationUrl: location.href})});
  } finally { vi.useRealTimers(); }
});

it('review new-chat completion cannot adopt an unrelated existing conversation visited later', () => {
  document.body.innerHTML='<form data-type="unified-composer"><textarea id="prompt-textarea"></textarea><button type="button" data-testid="send-button"></button></form>';
  history.replaceState({}, '', '/');
  document.title='ChatGPT';
  startResponseNotification();
  document.querySelector('textarea')!.value='new-chat A prompt';
  document.querySelector('button')!.click();
  announce('request-start','newA');
  history.pushState({}, '', '/c/old-B');
  document.title='Existing B';
  announce('request-complete','newA');
  expect(browser.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({payload:expect.objectContaining({conversationUrl:'https://chatgpt.com/c/old-B',userPrompt:'new-chat A prompt'})}));
});

it.each(['same user ID', 'different user ID', 'unconfirmed route', 'known thread before URL',
  'local layer owner changed', 'server layer owner changed', 'server anchor changed', 'server turn changed',
  'native ID and shim disagree', 'no local layer'] as const)(
  'links a home submission only when the created thread owns its observed user message (%s)',
  async (caseName) => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = '<main data-app-shell-active-page="true"><form data-type="unified-composer"><textarea id="prompt-textarea"></textarea><button type="button" data-testid="send-button"></button></form></main>';
      const main = document.querySelector('main')!;
      history.replaceState({}, '', '/');
      document.title = 'ChatGPT';
      startResponseNotification();
      document.querySelector('textarea')!.value = 'a repeatable question';
      document.querySelector('button')!.click();
      announce('request-start', 'from-home');
      const originalMessage = '10000000-0000-4000-8000-000000000001';
      const repeatedMessage = '20000000-0000-4000-8000-000000000002';
      function message(id: string, turnKey = id) {
        return '<div data-turn-key="' + turnKey + '"><div data-chatgpt-search-unit-key="' + turnKey + ':user" data-chatgpt-search-message-ids="' + id + '"><div data-user-message-bubble>a repeatable question</div></div></div>';
      }
      function layer(conversation: string, anchor: string) {
        return '<div data-gv-thread-anchor-layer data-gv-thread-conversation="' + conversation + '"><div data-gv-thread-anchor="' + anchor + '" data-turn-id="u-' + anchor + '"></div></div>';
      }
      const localOwner = caseName === 'known thread before URL' ? 'current' : 'local-chatgpt:home';
      main.dataset.gvThreadStatus = 'ready';
      main.dataset.gvThreadConversation = localOwner;
      main.insertAdjacentHTML('beforeend', message(originalMessage));
      if (caseName !== 'no local layer') {
        main.insertAdjacentHTML('beforeend', layer(caseName === 'local layer owner changed' ? 'local-chatgpt:other' : localOwner, originalMessage));
      }
      await vi.advanceTimersByTimeAsync(200);
      history.pushState({}, '', '/c/current');
      document.title = 'Current title';
      main.dataset.gvThreadStatus = 'ready';
      const owner = caseName === 'unconfirmed route' ? 'other' : 'current';
      main.dataset.gvThreadConversation = owner;
      const nativeId = caseName === 'different user ID' || caseName === 'native ID and shim disagree' ? repeatedMessage : originalMessage;
      const turnKey = caseName === 'server turn changed' ? repeatedMessage : nativeId;
      main.innerHTML = message(nativeId, turnKey) + layer(caseName === 'server layer owner changed' ? 'other' : owner,
        caseName === 'server anchor changed' ? repeatedMessage : turnKey);
      if (caseName === 'native ID and shim disagree') {
        main.querySelector('[data-chatgpt-search-message-ids]')!.setAttribute('data-message-id', originalMessage);
      }
      announce('request-complete', 'from-home');
      expect(browser.runtime.sendMessage).toHaveBeenCalledTimes(1);
      expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
        type: 'gv.responseComplete.notify',
        payload: expect.objectContaining({
          userPrompt: 'a repeatable question',
          conversationUrl: caseName === 'same user ID' ? 'https://chatgpt.com/c/current' : 'https://chatgpt.com/',
          conversationTitle: caseName === 'same user ID' ? 'Current title' : 'ChatGPT',
        }),
      });
    } finally { vi.useRealTimers(); }
  },
);

it('review stale local marker cannot certify the first mounted foreign row with the same prompt', async () => {
  vi.useFakeTimers();
  try {
    document.body.innerHTML='<main data-app-shell-active-page="true"><form data-type="unified-composer"><textarea id="prompt-textarea"></textarea><button type="button" data-testid="send-button"></button></form></main>';
    const main=document.querySelector('main')!;
    history.replaceState({}, '', '/');
    startResponseNotification();
    document.querySelector('textarea')!.value='same question';
    document.querySelector('button')!.click(); announce('request-start','from-home');
    main.dataset.gvThreadStatus='ready'; main.dataset.gvThreadConversation='local-chatgpt:A';
    // The local mirror still describes A; a newly mounted B row is not in its anchor layer.
    await vi.advanceTimersByTimeAsync(170);
    main.insertAdjacentHTML('beforeend','<div data-gv-thread-anchor-layer data-gv-thread-conversation="local-chatgpt:A"><div data-gv-thread-anchor="10000000-0000-4000-8000-000000000001"></div></div><div data-turn-key="20000000-0000-4000-8000-000000000002"><div data-chatgpt-search-unit-key="b:user" data-chatgpt-search-message-ids="20000000-0000-4000-8000-000000000002"><div data-user-message-bubble>same question</div></div></div>');
    await vi.advanceTimersByTimeAsync(12);
    history.pushState({}, '', '/c/B'); main.dataset.gvThreadConversation='B'; document.title='B';
    announce('request-complete','from-home');
    expect(browser.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({payload:expect.objectContaining({conversationUrl:'https://chatgpt.com/c/B'})}));
  } finally {vi.useRealTimers();}
});
