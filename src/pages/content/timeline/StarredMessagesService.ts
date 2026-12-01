/**
 * Service for managing starred messages across all conversations
 * Uses message passing to background script to prevent race conditions
 */
import { matchingStarSources } from './starredLookup';
import { beginHostStarEdit, hostStarKeys } from './hostStars';
import { eventBus } from './EventBus';
import type { StarredMessage, StarredMessagesData } from './starredTypes';

export class StarredMessagesService {
  /**
   * Send message to background script and wait for response
   */
  private static async sendMessage<T>(type: string, payload?: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type, payload }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok) {
          reject(new Error(response?.error || 'Operation failed'));
          return;
        }
        resolve(response as T);
      });
    });
  }

  /**
   * Get all starred messages from storage
   */
  static async getAllStarredMessages(): Promise<StarredMessagesData> {
    try {
      const response = await this.sendMessage<{ ok: boolean; data: StarredMessagesData }>(
        'gv.starred.getAll',
      );
      return response.data || { messages: {} };
    } catch (error) {
      console.error('[StarredMessagesService] Failed to get starred messages:', error);
      return { messages: {} };
    }
  }

  /**
   * Get starred messages for a specific conversation
   */
  static async getStarredMessagesForConversation(
    conversationId: string,
  ): Promise<StarredMessage[]> {
    try {
      const response = await this.sendMessage<{ ok: boolean; messages: StarredMessage[] }>(
        'gv.starred.getForConversation',
        { conversationId },
      );
      return response.messages || [];
    } catch (error) {
      console.error('[StarredMessagesService] Failed to get starred messages:', error);
      return [];
    }
  }

  /**
   * Add a starred message - delegated to background script
   */
  static async addStarredMessage(message: StarredMessage): Promise<void> {
    const undo = await beginHostStarEdit(message.conversationUrl, hostStarKeys(message.conversationId, message.conversationUrl), message.turnId, 'add');
    try {
      const response = await this.sendMessage<{ ok: boolean; added: boolean }>(
        'gv.starred.add',
        message,
      );

      if (response.added) {
        eventBus.emit('starred:added', {
          conversationId: message.conversationId,
          turnId: message.turnId,
        });
      }
    } catch (error) {
      await undo();
      console.error('[StarredMessagesService] Failed to add starred message:', error);
      throw error;
    }
  }

  /**
   * Remove a starred message - delegated to background script
   */
  static async removeStarredMessage(conversationId: string, turnId: string, conversationUrl?: string): Promise<void> {
    const url = conversationUrl ?? location.href;
    const all = await this.sendMessage<{ ok: boolean; data: StarredMessagesData }>('gv.starred.getAll');
    const sources = matchingStarSources(all.data, conversationId, url, turnId);
    const keysByOrigin = new Map<string, Set<string>>();
    for (const [bucket, sourceUrl] of [[conversationId, url], ...sources]) {
      const origin = new URL(sourceUrl, url).origin;
      const keys = keysByOrigin.get(origin) ?? new Set<string>();
      for (const key of hostStarKeys(bucket, sourceUrl)) keys.add(key);
      keysByOrigin.set(origin, keys);
    }
    const restore: (() => Promise<void>)[] = [];
    try {
      // The popup can address an already-open tab at each proven origin.
      // A content tab without access to another origin fails conservatively.
      for (const [origin, keys] of keysByOrigin) {
        restore.push(await beginHostStarEdit(origin, [...keys], turnId, 'remove'));
      }
      const response = await this.sendMessage<{ ok: boolean; removed: boolean }>(
        'gv.starred.remove', { conversationId, turnId, conversationUrl: url, sources },
      );
      if (response.removed) eventBus.emit('starred:removed', { conversationId, turnId });
    } catch (error) {
      await Promise.allSettled(restore.reverse().map(undo => undo()));
      console.error('[StarredMessagesService] Failed to remove starred message:', error);
      throw error;
    }
  }

  /**
   * Check if a message is starred
   */
  static async isMessageStarred(conversationId: string, turnId: string): Promise<boolean> {
    const messages = await this.getStarredMessagesForConversation(conversationId);
    return messages.some((m) => m.turnId === turnId);
  }

  /**
   * Get all starred messages sorted by timestamp (newest first)
   */
  static async getAllStarredMessagesSorted(): Promise<StarredMessage[]> {
    const data = await this.getAllStarredMessages();
    const allMessages: StarredMessage[] = [];

    Object.values(data.messages).forEach((messages) => {
      allMessages.push(...messages);
    });

    return allMessages.sort((a, b) => b.starredAt - a.starredAt);
  }

}
