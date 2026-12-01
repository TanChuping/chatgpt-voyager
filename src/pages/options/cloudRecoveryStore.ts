import type { LocalBackup, LocalSection } from '@/features/localTransfer/model';

import type { CloudBackupSectionSummary } from './cloudEnvelope';

const DB_NAME = 'gpt-voyager-cloud-sync-v1';
const DB_VERSION = 1;
const STORE_RECOVERY = 'recovery_ring';
const STORE_PENDING_UPLOADS = 'pending_uploads';
const STORE_SCOPES = 'sync_scopes';

export const MAX_CLEAN_RECOVERY_ENTRIES_PER_SCOPE = 5;

export interface CloudRecoveryEntry {
  id: string;
  /** Composite local scope: `${chatgptFingerprint}|${hostOrigin}` */
  localScopeKey: string;
  /** Composite cloud scope: `${drivePermissionId}|${chatgptFingerprint}|${hostOrigin}` */
  cloudScopeKey: string;
  createdAt: string;
  mode: 'merge' | 'replace';
  sourceSnapshotId: string;
  selectedSections: LocalSection[];
  status: 'in-progress' | 'completed' | 'failed';
  /** Pinned when apply crashed, disconnected, or failed rollback — never auto-evicted. */
  needsVerification: boolean;
  failureCode?: string;
  backup: LocalBackup;
}

export interface PendingDriveUploadRecord {
  cloudScopeKey: string;
  operationId: string;
  driveFileId: string;
  folderId: string;
  fileName: string;
  snapshotId: string;
  parentSnapshotId: string | null;
  expectedFileSha256: string;
  expectedContentSha256: string;
  /** Present on new records, so an indeterminate create can be retried under the same ID. */
  multipart?: { contentType: string; body: ArrayBuffer };
  byteLength: number;
  sectionSummary: CloudBackupSectionSummary;
  createdAt: string;
}

export interface CloudSyncScopeState {
  cloudScopeKey: string;
  drivePermissionId: string;
  chatgptFingerprint: string;
  hostOrigin: 'https://chatgpt.com' | 'https://chat.openai.com';
  confirmedAt: string | null;
  lastSyncedSnapshotId: string | null;
  lastSectionSummary: CloudBackupSectionSummary | null;
  lastBackupAt: string | null;
  lastRestoreAt: string | null;
}

export function buildLocalRecoveryScopeKey(
  chatgptFingerprint: string,
  hostOrigin: string,
): string {
  return `${chatgptFingerprint}|${hostOrigin}`;
}

export function buildCloudSyncScopeKey(
  drivePermissionId: string,
  chatgptFingerprint: string,
  hostOrigin: string,
): string {
  return `${drivePermissionId}|${chatgptFingerprint}|${hostOrigin}`;
}

function openCloudSyncDb(idbFactory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idbFactory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_RECOVERY)) {
        const recovery = db.createObjectStore(STORE_RECOVERY, { keyPath: 'id' });
        recovery.createIndex('byLocalScope', 'localScopeKey', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_PENDING_UPLOADS)) {
        db.createObjectStore(STORE_PENDING_UPLOADS, { keyPath: 'cloudScopeKey' });
      }
      if (!db.objectStoreNames.contains(STORE_SCOPES)) {
        db.createObjectStore(STORE_SCOPES, { keyPath: 'cloudScopeKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error('backup'));
  });
}

