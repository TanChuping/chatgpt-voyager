import { afterEach, describe, expect, it } from 'vitest';

import { syncThreadMirror } from '../threadMirror';

type Fiber = Record<string, unknown>;

const K1 = '11111111-aaaa-4aaa-8aaa-000000000001';
const K2 = '11111111-aaaa-4aaa-8aaa-000000000002';
const K3 = '11111111-aaaa-4aaa-8aaa-000000000003';

function entry(key: string, message: string, attachments: unknown[] = []) {
  return {
    id: `turn-${key}`,
    turn: {
      items: [
        { messageId: key, serverMessageId: key, message, attachments, chatGptFileAttachments: [] },
        { type: 'chatgpt-reasoning-group' },
      ],
    },
  };
}

/**
 * Build what the mirror reads from React: a mounted row whose fiber climbs to
 * the virtual-list component (`props.entries` + a `useRef` holding the layout)
 * and whose first host child is the list's relative container.
 */
function renderVirtualList(
  keys: string[],
  tops: number[],
  heights: number[],
  entries: unknown[],
  mountedKey = keys[keys.length - 1],
): HTMLElement {
  const container = document.createElement('div');
  container.style.position = 'relative';
  const row = document.createElement('div');
  row.setAttribute('data-turn-key', mountedKey);
  container.appendChild(row);
  document.body.appendChild(container);

  const hostFiber: Fiber = { tag: 5, stateNode: container, child: null };
  const layoutRef = { current: { turnKeys: keys, topOffsetsPx: tops, heightsPx: heights } };
  const listFiber: Fiber = {
    tag: 0,
    memoizedProps: { entries },
    memoizedState: { memoizedState: 42, next: { memoizedState: layoutRef, next: null } },
    child: hostFiber,
    return: null,
  };
  const rowFiber: Fiber = { tag: 5, memoizedProps: {}, return: { tag: 5, return: listFiber } };
  (row as unknown as Fiber)['__reactFiber$test'] = rowFiber;
  return container;
}

const anchors = () => Array.from(document.querySelectorAll<HTMLElement>('[data-gv-thread-anchor]'));

