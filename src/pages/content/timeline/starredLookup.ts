import { isSameStarConversation } from '@/core/utils/conversationIdentity';

import type { StarredMessage, StarredMessagesData } from './starredTypes';

function upsertMessage(messageMap: Map<string, StarredMessage>, message: StarredMessage): void {
  const existing = messageMap.get(message.turnId);
  if (!existing || message.starredAt >= existing.starredAt) {
    messageMap.set(message.turnId, message);
  }
}

export function findMatchingStarredMessages(
  data: StarredMessagesData,
  conversationId: string,
  currentUrl: string,
): {
  messages: StarredMessage[];
  sourceConversationIds: string[];
} {
  const messageMap = new Map<string, StarredMessage>();
  const sourceConversationIds = new Set<string>();
  for (const [sourceConversationId, messages] of Object.entries(data.messages)) {
    const matchedMessages = messages.filter(message =>
      message.conversationUrl ? isSameStarConversation(message.conversationUrl, currentUrl) :
        sourceConversationId === conversationId);
    if (matchedMessages.length === 0) continue;

    sourceConversationIds.add(sourceConversationId);
    matchedMessages.forEach((message) => upsertMessage(messageMap, message));
  }

  return {
    messages: Array.from(messageMap.values()),
    sourceConversationIds: Array.from(sourceConversationIds),
  };
}

/** Only this turn's identifiable source records authorize a host edit. */
export function matchingStarSources(data: StarredMessagesData, id: string, url: string, turnId: string): [string, string][] {
  const sources: [string, string][] = [];
  for (const [bucket, entries] of Object.entries(data.messages)) {
    for (const entry of entries) {
      if (entry?.turnId !== turnId) continue;
      if (entry.conversationUrl ? isSameStarConversation(entry.conversationUrl, url) : bucket === id) {
        sources.push([bucket, entry.conversationUrl || url]);
      }
    }
  }
  return sources.sort(([a, x], [b, y]) => a.localeCompare(b) || x.localeCompare(y));
}