async function withDb<T>(
  work: (db: IDBDatabase) => Promise<T>,
  idbFactory?: IDBFactory,
): Promise<T> {
  const db = await openCloudSyncDb(idbFactory);
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

function trimSettledRecoveryEntries(
  store: IDBObjectStore,
  records: CloudRecoveryEntry[],
  maximum: number,
): void {
  const clean = records
    .filter((record) => record.status !== 'in-progress' && !record.needsVerification)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  for (const record of clean.slice(Math.max(0, maximum))) {
    store.delete(record.id);
  }
}

/**
 * Persist a pre-apply recovery copy before `apply` mutates any local store.
 * Also marks any leftover 'in-progress' entry from a prior crashed page as `needsVerification = true`.
 */
export async function saveCloudRecoverySnapshot(
  input: Omit<CloudRecoveryEntry, 'id' | 'createdAt' | 'status' | 'needsVerification'>,
  options: { idb?: IDBFactory; maxCleanEntries?: number } = {},
): Promise<CloudRecoveryEntry> {
  const maxClean = options.maxCleanEntries ?? MAX_CLEAN_RECOVERY_ENTRIES_PER_SCOPE;
  const entry: CloudRecoveryEntry = {
    ...input,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    status: 'in-progress',
    needsVerification: true,
    backup: structuredClone(input.backup),
  };

  await withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_RECOVERY, 'readwrite');
        const store = tx.objectStore(STORE_RECOVERY);
        const index = store.index('byLocalScope');
        const listReq = index.getAll(input.localScopeKey);

        listReq.onsuccess = () => {
          const existing = (listReq.result as CloudRecoveryEntry[]) ?? [];

          for (const prev of existing) {
            if (prev.status === 'in-progress') {
              // Prior apply never reached finalization (e.g. tab closed mid-write); pin it!
              store.put({
                ...prev,
                status: 'failed',
                needsVerification: true,
                failureCode: prev.failureCode ?? 'interrupted',
              } satisfies CloudRecoveryEntry);
            }
          }

          trimSettledRecoveryEntries(store, existing, maxClean - 1);
          store.put(entry);
        };
        listReq.onerror = () => reject(new Error('backup'));
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );

  return entry;
}

export async function finalizeCloudRecoverySnapshot(
  id: string,
  outcome: { ok: true } | { ok: false; failureCode: string; needsVerification: boolean },
  options: { idb?: IDBFactory; maxCleanEntries?: number } = {},
): Promise<void> {
  const maxClean = options.maxCleanEntries ?? MAX_CLEAN_RECOVERY_ENTRIES_PER_SCOPE;
  await withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_RECOVERY, 'readwrite');
        const store = tx.objectStore(STORE_RECOVERY);
        const getReq = store.get(id);

        getReq.onsuccess = () => {
          const record = getReq.result as CloudRecoveryEntry | undefined;
          if (!record) return;
          const updated: CloudRecoveryEntry = outcome.ok
            ? { ...record, status: 'completed', needsVerification: false, failureCode: undefined }
            : {
                ...record,
                status: 'failed',
                needsVerification: outcome.needsVerification,
                failureCode: outcome.failureCode,
              };
          store.put(updated);

          if (!updated.needsVerification) {
            const listReq = store.index('byLocalScope').getAll(record.localScopeKey);
            listReq.onsuccess = () => trimSettledRecoveryEntries(store, listReq.result, maxClean);
          }
        };
        getReq.onerror = () => reject(new Error('backup'));
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );
}

export async function acknowledgeCloudRecoveryVerification(
  id: string,
  options: { idb?: IDBFactory; maxCleanEntries?: number } = {},
): Promise<void> {
  await withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_RECOVERY, 'readwrite');
        const store = tx.objectStore(STORE_RECOVERY);
        const req = store.get(id);
        req.onsuccess = () => {
          const record = req.result as CloudRecoveryEntry | undefined;
          if (!record) return;
          if (record.status === 'in-progress') return;
          store.put({ ...record, needsVerification: false } satisfies CloudRecoveryEntry);
          const listReq = store.index('byLocalScope').getAll(record.localScopeKey);
          listReq.onsuccess = () =>
            trimSettledRecoveryEntries(
              store,
              listReq.result,
              options.maxCleanEntries ?? MAX_CLEAN_RECOVERY_ENTRIES_PER_SCOPE,
            );
        };
        req.onerror = () => reject(new Error('backup'));
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );
}