describe('thread mirror (2026-09 virtualised thread)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.body.removeAttribute('data-gv-thread-conversation');
    document.body.removeAttribute('data-gv-thread-status');
    history.replaceState({}, '', '/');
  });

  function ownedPage(id: string, key: string, active: boolean): HTMLElement {
    const page = document.createElement('div');
    page.setAttribute('data-app-shell-active-page', String(active));
    const main = document.createElement('main');
    page.appendChild(main);
    document.body.appendChild(page);
    const container = renderVirtualList([key], [0], [280], [entry(key, id)]);
    main.appendChild(container);
    const row = container.querySelector('[data-turn-key]')! as unknown as Fiber;
    const rowFiber = row['__reactFiber$test'] as Fiber;
    const list = (rowFiber.return as Fiber).return as Fiber;
    list.return = { memoizedProps: { conversationId: id }, return: null };
    return page;
  }

  it('ignores cached hidden conversations and follows reactivation without a page reload', () => {
    history.replaceState({}, '', '/c/A');
    const a = ownedPage('A', K1, true);
    expect(syncThreadMirror()).toBe(1);
    const b = ownedPage('B', K2, false);
    a.setAttribute('data-app-shell-active-page', 'false');
    b.setAttribute('data-app-shell-active-page', 'true');
    history.replaceState({}, '', '/c/B');
    expect(syncThreadMirror()).toBe(1);
    expect(b.querySelector('[data-gv-thread-anchor]')!.getAttribute('data-gv-thread-anchor')).toBe(
      K2,
    );
    expect(b.querySelector('main')!.getAttribute('data-gv-thread-conversation')).toBe('B');
    b.setAttribute('data-app-shell-active-page', 'false');
    a.setAttribute('data-app-shell-active-page', 'true');
    history.replaceState({}, '', '/c/A');
    expect(syncThreadMirror()).toBe(1);
    expect(a.querySelector('[data-gv-thread-anchor]')!.getAttribute('data-gv-thread-anchor')).toBe(
      K1,
    );
  });

  it('clears stale anchors when the URL changes before React commits the new conversation', () => {
    history.replaceState({}, '', '/c/A');
    const a = ownedPage('A', K1, true);
    syncThreadMirror();
    history.replaceState({}, '', '/c/B');
    expect(syncThreadMirror()).toBe(0);
    expect(a.querySelector('[data-gv-thread-anchor]')).toBeNull();
    expect(a.querySelector('main')!.getAttribute('data-gv-thread-status')).toBe('pending');
  });

  function setOwnerState(page: HTMLElement, values: Record<string, unknown>): void {
    const row = page.querySelector('[data-turn-key]')! as unknown as Fiber;
    const fiber = row['__reactFiber$test'] as Fiber;
    const list = (fiber.return as Fiber).return as Fiber;
    (list.return as Fiber).memoizedProps = values;
  }

  it('follows a new local conversation to its server route using native scroll ownership', () => {
    const local = 'local-chatgpt:new-chat';
    history.replaceState({}, '', `/c/${encodeURIComponent(local)}`);
    const page = ownedPage(local, K1, true);
    setOwnerState(page, { conversationId: local, scrollStateConversationId: local });
    expect(syncThreadMirror()).toBe(1);
    expect(page.querySelector('main')!.getAttribute('data-gv-thread-conversation')).toBe(
      encodeURIComponent(local),
    );
    history.replaceState({}, '', '/c/server-id');
    setOwnerState(page, { conversationId: local, scrollStateConversationId: 'server-id' });
    expect(syncThreadMirror()).toBe(1);
    expect(page.querySelector('main')!.getAttribute('data-gv-thread-status')).toBe('ready');
    expect(page.querySelector('main')!.getAttribute('data-gv-thread-conversation')).toBe(
      'server-id',
    );
  });

  it('does not accept a local conversation without matching scroll ownership', () => {
    history.replaceState({}, '', '/c/server-id');
    const page = ownedPage('local-chatgpt:other-chat', K1, true);
    expect(syncThreadMirror()).toBe(0);
    setOwnerState(page, {
      conversationId: 'local-chatgpt:other-chat',
      scrollStateConversationId: 'another-server-id',
    });
    expect(syncThreadMirror()).toBe(0);
  });

  it('rejects unrelated persisted IDs even if scroll state already matches the new URL', () => {
    history.replaceState({}, '', '/c/B');
    const page = ownedPage('A', K1, true);
    setOwnerState(page, { conversationId: 'A', scrollStateConversationId: 'B' });
    expect(syncThreadMirror()).toBe(0);
  });

  it('waits for loading to finish even when local and server ownership agree', () => {
    history.replaceState({}, '', '/c/server-id');
    const page = ownedPage('local-chatgpt:new-chat', K1, true);
    setOwnerState(page, {
      conversationId: 'local-chatgpt:new-chat',
      scrollStateConversationId: 'server-id',
      isConversationLoading: true,
    });
    expect(syncThreadMirror()).toBe(0);
  });

  it('writes one positioned anchor per loaded exchange, mounted or not', () => {
    renderVirtualList(
      [K1, K2, K3],
      [0, 280, 900],
      [280, 620, 400],
      [entry(K1, 'first'), entry(K2, 'second', [{ label: 'a.pdf', path: '' }]), entry(K3, 'third')],
    );

    expect(syncThreadMirror()).toBe(3);
    const list = anchors();
    expect(list.map((a) => a.getAttribute('data-gv-thread-anchor'))).toEqual([K1, K2, K3]);
    expect(list.map((a) => a.getAttribute('data-turn-id'))).toEqual([
      `u-${K1}`,
      `u-${K2}`,
      `u-${K3}`,
    ]);
    expect(list.map((a) => a.style.top)).toEqual(['0px', '280px', '900px']);
    expect(list[1].style.height).toBe('620px');
    expect(list[1].getAttribute('data-gv-text')).toBe('second');
    expect(list[1].getAttribute('data-gv-attachments')).toBe('["a.pdf"]');
    expect(list[0].hasAttribute('data-gv-attachments')).toBe(false);
  });

  it('reads November rows from the layout owner, retaining route/loading checks above wrappers', () => {
    history.replaceState({}, '', '/c/A');
    const page = ownedPage('A', K1, true);
    const row = page.querySelector('[data-turn-key]')! as unknown as Fiber;
    const list = ((row['__reactFiber$test'] as Fiber).return as Fiber).return as Fiber;
    const records = (list.memoizedProps as Fiber).entries;
    list.memoizedProps = { rows: records };
    let owner = list.return as Fiber;
    for (let i = 0; i < 38; i++) owner = { memoizedProps: {}, return: owner };
    list.return = owner;
    expect(syncThreadMirror()).toBe(1);
    expect(anchors()[0].getAttribute('data-gv-text')).toBe('A');
    history.replaceState({}, '', '/c/B');
    expect(syncThreadMirror()).toBe(0);
    expect(anchors()).toHaveLength(0);
  });

  it('pairs December list.rows with the inner layout ref and checks the outer owner', () => {
    history.replaceState({}, '', '/c/server-id');
    const page = ownedPage('local-chatgpt:new', K1, true);
    setOwnerState(page, {
      conversationId: 'local-chatgpt:new',
      scrollStateConversationId: 'server-id',
    });
    const row = page.querySelector('[data-turn-key]')! as unknown as Fiber;
    const list = ((row['__reactFiber$test'] as Fiber).return as Fiber).return as Fiber;
    const props = { rows: [entry(K1, 'first'), entry(K2, 'second')] };
    list.memoizedProps = { list: props, environment: {} };
    list.return = { memoizedProps: props, return: list.return };
    list.memoizedState = {
      memoizedState: { current: { turnKeys: [K1, K2], renderedRange: [0, 1] } },
      next: {
        memoizedState: {
          current: { turnKeys: [K1, K2], topOffsetsPx: [0, 558.1], heightsPx: [546, 156] },
        },
      },
    };

    expect(syncThreadMirror()).toBe(2);
    expect(anchors().map((a) => [a.dataset.gvText, a.style.top])).toEqual([
      ['first', '0px'],
      ['second', '558px'],
    ]);
    expect(page.querySelector('main')!.dataset.gvThreadStatus).toBe('ready');
    history.replaceState({}, '', '/c/another-id');
    expect(syncThreadMirror()).toBe(0);
    expect(anchors()).toHaveLength(0);
  });

  it('uses the committed alternate beyond 300 provider ancestors, not stale measurements', () => {
    const container = renderVirtualList([K1], [0], [280], [entry(K1, 'old')]);
    const row = container.querySelector('[data-turn-key]')! as unknown as Fiber;
    const old = row['__reactFiber$test'] as Fiber;
    const oldList = (old.return as Fiber).return as Fiber;
    const newList: Fiber = {
      ...oldList,
      memoizedProps: { rows: [entry(K1, 'current')] },
      memoizedState: {
        memoizedState: { current: { turnKeys: [K1], topOffsetsPx: [120], heightsPx: [400] } },
      },
    };
    const currentRoot: Fiber = {};
    const oldRoot: Fiber = { stateNode: { current: currentRoot } };
    currentRoot.stateNode = { current: currentRoot };
    for (const [list, root] of [
      [oldList, oldRoot],
      [newList, currentRoot],
    ]) {
      let parent = root;
      for (let i = 0; i < 312; i++) parent = { return: parent };
      list.return = parent;
    }
    old.alternate = { return: newList };
    expect(syncThreadMirror()).toBe(1);
    expect(anchors()[0].getAttribute('data-gv-text')).toBe('current');
    expect(anchors()[0].style.top).toBe('120px');
    expect(anchors()[0].style.height).toBe('400px');
  });

  it('follows re-measurement, paging and branch changes without duplicating anchors', () => {
    const container = renderVirtualList(
      [K2, K3],
      [0, 500],
      [500, 300],
      [entry(K2, 'b'), entry(K3, 'c')],
    );
    syncThreadMirror();
    container.remove();

    // Older history paged in above, K3 dropped (branch switch), K2 re-measured.
    renderVirtualList([K1, K2], [0, 350], [350, 480], [entry(K1, 'a'), entry(K2, 'b')], K2);
    syncThreadMirror();
    const list = anchors();
    expect(list.map((a) => a.getAttribute('data-gv-thread-anchor'))).toEqual([K1, K2]);
    expect(list[1].style.top).toBe('350px');
  });

  it('does nothing when no virtual list can be found', () => {
    const row = document.createElement('div');
    row.setAttribute('data-turn-key', K1);
    document.body.appendChild(row);
    expect(syncThreadMirror()).toBe(0);
    expect(anchors()).toHaveLength(0);
  });
});
