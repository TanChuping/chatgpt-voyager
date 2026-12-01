import {
  PLAIN_RECOVERY_KEY,
  RECOVERY_TTL_MS,
  isRecoveryDraft,
  type RecoveryChange,
} from '@/core/types/plainTextRecovery';

let writes: Promise<unknown> = Promise.resolve();
const MAX_RECOVERY_DRAFTS = 20;

async function applyChange(change: RecoveryChange): Promise<boolean> {
  const { expected, next } = change;
  if (
    (expected !== null && !isRecoveryDraft(expected)) ||
    (next !== null && !isRecoveryDraft(next))
  ) {
    return false;
  }
  const target = next ?? expected;
  if (
    !target ||
    (expected && (expected.routeKey !== target.routeKey || expected.slotKey !== target.slotKey))
  )
    return false;
  const id = target.routeKey + '\n' + target.slotKey;
  const result = await chrome.storage.local.get(PLAIN_RECOVERY_KEY);
  const old = result[PLAIN_RECOVERY_KEY];
  // A future-format value is user data. Leave it intact and keep the editor.
  if (old !== undefined && (old === null || typeof old !== 'object' || Array.isArray(old)))
    return false;
  const data: Record<string, unknown> = { ...old };
  const existing = data[id];
  if (!next && existing === undefined) return true;
  if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(next) && next)
    return true;
  // A known expired record is invisible to the content reader. Reuse its
  // own slot; unrelated records (including unknown fields) remain untouched.
  const replacingExpired =
    expected === null &&
    isRecoveryDraft(existing) &&
    existing.routeKey === target.routeKey &&
    existing.slotKey === target.slotKey &&
    Date.now() - existing.createdAt > RECOVERY_TTL_MS;
  if (
    !replacingExpired &&
    (expected === null
      ? existing !== undefined
      : JSON.stringify(existing) !== JSON.stringify(expected))
  )
    return false;

  if (next) {
    if (existing === undefined) {
      const currentCount = Object.values(data).filter(
        (row) => isRecoveryDraft(row) && Date.now() - row.createdAt <= RECOVERY_TTL_MS,
      ).length;
      // Do not evict someone else's recoverable draft to fit a new one.
      if (currentCount >= MAX_RECOVERY_DRAFTS) return false;
    }
    data[id] = { ...(isRecoveryDraft(existing) ? existing : {}), ...next };
  } else {
    delete data[id];
  }
  await chrome.storage.local.set({ [PLAIN_RECOVERY_KEY]: data });
  return true;
}

/** All content tabs send single-entry edits to this service worker. */
export function updatePlainTextRecovery(change: RecoveryChange): Promise<boolean> {
  const operation = writes.then(() => applyChange(change));
  writes = operation.catch(() => undefined);
  return operation;
}
