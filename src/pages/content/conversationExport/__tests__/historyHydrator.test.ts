import { describe, expect, it, vi } from 'vitest';

import type { LiveConversationMessage } from '@/features/singleConvExport/liveSnapshot';

import { findConversationScrollContainer, hydrateConversationHistory } from '../historyHydrator';

function live(id: string, order: number): LiveConversationMessage {
  return {
    host: document.createElement('div'),
    order,
    message: {
      turnId: id,
      messageId: id,
      role: order % 2 === 0 ? 'user' : 'assistant',
      authorName: null,
      text: id,
      attachments: [],
      createTime: null,
      contentType: 'text',
      channel: null,
    },
  };
}

describe('whole export history hydrator', () => {
  it('selects the active thread instead of a cached page or sidebar', () => {
    document.body.innerHTML = `
      <aside style="overflow-y: auto"></aside>
      <div data-app-shell-active-page="false" style="display:none"><main>
        <div class="thread-scroll-container" style="overflow-y:auto">
          <div data-message-id="old" data-message-author-role="user"></div>
        </div>
      </main></div>
      <div data-app-shell-active-page="true"><main>
        <div class="thread-scroll-container" style="overflow-y:auto">
          <div data-message-id="current" data-message-author-role="user"></div>
        </div>
      </main></div>`;
    const scrollers = document.querySelectorAll<HTMLElement>('aside, .thread-scroll-container');
    scrollers.forEach((container) =>
      Object.defineProperties(container, {
        clientHeight: { value: 600, configurable: true },
        scrollHeight: { value: 5000, configurable: true },
      }),
    );
    expect(findConversationScrollContainer()).toBe(scrollers[2]);
    document.body.innerHTML = '';
  });

  it('does not fall back to the sidebar when the active thread is still mounting', async () => {
    document.body.innerHTML =
      '<aside class="overflow-y-auto" style="overflow-y:auto"></aside><div data-app-shell-active-page="true"><main></main></div>';
    const sidebar = document.querySelector('aside')!;
    Object.defineProperties(sidebar, {
      clientHeight: { value: 600, configurable: true },
      scrollHeight: { value: 5000, configurable: true },
    });
    expect(findConversationScrollContainer()).toBeNull();
    const result = await hydrateConversationHistory({
      collect: () => [],
      wait: async () => undefined,
    });
    expect(result.reachedTop).toBe(false);
    document.body.innerHTML = '';
  });
  it('collects virtualised batches while moving upward and restores the bottom', async () => {
    const container = document.createElement('div');
    Object.defineProperties(container, {
      clientHeight: { value: 1000, configurable: true },
      scrollHeight: { value: 5000, configurable: true },
      scrollTop: { value: 4000, writable: true, configurable: true },
    });
    let batch = 0;
    const batches = [
      [live('m5', 5), live('m6', 6)],
      [live('m3', 3), live('m4', 4)],
      [live('m1', 1), live('m2', 2)],
    ];
    const collect = vi.fn(() => batches[Math.min(batch, batches.length - 1)]);
    const wait = vi.fn(async () => {
      batch += 1;
      if (batch >= 2) container.scrollTop = 0;
    });

    const result = await hydrateConversationHistory({
      container: undefined,
      scrollContainer: container,
      collect,
      wait,
      maxSteps: 8,
    } as Parameters<typeof hydrateConversationHistory>[0]);

    expect(result.reachedTop).toBe(true);
    expect(result.messages.map((item) => item.message.messageId)).toEqual([
      'm1',
      'm2',
      'm3',
      'm4',
      'm5',
      'm6',
    ]);
    expect(container.scrollTop).toBe(4000);
  });

  it('2026-09: jumps to the top of a column-reverse thread until the paged capture is complete', async () => {
    // column-reverse: 0 is the bottom, -(scrollHeight - clientHeight) the top.
    let scrollHeight = 5000;
    let pagesLoaded = 0;
    const container = document.createElement('div');
    container.style.flexDirection = 'column-reverse';
    Object.defineProperties(container, {
      clientHeight: { value: 1000, configurable: true },
      scrollHeight: { get: () => scrollHeight, configurable: true },
      scrollTop: { value: -3000, writable: true, configurable: true },
    });
    const tops: number[] = [];
    const wait = vi.fn(async () => {
      tops.push(container.scrollTop);
      // Each visit to the top pages one older page in above.
      if (container.scrollTop <= -(scrollHeight - 1000) + 2 && pagesLoaded < 2) {
        pagesLoaded += 1;
        scrollHeight += 3000;
      }
    });

    const result = await hydrateConversationHistory({
      scrollContainer: container,
      collect: () => [live('m1', 1)],
      wait,
      isComplete: () => pagesLoaded >= 2,
    });

    expect(result.reachedTop).toBe(true);
    // Straight to the top every pass, following the growing thread.
    expect(tops.slice(0, 2)).toEqual([-4000, -7000]);
    // A reading position far from the bottom is kept (measured from the bottom,
    // so the pages prepended above don't shift it).
    expect(container.scrollTop).toBe(-3000);
  });

  it('actually visits the top and preserves a near-bottom reading offset even with an already-complete capture', async () => {
    const container = document.createElement('div');
    container.style.flexDirection = 'column-reverse';
    Object.defineProperties(container, {
      clientHeight: { value: 1000 },
      scrollHeight: { value: 5000 },
      scrollTop: { value: -300, writable: true },
    });
    const wait = vi.fn(async () => {
      expect(container.scrollTop).toBe(-4000);
    });
    const result = await hydrateConversationHistory({
      scrollContainer: container,
      collect: () => [live('first', 1)],
      wait,
      isComplete: () => true,
    });
    expect(wait).toHaveBeenCalledTimes(1);
    expect(result.reachedTop).toBe(true);
    expect(container.scrollTop).toBe(-300);
  });

  it('stops scrolling after a conversation switch without restoring the old offset onto the new page', async () => {
    const container = document.createElement('div');
    Object.defineProperties(container, {
      clientHeight: { value: 1000 },
      scrollHeight: { value: 5000 },
      scrollTop: { value: 3000, writable: true },
    });
    let current = true;
    const collect = vi.fn(() => [live('old', 1)]);
    await expect(
      hydrateConversationHistory({
        scrollContainer: container,
        collect,
        wait: async () => {
          current = false;
          container.scrollTop = 750;
        },
        isComplete: () => true,
        isCurrent: () => current,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(collect).toHaveBeenCalledTimes(1);
    expect(container.scrollTop).toBe(750);
  });

  it('2026-09: reports failure when ChatGPT never completes the capture', async () => {
    const container = document.createElement('div');
    container.style.flexDirection = 'column-reverse';
    Object.defineProperties(container, {
      clientHeight: { value: 1000, configurable: true },
      scrollHeight: { value: 5000, configurable: true },
      scrollTop: { value: 0, writable: true, configurable: true },
    });
    const result = await hydrateConversationHistory({
      scrollContainer: container,
      collect: () => [],
      wait: async () => undefined,
      isComplete: () => false,
    });
    expect(result.reachedTop).toBe(false);
  });

  it('extends the idle limit only when an older native exchange arrives', async () => {
    const container = document.createElement('div');
    let height = 5000;
    Object.defineProperties(container, {
      clientHeight: { value: 1000 },
      scrollHeight: { get: () => height },
      scrollTop: { value: 4000, writable: true },
    });
    let oldest = 'latest';
    let waits = 0;
    const result = await hydrateConversationHistory({
      scrollContainer: container,
      collect: () => [live(oldest, 1)],
      isComplete: () => false,
      oldestLoadedId: () => oldest,
      maxIdleJumpPasses: 3,
      wait: async () => {
        // Every pass relayouts. Only the two newly seen exchanges are progress.
        height += 100;
        waits += 1;
        if (waits === 2) oldest = 'middle';
        if (waits === 4) oldest = 'earlier';
        if (waits === 6) oldest = 'middle';
      },
    });
    expect(result.reachedTop).toBe(false);
    expect(waits).toBe(7);
  });

  it('waits for a slow history page even when the mounted messages and height stay unchanged', async () => {
    const container = document.createElement('div');
    container.style.flexDirection = 'column-reverse';
    Object.defineProperties(container, {
      clientHeight: { value: 1000, configurable: true },
      scrollHeight: { value: 5000, configurable: true },
      scrollTop: { value: 0, writable: true, configurable: true },
    });
    let waits = 0;
    const result = await hydrateConversationHistory({
      scrollContainer: container,
      collect: () => [live('same', 1)],
      wait: async () => {
        waits += 1;
      },
      isComplete: () => waits >= 6,
      maxJumpPasses: 8,
    });
    expect(result.reachedTop).toBe(true);
    expect(waits).toBe(6);
  });
});

it('collects the unmounted bottom of a DOM-only thread when export starts midway and restores the reading offset', async () => {
  const container = document.createElement('div');
  Object.defineProperties(container, {
    clientHeight: {value: 650}, scrollHeight: {value: 1650}, scrollTop: {value: 500, writable: true}
  });
  const result = await hydrateConversationHistory({
    scrollContainer: container,
    collect: () => container.scrollTop >= 999 ? [live('last', 3)] :
      container.scrollTop > 0 ? [live('middle', 2)] : [live('first', 1)],
    wait: async () => {},
  });
  expect(result.messages.map(m => m.message.messageId)).toEqual(['first', 'middle', 'last']);
  expect(container.scrollTop).toBe(500);
});
