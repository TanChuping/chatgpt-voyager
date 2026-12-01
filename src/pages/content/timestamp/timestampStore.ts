import type { IStorageService } from '@/core/services/StorageService';
import { type StorageKey, StorageKeys } from '@/core/types/common';

export type TimestampEdit =
  | {
      kind: 'record';
      conversationId: string;
      turnId: string;
      timestamp: number;
    }
  | { kind: 'clear'; conversationId: string }
  | {
      kind: 'adopt';
      conversationId: string;
      source: string;
      turnIds: string[];
    };

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function isTimestampEdit(v: unknown): v is TimestampEdit {
  if (!object(v) || typeof v.conversationId !== 'string' || !v.conversationId) return false;
  switch (v.kind) {
    case 'record':
      return typeof v.turnId === 'string' && !!v.turnId && Number.isFinite(v.timestamp);
    case 'clear':
      return true;
    case 'adopt':
      return (
        typeof v.source === 'string' &&
        v.source !== v.conversationId &&
        Array.isArray(v.turnIds) &&
        v.turnIds.every((id) => typeof id === 'string')
      );
    default:
      return false;
  }
}

async function read(storage: IStorageService, key: StorageKey): Promise<unknown> {
  const result = await storage.get<unknown>(key);
  if (result.success) return result.data;
  if (result.error.message === 'Key not found' || result.error.message === 'Key not found: ' + key)
    return undefined;
  throw result.error;
}

export async function readTimestampStore(storage: IStorageService) {
  let key: StorageKey = StorageKeys.GV_MESSAGE_TIMESTAMPS;
  let value = await read(storage, key);
  // A v1 turn id cannot identify its owning conversation. Keep the entire
  // flat value untouched and store only newly observed scoped events separately.
  if (object(value) && Object.values(value).every(Number.isFinite)) {
    key = StorageKeys.GV_SCOPED_TIMESTAMPS_FOR_LEGACY;
    value = await read(storage, key);
  }
  if (value === undefined) value = { version: 2, conversations: {} };
  if (!object(value) || value.version !== 2 || !object(value.conversations)) {
    throw new Error('invalid_timestamp_store');
  }
  return { key, value, conversations: value.conversations };
}

let pending: Promise<void> = Promise.resolve();
export function queueTimestampEdits(
  storage: IStorageService,
  edits: TimestampEdit[],
): Promise<void> {
  const mutate = async () => {
    const { key, value, conversations } = await readTimestampStore(storage);
    const rows = { ...conversations };
    const row = (id: string) => {
      if (!Object.hasOwn(rows, id)) return {};
      const current = rows[id];
      if (!object(current)) throw new Error('invalid_timestamp_row');
      return { ...current };
    };
    for (const edit of edits) {
      if (edit.kind === 'clear') {
        delete rows[edit.conversationId];
        continue;
      }
      const target = row(edit.conversationId);
      if (edit.kind === 'record') {
        rows[edit.conversationId] = { ...target, [edit.turnId]: edit.timestamp };
      } else {
        const source = row(edit.source);
        for (const id of edit.turnIds) {
          if (!Number.isFinite(source[id]) || Object.hasOwn(target, id)) continue;
          Object.defineProperty(target, id, {
            value: source[id],
            configurable: true,
            enumerable: true,
            writable: true,
          });
          delete source[id];
        }
        if (Object.keys(target).length) rows[edit.conversationId] = target;
        if (Object.keys(source).length) rows[edit.source] = source;
        else delete rows[edit.source];
      }
    }
    const result = await storage.set(key, { ...value, conversations: rows });
    if (!result.success) throw result.error;
  };
  const transaction = pending.then(mutate);
  pending = transaction.catch(() => {});
  return transaction;
}
