import type { ConversationReference } from './types';

export type ConversationSortMode = 'manual' | 'recent';

/** Render one row per conversation without changing the historical bucket. */
export function visibleConversationRows(rows: ConversationReference[]): ConversationReference[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    if (seen.has(row.conversationId)) return false;
    seen.add(row.conversationId);
    return true;
  });
}

function getConversationSortTime(conversation: ConversationReference): number {
  return conversation.lastOpenedAt ?? conversation.addedAt ?? 0;
}

export function sortConversationsByPriority(
  conversations: ConversationReference[],
  mode: ConversationSortMode = 'manual',
): ConversationReference[] {
  return [...conversations].sort((a, b) => {
    if (a.starred && !b.starred) return -1;
    if (!a.starred && b.starred) return 1;

    if (mode === 'manual') {
      const aIdx = a.sortIndex;
      const bIdx = b.sortIndex;
      if (aIdx != null && bIdx != null && aIdx !== bIdx) return aIdx - bIdx;
    }

    const timeDifference = getConversationSortTime(b) - getConversationSortTime(a);
    if (timeDifference !== 0) return timeDifference;
    return a.conversationId.localeCompare(b.conversationId);
  });
}
