import type { FolderData } from '../types';

type JsonRow = Record<string, unknown>;

// Chrome serializes object keys independently of their insertion order.
export function equalFolderValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => equalFolderValue(item, right[index]));
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  return Array.from(new Set([...Object.keys(left), ...Object.keys(right)])).every(key =>
    equalFolderValue(own(left, key), own(right, key)));
}

function own(object: JsonRow, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

function isRecord(value: unknown): value is JsonRow {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class FolderEditConflict extends Error {}

// Unchanged local fields retain other tabs' edits; unchanged remote fields
// can receive our edit. Two different edits to the same value require review.
function reconcile(
  before: unknown, mine: unknown, latest: unknown, bothChanged?: () => unknown,
): unknown {
  if (equalFolderValue(mine, before) || equalFolderValue(mine, latest)) return latest;
  if (equalFolderValue(latest, before)) return mine;
  if (bothChanged) return bothChanged();
  throw new FolderEditConflict('A folder value changed in another tab');
}

type FieldMerge = (key: string, before: unknown, mine: unknown, latest: unknown) => unknown;

function fields(before: unknown, mine: unknown, latest: unknown, merge: FieldMerge): JsonRow {
  if (!isRecord(before) || !isRecord(mine) || !isRecord(latest)) {
    throw new FolderEditConflict('A record was removed or concurrently replaced');
  }
  const result: [string, unknown][] = [];
  for (const key of new Set([...Object.keys(latest), ...Object.keys(mine), ...Object.keys(before)])) {
    const b = own(before, key);
    const m = own(mine, key);
    const c = own(latest, key);
    const value = reconcile(b, m, c, () => merge(key, b, m, c));
    if (value !== undefined) result.push([key, value]);
  }
  return Object.fromEntries(result);
}

function recordField(key: string, _before: unknown, mine: unknown, latest: unknown): unknown {
  if ((key === 'updatedAt' || key === 'lastOpenedAt') &&
      typeof mine === 'number' && typeof latest === 'number') return Math.max(mine, latest);
  throw new FolderEditConflict('Both tabs edited the same folder field');
}

function indexRows(rows: unknown, id: string): Map<string, JsonRow> {
  if (!Array.isArray(rows)) throw new FolderEditConflict('Missing or replaced folder list');
  const result = new Map<string, JsonRow>();
  for (const row of rows) {
    if (!isRecord(row)) throw new FolderEditConflict('Invalid legacy folder record');
    const key = row[id];
    if (typeof key !== 'string' || result.has(key)) {
      throw new FolderEditConflict('Cannot uniquely identify a legacy folder record');
    }
    result.set(key, row);
  }
  return result;
}

function list(before: unknown, mine: unknown, latest: unknown, id: string): unknown[] {
  const b = indexRows(before, id);
  const m = indexRows(mine, id);
  const c = indexRows(latest, id);
  const result: unknown[] = [];
  for (const key of new Set([...c.keys(), ...m.keys(), ...b.keys()])) {
    const row = reconcile(b.get(key), m.get(key), c.get(key),
      () => fields(b.get(key), m.get(key), c.get(key), recordField));
    if (row !== undefined) result.push(row);
  }
  return result;
}

export function mergeFolderEdits(base: FolderData, proposed: FolderData, current: FolderData): FolderData {
  return reconcile(base, proposed, current, () => fields(base, proposed, current, (key, b, m, c) => {
    if (key === 'folders') return list(b, m, c, 'id');
    if (key === 'folderContents') {
      return fields(b, m, c, (_folderId, oldList, myList, currentList) =>
        list(oldList, myList, currentList, 'conversationId'));
    }
    return recordField(key, b, m, c);
  })) as FolderData;
}
