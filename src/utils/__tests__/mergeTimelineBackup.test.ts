import { expect, it } from 'vitest';

import { mergeForkNodes, mergeStarredMessages, mergeTimelineHierarchy } from '../merge';

function star(conversationId: string, turnId: string, content: string, starredAt: number) {
  return {
    conversationId,
    conversationUrl: 'https://chatgpt.com/c/' + conversationId,
    turnId,
    content,
    starredAt,
  };
}

function snapshot(label: string, updatedAt: number) {
  return {
    conversationUrl: 'https://chatgpt.com/c/chat',
    levels: { [label]: 2 },
    collapsed: [label],
    updatedAt,
  };
}

function fork(
  conversationId: string,
  forkGroupId: string,
  conversationTitle: string,
  createdAt: number,
) {
  return {
    conversationId,
    conversationUrl: 'https://chatgpt.com/c/' + conversationId,
    turnId: 'one',
    forkGroupId,
    forkIndex: 0,
    conversationTitle,
    createdAt,
  };
}

it.each([
  { localTime: 3, cloudTime: 1, winner: 'local' },
  { localTime: 1, cloudTime: 3, winner: 'cloud' },
  { localTime: 2, cloudTime: 2, winner: 'local' },
] as const)(
  'resolves backup conflicts at local $localTime and cloud $cloudTime',
  ({ localTime, cloudTime, winner }) => {
    const localStar = star('chat', 'one', 'local', localTime);
    const cloudStar = star('chat', 'one', 'cloud', cloudTime);
    expect(
      mergeStarredMessages(
        { messages: { chat: [localStar] } },
        { messages: { chat: [cloudStar] } },
      ),
    ).toEqual({ messages: { chat: [winner === 'local' ? localStar : cloudStar] } });

    const localHierarchy = snapshot('local', localTime);
    const cloudHierarchy = snapshot('cloud', cloudTime);
    expect(
      mergeTimelineHierarchy(
        { conversations: { chat: localHierarchy } },
        { conversations: { chat: cloudHierarchy } },
      ),
    ).toEqual({ conversations: { chat: winner === 'local' ? localHierarchy : cloudHierarchy } });

    const localFork = fork('chat', 'group', 'local', localTime);
    const cloudFork = fork('chat', 'group', 'cloud', cloudTime);
    expect(
      mergeForkNodes(
        { nodes: { chat: [localFork] }, groups: {} },
        { nodes: { chat: [cloudFork] }, groups: {} },
      ),
    ).toEqual({
      nodes: { chat: [winner === 'local' ? localFork : cloudFork] },
      groups: { group: ['chat:one'] },
    });
  },
);

it('keeps stars from each conversation and independent turns within a conversation', () => {
  const first = star('chat', 'one', 'first', 1);
  const second = star('chat', 'two', 'second', 2);
  const other = star('other', 'one', 'other', 3);
  const lone = star('lone', 'one', 'lone', 4);
  const result = mergeStarredMessages(
    { messages: { chat: [first], lone: [lone] } },
    { messages: { chat: [second], other: [other] } },
  );
  expect(result.messages).toEqual({
    chat: expect.arrayContaining([first, second]),
    other: [other],
    lone: [lone],
  });
  expect(result.messages.chat).toHaveLength(2);
});

it('keeps independent conversation snapshots on both sides', () => {
  const local = snapshot('one', 1);
  const cloud = snapshot('two', 2);
  expect(
    mergeTimelineHierarchy({ conversations: { left: local } }, { conversations: { right: cloud } }),
  ).toEqual({ conversations: { left: local, right: cloud } });
});

it('reconstructs the fork index across conversations, keeping separate groups on the same turn', () => {
  const a = fork('left', 'shared', 'left', 1);
  const b = fork('right', 'shared', 'right', 2);
  const c = fork('left', 'separate', 'left', 3);
  const result = mergeForkNodes(
    { nodes: { left: [a] }, groups: { stale: ['obsolete'] } },
    { nodes: { left: [c], right: [b] }, groups: {} },
  );
  expect(result.nodes).toEqual({ left: expect.arrayContaining([a, c]), right: [b] });
  expect(result.nodes.left).toHaveLength(2);
  expect(result.groups).toEqual({ shared: ['left:one', 'right:one'], separate: ['left:one'] });
});

it('treats missing records in historical backup payloads as empty', () => {
  // Old archives can omit entire sections despite the current static types.
  // @ts-expect-error historical input
  expect(mergeStarredMessages(null, undefined)).toEqual({ messages: {} });
  // @ts-expect-error historical input
  expect(mergeTimelineHierarchy(null, undefined)).toEqual({ conversations: {} });
  // @ts-expect-error historical input
  expect(mergeForkNodes(null, undefined)).toEqual({ nodes: {}, groups: {} });
});
