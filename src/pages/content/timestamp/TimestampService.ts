/**
 * Service for managing message timestamps
 */
import { type IStorageService, StorageFactory } from '@/core/services/StorageService';
import type { TurnId } from '@/core/types/common';
import { type TimestampEdit, queueTimestampEdits, readTimestampStore } from './timestampStore';

interface TimestampMap {
  [turnId: string]: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTimestampMap(value: unknown): value is TimestampMap {
  if (!isRecord(value)) return false;
  return Object.values(value).every(isFiniteTimestamp);
}

export class TimestampService {
  private timestamps: Map<string, Map<TurnId, number>> = new Map();
  private pendingEdits: TimestampEdit[] = [];
  private scheduled: Promise<void> | null = null;
  private readonly storageService: IStorageService;
  private readonly remote: boolean;

  constructor(storageService?: IStorageService) {
    this.storageService = storageService ?? StorageFactory.create('local');
    this.remote = !storageService && typeof chrome !== 'undefined' && !!chrome.runtime?.sendMessage;
  }

  async initialize(): Promise<void> {
    try {
      const { conversations } = await readTimestampStore(this.storageService);
      this.timestamps.clear();
      for (const [conversation, turns] of Object.entries(conversations)) {
        if (isTimestampMap(turns))
          this.timestamps.set(conversation, new Map(Object.entries(turns) as [TurnId, number][]));
      }
    } catch (error) {
      // Timestamp storage must not block timeline initialization.
      console.warn('[Timeline] Could not read message timestamps:', error);
    }
  }

  async recordTimestamp(conversationId: string, turnId: TurnId, timestamp?: number): Promise<void> {
    const ts = timestamp ?? Date.now();
    const conversationTimestamps = this.getConversationTimestamps(conversationId, true);
    const previous = conversationTimestamps.get(turnId);
    conversationTimestamps.set(turnId, ts);
    try {
      await this.schedulePersist({
        kind: 'record',
        conversationId,
        turnId,
        timestamp: ts,
      });
    } catch (error) {
      if (conversationTimestamps.get(turnId) === ts) {
        if (previous === undefined) conversationTimestamps.delete(turnId);
        else conversationTimestamps.set(turnId, previous);
      }
      throw error;
    }
  }

  getTimestamp(conversationId: string, turnId: TurnId): number | null {
    return this.timestamps.get(conversationId)?.get(turnId) ?? null;
  }

  async formatTimestamp(conversationId: string, turnId: TurnId): Promise<string> {
    const timestamp = this.getTimestamp(conversationId, turnId);
    if (timestamp == null) return '';
    return this.formatAbsoluteTime(timestamp);
  }

  formatAbsoluteTime(timestamp: number): string {
    const date = new Date(timestamp);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  }

  private schedulePersist(edit: TimestampEdit): Promise<void> {
    this.pendingEdits.push(edit);
    if (!this.scheduled) {
      this.scheduled = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(async () => {
        const batch = this.pendingEdits;
        this.pendingEdits = [];
        this.scheduled = null;
        if (this.remote) {
          const result = await chrome.runtime.sendMessage({
            type: 'gv.timestamp.edit',
            payload: batch,
          });
          if (!result?.ok) throw new Error(result?.error ?? 'timestamp_edit_failed');
        } else {
          await queueTimestampEdits(this.storageService, batch);
        }
      });
    }
    return this.scheduled;
  }

  async clearOldTimestamps(conversationId: string): Promise<void> {
    await this.schedulePersist({ kind: 'clear', conversationId });
    this.timestamps.delete(conversationId);
  }

  getLatestTimestampForConversation(conversationId: string): number | null {
    const conversationTimestamps = this.timestamps.get(conversationId);
    if (!conversationTimestamps || conversationTimestamps.size === 0) return null;

    let latestTimestamp = -Infinity;
    conversationTimestamps.forEach((timestamp) => {
      if (timestamp > latestTimestamp) {
        latestTimestamp = timestamp;
      }
    });

    return Number.isFinite(latestTimestamp) ? latestTimestamp : null;
  }

  async adoptTimestamps(
    sourceConversationId: string,
    targetConversationId: string,
    turnIds: TurnId[],
  ): Promise<void> {
    if (sourceConversationId === targetConversationId || turnIds.length === 0) return;

    const sourceTimestamps = this.timestamps.get(sourceConversationId);
    if (!sourceTimestamps || sourceTimestamps.size === 0) return;

    await this.schedulePersist({
      kind: 'adopt',
      conversationId: targetConversationId,
      source: sourceConversationId,
      turnIds,
    });
    const targetTimestamps = this.getConversationTimestamps(targetConversationId, true);
    let changed = false;

    turnIds.forEach((turnId) => {
      const timestamp = sourceTimestamps.get(turnId);
      if (timestamp == null || targetTimestamps.has(turnId)) return;

      targetTimestamps.set(turnId, timestamp);
      sourceTimestamps.delete(turnId);
      changed = true;
    });

    if (!changed) return;

    if (sourceTimestamps.size === 0) {
      this.timestamps.delete(sourceConversationId);
    }
  }

  private getConversationTimestamps(
    conversationId: string,
    createIfMissing: boolean,
  ): Map<TurnId, number> {
    const existing = this.timestamps.get(conversationId);
    if (existing) return existing;

    if (!createIfMissing) {
      return new Map<TurnId, number>();
    }

    const created = new Map<TurnId, number>();
    this.timestamps.set(conversationId, created);
    return created;
  }
}
