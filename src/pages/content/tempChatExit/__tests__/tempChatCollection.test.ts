import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startTempChatRegretButton, stopTempChatRegretButton } from '../topBarButton';
import { collectAllTempChatTurns, collectMountedTempChatTurns } from '../orchestrator';

function page(active: boolean, text: string, id: string): HTMLElement {
  const shell = document.createElement('section');
  shell.dataset.appShellActivePage = String(active);
  shell.innerHTML = `<main><div data-message-author-role="user" data-message-id="${id}">${text}</div></main>`;
  document.body.appendChild(shell);
  return shell;
}

describe('temporary-chat collection ownership and reverse scrolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
    history.replaceState(null, '', '/?temporary-chat=true');
  });
  afterEach(() => {
    stopTempChatRegretButton();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = '';
    history.replaceState(null, '', '/');
  });

  it('keeps distinct same-text turns when ChatGPT supplies stable message ids', () => {
    document.body.innerHTML = `
      <article data-testid="conversation-turn-1">
        <div data-message-author-role="user" data-message-id="message-a">same question</div>
      </article>
      <article data-testid="conversation-turn-3">
        <div data-message-author-role="user" data-message-id="message-b">same question</div>
      </article>
    `;

    const turns = collectMountedTempChatTurns();

    expect(turns).toHaveLength(2);
    expect(turns.map((turn) => turn.id)).toEqual(['message-a', 'message-b']);
    expect(turns.map((turn) => turn.text)).toEqual(['same question', 'same question']);
  });

  it('preserves semantic LaTeX instead of rendered KaTeX glyph text', () => {
    document.body.innerHTML = `
      <article data-testid="conversation-turn-2">
        <div data-message-author-role="assistant" data-message-id="message-math">
          Result:
          <span role="math" data-math-source="x^2 + y^2">
            <span class="katex"><span class="katex-html" aria-hidden="true">visual glyphs</span></span>
          </span>
        </div>
      </article>
    `;

    expect(collectMountedTempChatTurns()[0]?.text).toContain('$x^2 + y^2$');
    expect(collectMountedTempChatTurns()[0]?.text).not.toContain('visual glyphs');
  });

  it('keeps the exit entry in the active header until disabled, including queued frames', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    page(false, 'cached', 'old').prepend(document.createElement('header'));
    const active = page(true, 'current', 'new');
    active.insertAdjacentHTML('afterbegin', '<header><button data-testid="conversation-options-button">Options</button></header>');
    startTempChatRegretButton();
    expect(active.querySelector('header [data-gv-temp-regret-btn]')).not.toBeNull();
    expect(document.querySelectorAll('[data-gv-temp-regret-btn]')).toHaveLength(1);
    document.body.appendChild(document.createElement('span'));
    await Promise.resolve();
    stopTempChatRegretButton();
    await vi.advanceTimersByTimeAsync(60);
    expect(document.querySelector('[data-gv-temp-regret-btn]')).toBeNull();
  });

  it('collects only the active conversation when a cached page remains mounted', () => {
    page(false, 'private old conversation', 'old');
    page(true, 'current temporary conversation', 'new');
    expect(collectMountedTempChatTurns().map((turn) => turn.text)).toEqual([
      'current temporary conversation',
    ]);
  });

  it('loads the earliest window of a column-reverse thread before leaving temporary mode', async () => {
    const shell = page(true, '', 'unused');
    const main = shell.querySelector('main')!;
    const scroller = document.createElement('div');
    scroller.className = 'thread-scroll-container';
    scroller.style.cssText = 'overflow-y:auto;display:flex;flex-direction:column-reverse';
    main.replaceChildren(scroller);
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => 1200 },
      clientHeight: { get: () => 300 },
    });
    let position = 0;
    const render = () => {
      const first = position <= -800;
      scroller.innerHTML = `<div data-message-author-role="user" data-message-id="${first ? 'first' : 'last'}" data-index="${first ? 1 : 9}">${first ? 'earliest question' : 'latest question'}</div>`;
    };
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => position,
      set: (value: number) => {
        position = Math.max(-900, Math.min(0, value));
        render();
      },
    });
    render();
    const result = collectAllTempChatTurns(() => undefined).then(
      (turns) => ({ turns, error: null }),
      (error: Error) => ({ turns: [], error }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    const outcome = await result;
    expect(outcome.error).toBeNull();
    expect(outcome.turns.map((turn) => turn.text)).toEqual(['earliest question', 'latest question']);
    expect(position).toBe(0);
  });

  it('aborts instead of adding another conversation after navigation during a collection wait', async () => {
    const old = page(true, 'temporary A', 'a');
    const result = collectAllTempChatTurns(() => undefined).then(
      (turns) => ({ turns, error: null as Error | null }),
      (error: Error) => ({ turns: [], error }),
    );
    await vi.advanceTimersByTimeAsync(100);
    old.dataset.appShellActivePage = 'false';
    page(true, 'persistent B must stay separate', 'b');
    history.pushState(null, '', '/c/other-conversation');
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await result;
    expect(outcome.error?.name).toBe('AbortError');
    expect(outcome.turns).toEqual([]);
  });
});
