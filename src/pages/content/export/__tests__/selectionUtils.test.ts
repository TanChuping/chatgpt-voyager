import { expect, it } from 'vitest';

import { groupSelectedMessagesByTurn, resolveInitialSelectedMessageIds } from '../selectionUtils';

it('exports selected turns in visual order, including partial and starred turns', () => {
  const assistantOnly = { messageId: 't2:a', role: 'assistant' as const, text: 'A2', starred: false };
  const question = { messageId: 't1:u', role: 'user' as const, text: 'U1', starred: true };
  const reply = { messageId: 't1:a', role: 'assistant' as const, text: 'A1', starred: false };
  const turns = groupSelectedMessagesByTurn([assistantOnly, question, reply]);
  expect(turns.map(turn => turn.turnId)).toEqual(['t2', 't1']);
  expect(turns[0].user).toBeUndefined();
  expect(turns[0].assistant?.text).toBe('A2');
  expect(turns[1]).toMatchObject({ user: { text: 'U1' }, assistant: { text: 'A1' }, starred: true });
});

it('preselects only the requested message if it is available', () => {
  const ids = ['t1:u', 't1:a'];
  expect([...resolveInitialSelectedMessageIds(ids, 't1:a')]).toEqual(['t1:a']);
  expect(resolveInitialSelectedMessageIds(ids, 't9:a').size).toBe(0);
  expect(resolveInitialSelectedMessageIds(ids, null).size).toBe(0);
});