export async function listCloudRecoverySnapshots(
  localScopeKey: string,
  options: { idb?: IDBFactory } = {},
): Promise<CloudRecoveryEntry[]> {
  return withDb(
    (db) =>
      new Promise<CloudRecoveryEntry[]>((resolve, reject) => {
        const tx = db.transaction(STORE_RECOVERY, 'readwrite');
        const store = tx.objectStore(STORE_RECOVERY);
        const req = store.index('byLocalScope').getAll(localScopeKey);
        let records: CloudRecoveryEntry[] = [];

        req.onsuccess = () => {
          const raw = (req.result as CloudRecoveryEntry[]) ?? [];
          records = raw.map((item) => {
            if (item.status === 'in-progress') {
              const flagged: CloudRecoveryEntry = {
                ...item,
                status: 'failed',
                needsVerification: true,
                failureCode: item.failureCode ?? 'interrupted',
              };
              store.put(flagged);
              return flagged;
            }
            return item;
          });
        };
        req.onerror = () => reject(new Error('backup'));
        tx.oncomplete = () =>
          resolve(records.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );
}

export async function getPendingDriveUpload(
  cloudScopeKey: string,
  options: { idb?: IDBFactory } = {},
): Promise<PendingDriveUploadRecord | null> {
  return withDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_PENDING_UPLOADS, 'readonly');
        const req = tx.objectStore(STORE_PENDING_UPLOADS).get(cloudScopeKey);
        tx.oncomplete = () => resolve((req.result as PendingDriveUploadRecord | undefined) ?? null);
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );
}

export async function savePendingDriveUpload(
  record: PendingDriveUploadRecord,
  options: { idb?: IDBFactory } = {},
): Promise<void> {
  await withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PENDING_UPLOADS, 'readwrite');
        tx.objectStore(STORE_PENDING_UPLOADS).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );
}

export async function clearPendingDriveUpload(
  cloudScopeKey: string,
  options: { idb?: IDBFactory } = {},
): Promise<void> {
  await withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PENDING_UPLOADS, 'readwrite');
        tx.objectStore(STORE_PENDING_UPLOADS).delete(cloudScopeKey);
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );
}

/** Commit the verified head together with its journal deletion before reporting success. */
export async function completePendingDriveUpload(
  pending: PendingDriveUploadRecord,
  options: { idb?: IDBFactory } = {},
): Promise<void> {
  await withDb((db) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_PENDING_UPLOADS, STORE_SCOPES], 'readwrite');
    const journal = tx.objectStore(STORE_PENDING_UPLOADS);
    const scopes = tx.objectStore(STORE_SCOPES);
    const current = journal.get(pending.cloudScopeKey);
    current.onsuccess = () => {
      if (current.result?.operationId !== pending.operationId) {
        tx.abort();
        return;
      }
      const state = scopes.get(pending.cloudScopeKey);
      state.onsuccess = () => {
        if (state.result) {
          scopes.put({
            ...state.result,
            lastSyncedSnapshotId: pending.snapshotId,
            lastSectionSummary: pending.sectionSummary,
            lastBackupAt: pending.createdAt,
          });
        }
        journal.delete(pending.cloudScopeKey);
      };
    };
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(new Error('backup'));
  }), options.idb);
}

export async function getCloudSyncScopeState(
  cloudScopeKey: string,
  options: { idb?: IDBFactory } = {},
): Promise<CloudSyncScopeState | null> {
  return withDb(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_SCOPES, 'readonly');
        const req = tx.objectStore(STORE_SCOPES).get(cloudScopeKey);
        tx.oncomplete = () => resolve((req.result as CloudSyncScopeState | undefined) ?? null);
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );
}

/** Update the original scope without overwriting fields committed by another workbench. */
export async function updateCloudSyncScopeState(
  initial: CloudSyncScopeState,
  changes: Partial<Pick<CloudSyncScopeState,
    'confirmedAt' | 'lastRestoreAt' | 'lastSyncedSnapshotId' | 'lastSectionSummary'>>,
  options: { idb?: IDBFactory } = {},
): Promise<CloudSyncScopeState> {
  return withDb((db) => new Promise<CloudSyncScopeState>((resolve, reject) => {
    const tx = db.transaction(STORE_SCOPES, 'readwrite');
    const scopes = tx.objectStore(STORE_SCOPES);
    const get = scopes.get(initial.cloudScopeKey);
    let next: CloudSyncScopeState;
    get.onsuccess = () => {
      next = { ...(get.result ?? initial), ...changes };
      scopes.put(next);
    };
    tx.oncomplete = () => resolve(next);
    tx.onerror = tx.onabort = () => reject(new Error('backup'));
  }), options.idb);
}

export async function saveCloudSyncScopeState(
  state: CloudSyncScopeState,
  options: { idb?: IDBFactory } = {},
): Promise<void> {
  await withDb(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_SCOPES, 'readwrite');
        tx.objectStore(STORE_SCOPES).put(state);
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error('backup'));
      }),
    options.idb,
  );
}
