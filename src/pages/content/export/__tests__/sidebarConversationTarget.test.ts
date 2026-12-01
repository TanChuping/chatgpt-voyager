import { afterEach, expect, it } from 'vitest';

import { resolveSidebarConversationTarget } from '../sidebarConversationTarget';

afterEach(() => document.body.replaceChildren());

it('selects the owning ChatGPT history row even when another row has the same title', () => {
  const ids = ['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'];
  document.body.innerHTML = ids.map((id) => `<li><a href="https://chatgpt.com/c/${id}">Shared title</a>
    <button data-testid="history-item-${id}-options"></button></li>`).join('');
  const trigger = document.querySelectorAll('button')[1];
  expect(resolveSidebarConversationTarget(trigger)).toMatchObject({
    conversationId: ids[1], url: `https://chatgpt.com/c/${ids[1]}`, title: 'Shared title',
  });
  document.body.appendChild(trigger);
  trigger.setAttribute('aria-label', 'More options for Shared title');
  expect(resolveSidebarConversationTarget(trigger)).toBeNull();
});

it('resolves an options button nested inside its conversation link', () => {
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  document.body.innerHTML = `<a href="https://chatgpt.com/c/${id}">Nested title
    <button data-conversation-options-trigger></button></a>`;
  expect(resolveSidebarConversationTarget(document.querySelector('button')!)?.conversationId).toBe(id);
});
