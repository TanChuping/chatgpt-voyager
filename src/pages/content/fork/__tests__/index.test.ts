import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ForkNode } from '../forkTypes';
import { startFork } from '../index';

vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      sync: { get: vi.fn().mockResolvedValue({}) },
      local: {
        get: vi.fn().mockResolvedValue({}),
        remove: vi.fn().mockResolvedValue(undefined),
        set: vi.fn().mockResolvedValue(undefined),
      },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  },
}));

describe('startFork style injection', () => {
  let cleanup: (() => void) | null = null;
  let sendMessageMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');

    sendMessageMock = vi.fn();
    chrome.runtime.sendMessage = sendMessageMock as unknown as typeof chrome.runtime.sendMessage;
    Object.defineProperty(chrome.runtime, 'lastError', { value: null, configurable: true });
  });

  afterEach(() => {
    if (cleanup) {
      cleanup();
      cleanup = null;
    }

    vi.clearAllTimers();
    vi.useRealTimers();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    sessionStorage.clear();
  });

  it('uses non-layout-shifting visibility transitions for fork button reveal', () => {
    cleanup = startFork();

    const style = document.getElementById('gpt-voyager-fork-style');
    expect(style).not.toBeNull();

    const css = style?.textContent ?? '';

    expect(css).toMatch(/\.gv-fork-btn\s*\{[\s\S]*display:\s*inline-flex;/);
    expect(css).toMatch(/\.gv-fork-btn\s*\{[\s\S]*position:\s*absolute;/);
    expect(css).toMatch(/\.gv-fork-btn\s*\{[\s\S]*opacity:\s*0;/);
    expect(css).toMatch(/\.gv-fork-btn\s*\{[\s\S]*visibility:\s*hidden;/);
    expect(css).toMatch(/\.gv-fork-btn\s*\{[\s\S]*pointer-events:\s*none;/);
    expect(css).toMatch(/\.gv-fork-btn\s*\{[\s\S]*right:\s*calc\(100%\s*\+\s*8px\);/);
    expect(css).not.toMatch(/\.gv-fork-btn\s*\{[\s\S]*display:\s*none;/);

    const revealRule = css.match(
      /\.user-query-bubble-with-background:hover \.gv-fork-btn,[\s\S]*?\.gv-fork-btn:focus-visible\s*\{([\s\S]*?)\}/,
    );
    expect(revealRule).not.toBeNull();
    const revealDeclarations = revealRule?.[1] ?? '';
    expect(revealDeclarations).toContain('opacity: 1;');
    expect(revealDeclarations).toContain('pointer-events: auto;');
    expect(revealDeclarations).not.toContain('display:');

    expect(css).toMatch(/body\.gv-rtl \.gv-fork-btn[\s\S]*left:\s*calc\(100%\s*\+\s*8px\);/);
  });

  function mountConversation() {
    document.body.innerHTML = `
      <nav><a href="/c/conv-source">Source</a><a href="/c/conv-fork">Fork</a></nav>
      <main>
        <section data-testid="conversation-turn-1">
          <div data-message-author-role="user">User prompt</div>
          <div id="copy-anchor"><button data-testid="copy-turn-action-button">Copy</button></div>
        </section>
        <section data-testid="conversation-turn-2">
          <div data-message-author-role="assistant"><p>Assistant reply</p></div>
        </section>
      </main>`;
    const user = document.querySelector<HTMLElement>('[data-message-author-role="user"]')!;
    const assistant = document.querySelector('[data-message-author-role="assistant"]')!;
    Object.defineProperty(assistant, 'offsetTop', { value: 100, configurable: true });
    return user;
  }

  it('anchors the fork button beside the native user-turn copy button', () => {
    mountConversation();
    cleanup = startFork();
    vi.advanceTimersByTime(1000);
    expect(document.querySelector('.gv-fork-btn')?.parentElement?.id).toBe('copy-anchor');
  });

  it.each([
    ['/c/conv-source', '/'],
    ['/g/custom-gpt/c/conv-source', '/g/custom-gpt'],
  ])('opens a fork from %s in the matching ChatGPT workspace', async (path, target) => {
    window.history.replaceState({}, '', path);
    mountConversation();
    sendMessageMock.mockImplementation((_message, callback) => callback({ ok: true, nodes: [] }));
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      cleanup = startFork();
      await vi.advanceTimersByTimeAsync(1000);
      document.querySelector<HTMLElement>('.gv-fork-btn')!.click();
      document.querySelector<HTMLElement>('.gv-fork-primary')!.click();
      expect(open).toHaveBeenCalledWith(window.location.origin + target, '_blank');
    } finally {
      open.mockRestore();
    }
  });

  it('avoids duplicate branch indicator groups when concurrent refreshes happen', async () => {
    window.history.replaceState({}, '', '/c/conv-source');
    const host = mountConversation();

    const sourceNode: ForkNode = {
      turnId: 'u-0',
      conversationId: 'conv-source',
      conversationUrl: 'https://chatgpt.com/c/conv-source',
      conversationTitle: 'Source',
      forkGroupId: 'group-1',
      forkIndex: 0,
      createdAt: 1,
    };
    const forkNode: ForkNode = {
      ...sourceNode,
      conversationId: 'conv-fork',
      conversationUrl: 'https://chatgpt.com/c/conv-fork',
      conversationTitle: 'Fork',
      forkIndex: 1,
      createdAt: 2,
    };

    sendMessageMock.mockImplementation(
      (
        rawMessage: unknown,
        callback: (response: { ok: boolean; [key: string]: unknown }) => void,
      ) => {
        const message = rawMessage as { type?: string };
        if (message.type === 'gv.fork.getForConversation') {
          callback({ ok: true, nodes: [sourceNode] });
          return;
        }
        if (message.type === 'gv.fork.getGroup') {
          setTimeout(() => {
            callback({ ok: true, nodes: [sourceNode, forkNode] });
          }, 1200);
          return;
        }
        callback({ ok: true });
      },
    );

    cleanup = startFork();

    await vi.advanceTimersByTimeAsync(1000);
    document.body.appendChild(document.createElement('div'));
    await vi.advanceTimersByTimeAsync(500);
    expect(sendMessageMock.mock.calls.filter(([message]) => message.type === 'gv.fork.getGroup').length)
      .toBeGreaterThanOrEqual(2);
    await vi.advanceTimersByTimeAsync(3000);

    expect(host.querySelectorAll('.gv-fork-indicator-group')).toHaveLength(1);
    expect(host.querySelectorAll('.gv-fork-indicator')).toHaveLength(2);
  });
});
