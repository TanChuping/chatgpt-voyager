export const PLAIN_RECOVERY_KEY = 'gvPlainTextInputRecoveryV1';
export const RECOVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface RecoveryDraft {
  createdAt: number;
  routeKey: string;
  slotKey: string;
  text: string;
}

export interface RecoveryChange {
  expected: RecoveryDraft | null;
  next: RecoveryDraft | null;
}

export function isRecoveryDraft(value: unknown): value is RecoveryDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const draft = value as Partial<RecoveryDraft>;
  return (
    typeof draft.createdAt === 'number' &&
    Number.isFinite(draft.createdAt) &&
    typeof draft.routeKey === 'string' &&
    typeof draft.slotKey === 'string' &&
    typeof draft.text === 'string'
  );
}
