import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CLOUD_SETTINGS_FORMAT, type CloudSettingsSnapshot } from '@/core/services/CloudSettingsBackupService';
import { StorageKeys } from '@/core/types/common';
import { LOCAL_BACKUP_FORMAT, type LocalBackup } from '@/features/localTransfer/model';

import {
  CloudDriveError,
  CloudDriveSession,
  OFFICIAL_CWS_EXTENSION_ID,
  PLACEHOLDER_GOOGLE_OAUTH_CLIENT_ID,
  PRODUCTION_GOOGLE_OAUTH_CLIENT_ID,
  assertValidAppProperties,
  getManifestOAuthStatus,
} from '../cloudDriveClient';
import {
  CLOUD_BACKUP_FORMAT,
  CloudEnvelopeError,
  MAX_CLOUD_BACKUP_BYTES,
  countSummaryFavorites,
  decodeAndValidateCloudBackupBytes,
  detectSummaryShrinkage,
  encodeCloudBackupEnvelope,
  formatCompactAppPropertyCounts,
  parseCompactAppPropertyCounts,
  sha256Hex,
  summarizeBackupSections,
} from '../cloudEnvelope';
import {
  acknowledgeCloudRecoveryVerification,
  buildCloudSyncScopeKey,
  buildLocalRecoveryScopeKey,
  finalizeCloudRecoverySnapshot,
  getPendingDriveUpload,
  getCloudSyncScopeState,
  saveCloudSyncScopeState,
  updateCloudSyncScopeState,
  listCloudRecoverySnapshots,
  saveCloudRecoverySnapshot,
} from '../cloudRecoveryStore';

const ACCOUNT_A = 'a'.repeat(64);
const ACCOUNT_B = 'b'.repeat(64);

function makeSampleBackup(accountFingerprint = ACCOUNT_A): LocalBackup {
  return {
    format: LOCAL_BACKUP_FORMAT,
    exportedAt: '2026-12-01T10:00:00.000Z',
    accountFingerprint,
    sections: {
      folders: {
        folders: [
          {
            id: 'f-1',
            name: 'Work',
            parentId: null,
            isExpanded: true,
            instructions: 'Be concise',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        folderContents: {
          'f-1': [{ conversationId: 'conv-1', title: 'Spec', url: '/c/conv-1', addedAt: 1 }],
        },
      },
      favorites: {
        shared: {
          messages: {
            'conv-1': [
              {
                turnId: 'turn-1',
                conversationId: 'conv-1',
                conversationUrl: 'https://chatgpt.com/c/conv-1',
                content: 'Starred reply',
                starredAt: 1,
              },
            ],
          },
        },
        legacy: {},
      },
      textPins: {
        'conv-1': [{ id: 'pin-1', turnId: 'turn-1', text: 'Key formula' }],
      },
      highlights: {
        'conv-1': [
          {
            id: 'hl-1',
            messageId: 'turn-1',
            start: 0,
            end: 4,
            quote: 'Spec',
            color: 'yellow',
            note: 'Check edge case',
            updatedAt: 1,
          },
        ],
      },
      prompts: [{ id: 'pr-1', name: 'Review', text: 'Review carefully', tags: ['dev'], createdAt: 1 }],
    },
  };
}

function makeSampleSettings(): CloudSettingsSnapshot {
  return {
    format: CLOUD_SETTINGS_FORMAT,
    exportedAt: '2026-12-01T10:00:00.000Z',
    version: '1.9.7',
    entries: {
      [StorageKeys.LANGUAGE]: 'zh',
      [StorageKeys.CHAT_WIDTH]: 82,
    },
  };
}

/**
 * Minimal synchronous/microtask in-memory IDBFactory supporting keyPath stores and indexes
 * used by `cloudRecoveryStore.ts` and `cloudDriveClient.ts`.
 */
function createMemoryIdbFactory(): IDBFactory {
  const databases = new Map<
    string,
    {
      stores: Map<
        string,
        { keyPath: string; indexes: Map<string, string>; records: Map<string, unknown> }
      >;
    }
  >();

  return {
    open(name: string) {
      const req: Record<string, any> = {
        result: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        let dbEntry = databases.get(name);
        const isNew = !dbEntry;
        if (!dbEntry) {
          dbEntry = { stores: new Map() };
          databases.set(name, dbEntry);
        }
        const storeMeta = dbEntry.stores;
        const db = {
          objectStoreNames: {
            contains: (s: string) => storeMeta.has(s),
          },
          createObjectStore(storeName: string, opts: { keyPath: string }) {
            const created = {
              keyPath: opts.keyPath,
              indexes: new Map<string, string>(),
              records: new Map<string, unknown>(),
            };
            storeMeta.set(storeName, created);
            return {
              createIndex(idxName: string, field: string) {
                created.indexes.set(idxName, field);
              },
            };
          },
          transaction(_stores: string | string[]) {
            let pendingOps = 0;
            let completed = false;
            const tx: Record<string, any> = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore(storeName: string) {
                const target = storeMeta.get(storeName)!;
                const schedule = <T,>(compute: () => T) => {
                  pendingOps += 1;
                  const r: Record<string, any> = { result: undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.result = compute();
                    r.onsuccess?.();
                    pendingOps -= 1;
                    if (pendingOps === 0 && !completed) {
                      completed = true;
                      queueMicrotask(() => tx.oncomplete?.());
                    }
                  });
                  return r;
                };
                return {
                  get: (key: string) => schedule(() => structuredClone(target.records.get(key))),
                  put: (val: Record<string, any>) =>
                    schedule(() => {
                      const key = String(val[target.keyPath]);
                      target.records.set(key, structuredClone(val));
                      return key;
                    }),
                  delete: (key: string) =>
                    schedule(() => {
                      target.records.delete(key);
                    }),
                  index: (idxName: string) => {
                    const field = target.indexes.get(idxName)!;
                    return {
                      getAll: (matchVal: string) =>
                        schedule(() =>
                          Array.from(target.records.values())
                            .filter((row: any) => row[field] === matchVal)
                            .map((row) => structuredClone(row)),
                        ),
                    };
                  },
                };
              },
            };
            queueMicrotask(() => {
              if (pendingOps === 0 && !completed) {
                completed = true;
                tx.oncomplete?.();
              }
            });
            return tx;
          },
          close() {},
        };
        req.result = db;
        if (isNew) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

describe('cloudEnvelope validation, hashing, shrinkage, and appProperties limits', () => {
  it('encodes and decodes a complete cloud envelope and detects any byte or header tampering', async () => {
    const backup = makeSampleBackup();
    const settings = makeSampleSettings();

    const encoded = await encodeCloudBackupEnvelope({
      snapshotId: 'snap-001',
      operationId: 'op-001',
      parentSnapshotId: null,
      deviceId: 'dev-001',
      hostOrigin: 'https://chatgpt.com',
      accountFingerprint: ACCOUNT_A,
      drivePermissionId: 'drive-perm-1',
      backup,
      settings,
      exportedAt: '2026-12-01T10:00:00.000Z',
    });

    expect(encoded.envelope.format).toBe(CLOUD_BACKUP_FORMAT);
    const decoded = await decodeAndValidateCloudBackupBytes(encoded.bytes, {
      expectedFileSha256: encoded.fileSha256,
    });
    expect(decoded.envelope.snapshotId).toBe('snap-001');
    expect(decoded.envelope.backup.sections.prompts).toHaveLength(1);
    expect(decoded.envelope.settings.entries.language).toBe('zh');

    // Wrong server SHA-256 must fail closed
    await expect(
      decodeAndValidateCloudBackupBytes(encoded.bytes, { expectedFileSha256: '0'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'checksum-mismatch' });

    // Tampered prompt text without updating contentSha256 must fail closed
    const tamperedJson = JSON.parse(new TextDecoder().decode(encoded.bytes));
    tamperedJson.backup.sections.prompts[0].text = 'Tampered!';
    await expect(
      decodeAndValidateCloudBackupBytes(new TextEncoder().encode(JSON.stringify(tamperedJson))),
    ).rejects.toMatchObject({ code: 'checksum-mismatch' });

    // Unsupported future schemaVersion
    const futureJson = { ...tamperedJson, schemaVersion: 2 };
    await expect(
      decodeAndValidateCloudBackupBytes(new TextEncoder().encode(JSON.stringify(futureJson))),
    ).rejects.toMatchObject({ code: 'unsupported-version' });

    // Header vs inner backup fingerprint mismatch
    const mismatchedFp = JSON.parse(new TextDecoder().decode(encoded.bytes));
    mismatchedFp.backup.accountFingerprint = ACCOUNT_B;
    await expect(
      decodeAndValidateCloudBackupBytes(new TextEncoder().encode(JSON.stringify(mismatchedFp))),
    ).rejects.toMatchObject({ code: 'fingerprint-mismatch' });
  });

  it('rejects incomplete sections, duplicate IDs, and oversized payloads', async () => {
    const partialBackup: LocalBackup = {
      format: LOCAL_BACKUP_FORMAT,
      exportedAt: '2026-12-01T10:00:00.000Z',
      accountFingerprint: ACCOUNT_A,
      sections: { prompts: [] },
    };
    await expect(
      encodeCloudBackupEnvelope({
        snapshotId: 'snap-1',
        operationId: 'op-1',
        parentSnapshotId: null,
        deviceId: 'dev-1',
        hostOrigin: 'https://chatgpt.com',
        accountFingerprint: ACCOUNT_A,
        drivePermissionId: 'perm-1',
        backup: partialBackup,
        settings: makeSampleSettings(),
      }),
    ).rejects.toMatchObject({ code: 'incomplete-sections' });

    const dupPromptsBackup = makeSampleBackup();
    dupPromptsBackup.sections.prompts = [
      { id: 'dup', text: 'A', tags: [], createdAt: 1 },
      { id: 'dup', text: 'B', tags: [], createdAt: 2 },
    ];
    await expect(
      encodeCloudBackupEnvelope({
        snapshotId: 'snap-2',
        operationId: 'op-2',
        parentSnapshotId: null,
        deviceId: 'dev-1',
        hostOrigin: 'https://chatgpt.com',
        accountFingerprint: ACCOUNT_A,
        drivePermissionId: 'perm-1',
        backup: dupPromptsBackup,
        settings: makeSampleSettings(),
      }),
    ).rejects.toMatchObject({ code: 'duplicate-id' });

    await expect(
      decodeAndValidateCloudBackupBytes(new Uint8Array(MAX_CLOUD_BACKUP_BYTES + 1)),
    ).rejects.toMatchObject({ code: 'oversized' } satisfies Partial<CloudEnvelopeError>);
  });

  it('detects empty snapshots, wiped sections, and cleared notes/instructions, and keeps appProperties <= 124 bytes', () => {
    const full = summarizeBackupSections(
      makeSampleBackup().sections as Required<LocalBackup['sections']>,
      makeSampleSettings(),
    );
    const noteClearedClone = makeSampleBackup();
    noteClearedClone.sections.highlights!['conv-1'][0].note = '';
    const afterNoteCleared = summarizeBackupSections(
      noteClearedClone.sections as Required<LocalBackup['sections']>,
      makeSampleSettings(),
    );

    const shrinkage = detectSummaryShrinkage(full, afterNoteCleared);
    expect(shrinkage.hasWarning).toBe(true);
    expect(shrinkage.notesReduced).toBe(true);

    const props = assertValidAppProperties({
      gvBackup: '1',
      gvVer: '1',
      gvSnap: '123e4567-e89b-12d3-a456-426614174000',
      gvParent: '123e4567-e89b-12d3-a456-426614174001',
      gvOp: '123e4567-e89b-12d3-a456-426614174002',
      gvAcct: ACCOUNT_A,
      gvHost: 'https://chat.openai.com',
      gvAt: '2026-12-01T10:00:00.000Z',
      gvCounts: formatCompactAppPropertyCounts(full),
    });
    expect(props.gvAcct).toHaveLength(64);
    // key "k" (1 byte) plus 41 three-byte characters = exactly 124 UTF-8 bytes.
    expect(assertValidAppProperties({ k: '汉'.repeat(41) }).k).toHaveLength(41);
    expect(() => assertValidAppProperties({ kk: '汉'.repeat(41) })).toThrow(CloudDriveError);

    expect(() => assertValidAppProperties({ gvOversized: 'x'.repeat(120) })).toThrow(
      CloudDriveError,
    );
  });
});

describe('CloudDriveSession safety gates, pagination, upload reconciliation, and auth controls', () => {
  let manifestClientId = PRODUCTION_GOOGLE_OAUTH_CLIENT_ID;
  let runtimeId = OFFICIAL_CWS_EXTENSION_ID;
  let inIncognito = false;
  let hasPerms = true;
  let currentToken: string | null = 'tok-valid';
  const removedTokens: string[] = [];

  beforeEach(() => {
    manifestClientId = PRODUCTION_GOOGLE_OAUTH_CLIENT_ID;
    runtimeId = OFFICIAL_CWS_EXTENSION_ID;
    inIncognito = false;
    hasPerms = true;
    currentToken = 'tok-valid';
    removedTokens.length = 0;
    const held = new Set<string>();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      async request(name: string, _options: unknown, run: (lock: unknown) => Promise<unknown>) {
        if (held.has(name)) return run(null);
        held.add(name);
        try { return await run({ name }); } finally { held.delete(name); }
      },
    } });

    Object.assign(chrome, {
      extension: {
        get inIncognitoContext() {
          return inIncognito;
        },
      },
      permissions: {
        request: vi.fn(async () => hasPerms),
        contains: vi.fn(async () => hasPerms),
        remove: vi.fn(async () => {
          hasPerms = false;
          return true;
        }),
      },
      identity: {
        getAuthToken: vi.fn((_details: unknown, cb: (token?: string) => void) => {
          cb(currentToken ?? undefined);
        }),
        removeCachedAuthToken: vi.fn(({ token }: { token: string }, cb: () => void) => {
          removedTokens.push(token);
          cb();
        }),
      },
    });
    Object.assign(chrome.runtime, {
      id: runtimeId,
      lastError: undefined,
      getManifest: () => ({
        manifest_version: 3,
        name: 'GPT-Voyager',
        version: '1.9.7',
        oauth2: {
          client_id: manifestClientId,
          scopes: ['https://www.googleapis.com/auth/drive.file'],
        },
      }),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('blocks incognito and placeholder OAuth client_id before permissions or network calls, and flags unpacked ID mismatch', async () => {
    const fetchMock = vi.fn();
    const session = new CloudDriveSession({ fetch: fetchMock as unknown as typeof fetch });

    inIncognito = true;
    await expect(session.connectInteractive()).rejects.toMatchObject({ code: 'incognito-blocked' });
    expect(chrome.permissions.request).not.toHaveBeenCalled();

    inIncognito = false;
    manifestClientId = PLACEHOLDER_GOOGLE_OAUTH_CLIENT_ID;
    await expect(session.connectInteractive()).rejects.toMatchObject({
      code: 'oauth-unconfigured',
    });
    expect(chrome.permissions.request).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    manifestClientId = PRODUCTION_GOOGLE_OAUTH_CLIENT_ID;
    Object.assign(chrome.runtime, { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    expect(getManifestOAuthStatus().unpackedIdMismatchWithProdClient).toBe(true);
  });

  it('allows connect when optional chrome.identity is undefined before permission grant and injects after grant', async () => {
    // Simulate real Chrome before `optional_permissions: ["identity"]` is granted:
    // `chrome.identity` is completely undefined until `chrome.permissions.request` resolves `true`!
    (chrome as unknown as { identity?: unknown }).identity = undefined;
    expect(getManifestOAuthStatus().supportedBrowser).toBe(true);

    vi.mocked(chrome.permissions.request).mockImplementationOnce(async () => {
      Object.assign(chrome, {
        identity: {
          getAuthToken: vi.fn((_details: unknown, cb: (token?: string) => void) => cb('tok-after-grant')),
          removeCachedAuthToken: vi.fn((_d: unknown, cb: () => void) => cb()),
        },
      });
      return true;
    });

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          user: { permissionId: 'perm-lazy', emailAddress: 'owner@example.com', displayName: 'Owner' },
        }),
        { status: 200 },
      ),
    );
    const session = new CloudDriveSession({ fetch: fetchMock as unknown as typeof fetch });
    await session.requestDrivePermissions();
    expect(chrome.identity.getAuthToken).not.toHaveBeenCalled();
    const connection = session.connectInteractive();
    expect(chrome.identity.getAuthToken).toHaveBeenCalledOnce();
    const account = await connection;
    expect(chrome.permissions.request).toHaveBeenCalledWith({
      permissions: ['identity'],
      origins: ['https://www.googleapis.com/*'],
    });
    expect(account.permissionId).toBe('perm-lazy');

    // Missing identity after grant has its own diagnostic, distinct from unsupported UA.
    const uaSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0',
    );
    expect(getManifestOAuthStatus().supportedBrowser).toBe(false);
    uaSpy.mockRestore();

    (chrome as unknown as { identity?: unknown }).identity = undefined;
    vi.mocked(chrome.permissions.request).mockResolvedValueOnce(true);
    const unsupportedSession = new CloudDriveSession({ fetch: fetchMock as unknown as typeof fetch });
    await expect(unsupportedSession.connectInteractive()).rejects.toMatchObject({
      code: 'auth-failed', diagnostic: 'IDENTITY_UNAVAILABLE',
    });
  });

  it('gives a stable diagnostic without retaining arbitrary Chrome error text', async () => {
    Object.assign(chrome.runtime, { lastError: { message: 'Unexpected failure (owner@example.test)' } });
    const session = new CloudDriveSession({ fetch: vi.fn() });
    await expect(session.connectInteractive()).rejects.toMatchObject({
      code: 'auth-failed', diagnostic: 'IDENTITY_OTHER', message: 'auth-failed',
    });
    expect(session.isEnabled()).toBe(false);
  });

  it('evicts the rejected initial token and verifies Drive identity with a single retry', async () => {
    currentToken = 'expired';
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (new Headers(init?.headers).get('Authorization') === 'Bearer expired') {
        currentToken = 'new-token';
        return new Response(null, { status: 401 });
      }
      return Response.json({ user: { permissionId: 'perm-1' } });
    });
    const session = new CloudDriveSession({ fetch: fetchMock });
    await expect(session.connectInteractive()).resolves.toMatchObject({ permissionId: 'perm-1' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(removedTokens).toEqual(['expired']);
  });

  it('never reports a remote revoke when no session token exists or Google returns HTTP 400', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/about?')
        ? Response.json({ user: { permissionId: 'perm-1' } })
        : Response.json({ error: 'invalid_request' }, { status: 400 }));
    const session = new CloudDriveSession({ fetch: fetchMock });
    await expect(session.revokeGoogleGrant()).rejects.toMatchObject({ code: 'revoke-unconfirmed' });
    expect(fetchMock).not.toHaveBeenCalled();
    await session.connectInteractive();
    await expect(session.revokeGoogleGrant()).rejects.toMatchObject({ code: 'revoke-unconfirmed' });
    expect(chrome.permissions.request).toHaveBeenCalledWith({ origins: ['https://oauth2.googleapis.com/*'] });
    expect(session.isEnabled()).toBe(false);
  });

  it('does not report optional permission removal when Chrome returns false', async () => {
    vi.mocked(chrome.permissions.remove).mockResolvedValueOnce(false);
    const session = new CloudDriveSession();
    await expect(session.removeOptionalPermissions()).rejects.toMatchObject({ code: 'removal-unconfirmed' });
  });

  it('cancels a download over the limit when Content-Length is absent', async () => {
    let count = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const cancel = vi.fn();
    const session = new CloudDriveSession({ fetch: async (url) =>
      String(url).includes('/about?')
        ? Response.json({ user: { permissionId: 'perm-1' } })
        : new Response(new ReadableStream({
            pull(controller) {
              controller.enqueue(chunk);
              if (++count === 40) controller.close();
            },
            cancel,
          })) });
    await session.connectInteractive();
    await expect(session.downloadValidatedSnapshot('large')).rejects.toMatchObject({ code: 'download-failed' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(count).toBeLessThan(40);
  });

  it('aborts listing on incompleteSearch/HTTP errors and detects concurrent multi-device branch heads', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/about?')) {
        return new Response(
          JSON.stringify({
            user: { permissionId: 'perm-1', emailAddress: 'u@example.com', displayName: 'User' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('pageToken=page2')) {
        return new Response(
          JSON.stringify({
            incompleteSearch: false,
            files: [
              {
                id: 'file-root',
                name: 'root.json',
                size: '1024',
                createdTime: '2026-12-01T08:00:00.000Z',
                appProperties: {
                  gvBackup: '1',
                  gvSnap: 'snap-root',
                  gvParent: '',
                  gvAcct: ACCOUNT_A,
                  gvHost: 'https://chatgpt.com',
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          incompleteSearch: false,
          nextPageToken: 'page2',
          files: [
            {
              id: 'file-branch-a',
              name: 'a.json',
              size: '1024',
              createdTime: '2026-12-01T10:00:00.000Z',
              appProperties: {
                gvBackup: '1',
                gvSnap: 'snap-branch-a',
                gvParent: 'snap-root',
                gvAcct: ACCOUNT_A,
                gvHost: 'https://chatgpt.com',
              },
            },
            {
              id: 'file-branch-b',
              name: 'b.json',
              size: '1024',
              createdTime: '2026-12-01T09:30:00.000Z',
              appProperties: {
                gvBackup: '1',
                gvSnap: 'snap-branch-b',
                gvParent: 'snap-root',
                gvAcct: ACCOUNT_A,
                gvHost: 'https://chatgpt.com',
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const session = new CloudDriveSession({ fetch: fetchMock as unknown as typeof fetch });
    await session.connectInteractive();

    const listed = await session.listSnapshots({
      chatgptFingerprint: ACCOUNT_A,
      hostOrigin: 'https://chatgpt.com',
    });
    expect(listed.items).toHaveLength(3);
    expect(listed.hasMultipleBranches).toBe(true);
    expect(listed.branchHeads.map((h) => h.snapshotId)).toEqual(['snap-branch-a', 'snap-branch-b']);

    // Now simulate incompleteSearch: true -> must abort with list-incomplete!
    fetchMock.mockImplementationOnce(async () =>
      new Response(JSON.stringify({ incompleteSearch: true, files: [] }), { status: 200 }),
    );
    await expect(session.listSnapshots()).rejects.toMatchObject({ code: 'list-incomplete' });
  });

  it.each(['visible', 'stale', 'stale-then-rate-limit'] as const)(
    'reconciles an interrupted upload with metadata/retry case %s', async (scenario) => {
    const staleMetadata = scenario !== 'visible';
    const idb = createMemoryIdbFactory();
    const cloudScopeKey = buildCloudSyncScopeKey('perm-1', ACCOUNT_A, 'https://chatgpt.com');
    await saveCloudSyncScopeState({
      cloudScopeKey, drivePermissionId: 'perm-1', chatgptFingerprint: ACCOUNT_A,
      hostOrigin: 'https://chatgpt.com', confirmedAt: new Date().toISOString(),
      lastSyncedSnapshotId: null, lastSectionSummary: null, lastBackupAt: null, lastRestoreAt: null,
    }, { idb });
    let uploadedBytes: Uint8Array | null = null;
    let uploadPostCount = 0;
    const uploadRequests: Array<{ method: string | undefined; path: string; id: string; parents: string[] }> = [];
    const appendRequest = { method: 'POST', path: '/upload/drive/v3/files', id: 'pregen-drive-id-1', parents: ['folder-1'] };
    let simulateTimeoutOnFirstPost = true;
    let firstBody: Uint8Array | undefined;
    let staleLookups = staleMetadata ? 1 : 0;
    const postStarted = Promise.withResolvers<void>();
    const postAllowed = Promise.withResolvers<void>();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/about?')) {
        return new Response(JSON.stringify({ user: { permissionId: 'perm-1' } }), { status: 200 });
      }
      if (url.includes('/files/generateIds')) {
        return new Response(JSON.stringify({ ids: ['pregen-drive-id-1'] }), { status: 200 });
      }
      if (url.includes('/files?') && (!init?.method || init.method === 'GET')) {
        // Folder query returns existing folder
        return new Response(
          JSON.stringify({
            incompleteSearch: false,
            files: [{ id: 'folder-1', createdTime: '2026-12-01T00:00:00.000Z' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/upload/drive/v3/files')) {
        uploadPostCount += 1;
        const rawMultipart = new Uint8Array(init?.body as ArrayBuffer);
        const text = new TextDecoder().decode(rawMultipart);
        const parts = text.split('\r\n\r\n');
        const metadata = JSON.parse(parts[1].split('\r\n--')[0]);
        uploadRequests.push({ method: init?.method, path: new URL(url).pathname, id: metadata.id, parents: metadata.parents });
        const jsonPart = parts[2].replace(/\r\n--gptvoyager_[a-f0-9]+--$/, '');
        uploadedBytes = new TextEncoder().encode(jsonPart);

        if (simulateTimeoutOnFirstPost) {
          simulateTimeoutOnFirstPost = false;
          firstBody = rawMultipart;
          postStarted.resolve();
          await postAllowed.promise;
          throw new Error('Simulated network timeout after server received upload');
        }
        expect(rawMultipart).toEqual(firstBody);
        if (scenario === 'stale-then-rate-limit' && uploadPostCount === 2) {
          return Response.json({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, { status: 403 });
        }
        return new Response(null, { status: 409 });
      }
      if (url.includes('/files/pregen-drive-id-1?fields=')) {
        if (staleLookups > 0) {
          staleLookups--;
          return new Response(null, { status: 404 });
        }
        return new Response(
          JSON.stringify({
            id: 'pregen-drive-id-1',
            size: String(uploadedBytes!.byteLength),
            trashed: false,
            // Omit sha256Checksum to force downloadRawBytes + sha256Hex verification!
          }),
          { status: 200 },
        );
      }
      if (url.includes('/files/pregen-drive-id-1?alt=media')) {
        return new Response(uploadedBytes! as unknown as BodyInit, { status: 200 });
      }
      if (url.includes('oauth2.googleapis.com/revoke')) {
        return new Response('', { status: 200 });
      }
      throw new Error(`Unhandled URL: ${url}`);
    });

    const session = new CloudDriveSession({ fetch: fetchMock as unknown as typeof fetch });
    await session.connectInteractive();

    // First attempt: network throws after server receives bytes; pending_uploads remains in IDB!
    const params = {
      cloudScopeKey, parentSnapshotId: null, deviceId: 'dev-1',
      hostOrigin: 'https://chatgpt.com' as const, accountFingerprint: ACCOUNT_A,
      drivePermissionId: 'perm-1', backup: makeSampleBackup(), settings: makeSampleSettings(),
    };
    const firstUpload = session.uploadSnapshotAppendOnly(params, { idb });
    await Promise.race([postStarted.promise, firstUpload]);
    const other = new CloudDriveSession({ fetch: fetchMock as unknown as typeof fetch });
    await other.connectInteractive();
    await expect(other.uploadSnapshotAppendOnly(params, { idb })).rejects.toMatchObject({ code: 'upload-busy' });
    postAllowed.resolve();
    await expect(firstUpload).rejects.toThrow('Simulated network timeout');
    expect(uploadPostCount).toBe(1);
    expect(uploadRequests).toEqual([appendRequest]);
    expect(await getPendingDriveUpload(cloudScopeKey, { idb })).not.toBeNull();

    // A transient 404 replays the same bytes and pre-generated ID; 409 still requires SHA-256.
    if (scenario === 'stale-then-rate-limit') {
      const firstPending = await getPendingDriveUpload(cloudScopeKey, { idb });
      await expect(session.uploadSnapshotAppendOnly(params, { idb })).rejects.toMatchObject({ code: 'upload-failed' });
      const retained = await getPendingDriveUpload(cloudScopeKey, { idb });
      expect(retained?.operationId).toBe(firstPending!.operationId);
      expect(retained?.driveFileId).toBe(firstPending!.driveFileId);
    }
    const recovered = await session.uploadSnapshotAppendOnly(
      {
        cloudScopeKey,
        parentSnapshotId: null,
        deviceId: 'dev-1',
        hostOrigin: 'https://chatgpt.com',
        accountFingerprint: ACCOUNT_A,
        drivePermissionId: 'perm-1',
        backup: makeSampleBackup(),
        settings: makeSampleSettings(),
      },
      { idb },
    );
    expect(uploadPostCount).toBe(staleMetadata ? 2 : 1);
    expect(uploadRequests).toEqual(Array.from({ length: uploadPostCount }, () => appendRequest));
    expect(recovered.driveFileId).toBe('pregen-drive-id-1');
    expect(recovered.reconciledPrevious).toBeDefined();
    expect(await getCloudSyncScopeState(cloudScopeKey, { idb })).toMatchObject({
      lastSyncedSnapshotId: recovered.snapshotId, lastBackupAt: recovered.reconciledPrevious!.createdAt,
    });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/files/generateIds'))).toHaveLength(1);
    expect(recovered.fileSha256).toBe(await sha256Hex(uploadedBytes!));
    expect(await getPendingDriveUpload(cloudScopeKey, { idb })).toBeNull();

    // Exercise 4 distinct session/token/grant/permission actions
    await session.revokeGoogleGrant();
    expect(session.isEnabled()).toBe(false);
    expect(removedTokens).toContain('tok-valid');
    await expect(session.removeOptionalPermissions()).resolves.toBe(true);
    expect(chrome.permissions.remove).toHaveBeenCalledOnce();
  });
});

describe('cloudRecoveryStore multi-version ring and interrupted-apply pinning', () => {
  it('retains 5 clean entries per scope, isolates accounts, and never evicts needsVerification entries', async () => {
    const idb = createMemoryIdbFactory();
    const scopeA = buildLocalRecoveryScopeKey(ACCOUNT_A, 'https://chatgpt.com');
    const scopeB = buildLocalRecoveryScopeKey(ACCOUNT_B, 'https://chatgpt.com');

    // Save an entry that simulates a crashed tab (never finalized -> stays 'in-progress')
    const crashed = await saveCloudRecoverySnapshot(
      {
        localScopeKey: scopeA,
        cloudScopeKey: `perm|${scopeA}`,
        mode: 'replace',
        sourceSnapshotId: 'snap-crash',
        selectedSections: ['folders', 'highlights'],
        backup: makeSampleBackup(ACCOUNT_A),
      },
      { idb },
    );

    // Save another account's entry to verify isolation
    const entryB = await saveCloudRecoverySnapshot(
      {
        localScopeKey: scopeB,
        cloudScopeKey: `perm|${scopeB}`,
        mode: 'merge',
        sourceSnapshotId: 'snap-b',
        selectedSections: ['prompts'],
        backup: makeSampleBackup(ACCOUNT_B),
      },
      { idb },
    );
    await finalizeCloudRecoverySnapshot(entryB.id, { ok: true }, { idb });

    // Now perform 6 clean completed restores in scopeA
    for (let i = 1; i <= 6; i += 1) {
      const clean = await saveCloudRecoverySnapshot(
        {
          localScopeKey: scopeA,
          cloudScopeKey: `perm|${scopeA}`,
          mode: 'merge',
          sourceSnapshotId: `snap-${i}`,
          selectedSections: ['prompts'],
          backup: makeSampleBackup(ACCOUNT_A),
        },
        { idb },
      );
      await finalizeCloudRecoverySnapshot(clean.id, { ok: true }, { idb });
    }

    const listA = await listCloudRecoverySnapshots(scopeA, { idb });
    // 5 clean entries + 1 pinned crashed entry = 6 entries total!
    expect(listA).toHaveLength(6);
    const pinned = listA.find((item) => item.id === crashed.id)!;
    expect(pinned).toBeDefined();
    expect(pinned.status).toBe('failed');
    expect(pinned.needsVerification).toBe(true);
    expect(pinned.failureCode).toBe('interrupted');

    // Acknowledge verification clears the warning flag
    await acknowledgeCloudRecoveryVerification(crashed.id, { idb });
    const afterAck = await listCloudRecoverySnapshots(scopeA, { idb });
    expect(afterAck).toHaveLength(5);
    expect(afterAck.every((item) => !item.needsVerification)).toBe(true);

    // Account B remains completely isolated
    const listB = await listCloudRecoverySnapshots(scopeB, { idb });
    expect(listB).toHaveLength(1);
    expect(listB[0].sourceSnapshotId).toBe('snap-b');
  });
  it('counts safe failures towards the recovery limit while preserving unverified copies', async () => {
    const idb = createMemoryIdbFactory();
    const options = { idb, maxCleanEntries: 3 };
    const scope = buildLocalRecoveryScopeKey(ACCOUNT_A, 'https://chatgpt.com');
    const save = (sourceSnapshotId: string) => saveCloudRecoverySnapshot({
      localScopeKey: scope,
      cloudScopeKey: `perm|${scope}`,
      mode: 'merge',
      sourceSnapshotId,
      selectedSections: ['prompts'],
      backup: makeSampleBackup(),
    }, options);

    const uncertain = await save('uncertain');
    await finalizeCloudRecoverySnapshot(uncertain.id, {
      ok: false,
      failureCode: 'connection',
      needsVerification: true,
    }, options);
    for (let index = 0; index < 6; index++) {
      const current = await save(`edit-${index}`);
      await finalizeCloudRecoverySnapshot(current.id, {
        ok: false,
        failureCode: 'changed',
        needsVerification: false,
      }, options);
    }
    const beforeAck = await listCloudRecoverySnapshots(scope, options);
    expect(beforeAck.filter((entry) => !entry.needsVerification)).toHaveLength(3);
    expect(beforeAck.filter((entry) => entry.needsVerification).map((entry) => entry.id))
      .toEqual([uncertain.id]);
    await acknowledgeCloudRecoveryVerification(uncertain.id, options);
    const afterAck = await listCloudRecoverySnapshots(scope, options);
    expect(afterAck).toHaveLength(3);
    expect(afterAck.every((entry) => !entry.needsVerification)).toBe(true);
  });

});

it('preserves a newer upload head when recording a partial restore from an earlier scope view', async () => {
  const idb = createMemoryIdbFactory();
  const original = {
    cloudScopeKey: buildCloudSyncScopeKey('drive', ACCOUNT_A, 'https://chatgpt.com'),
    drivePermissionId: 'drive', chatgptFingerprint: ACCOUNT_A, hostOrigin: 'https://chatgpt.com' as const,
    confirmedAt: '2026-01-01', lastSyncedSnapshotId: null,
    lastSectionSummary: null, lastBackupAt: null, lastRestoreAt: null,
  };
  await saveCloudSyncScopeState({
    ...original, lastSyncedSnapshotId: 'newer-head', lastBackupAt: '2026-02-01',
  }, { idb });
  await updateCloudSyncScopeState(original, { lastRestoreAt: '2026-03-01' }, { idb });
  expect(await getCloudSyncScopeState(original.cloudScopeKey, { idb })).toMatchObject({
    lastSyncedSnapshotId: 'newer-head', lastBackupAt: '2026-02-01', lastRestoreAt: '2026-03-01',
  });
});

it('deduplicates dual-stored shared + legacy favorites by (conversationId, turnId) while staying backward-compatible with pre-fix v1 snapshots', async () => {
  const dualStored = makeSampleBackup();
  dualStored.sections.favorites = {
    shared: {
      messages: {
        'gpt:conv:conv-1': [
          {
            turnId: 'turn-1',
            conversationId: 'gpt:conv:conv-1',
            conversationUrl: 'https://chatgpt.com/c/conv-1',
            content: 'Starred reply',
            starredAt: 10,
          },
        ],
        'gpt:legacy-openai-bucket': [
          {
            turnId: 'turn-1',
            conversationId: 'gpt:legacy-openai-bucket',
            conversationUrl: 'https://chat.openai.com/c/conv-1',
            content: 'Starred reply',
            starredAt: 5,
          },
          {
            turnId: 'turn-2',
            conversationId: 'gpt:legacy-openai-bucket',
            conversationUrl: 'https://chat.openai.com/c/conv-1',
            content: 'Second shared-only star',
            starredAt: 6,
          },
        ],
      },
    },
    legacy: {
      'gpt:conv:conv-1': ['turn-1', 'turn-3'],
      'gpt:unlinked-host-hash': ['turn-9'],
    },
  };

  const summary = summarizeBackupSections(
    dualStored.sections as Required<LocalBackup['sections']>,
    makeSampleSettings(),
  );
  // Raw bucket counts stay intact, while uniqueMessages deduplicates turn-1 across shared + legacy + dual official origins:
  // unique stars = (conv-1, turn-1), (conv-1, turn-2), (conv-1, turn-3), (unlinked-host-hash, turn-9) => 4
  expect(summary.favorites.sharedMessages).toBe(3);
  expect(summary.favorites.legacyIds).toBe(3);
  expect(summary.favorites.uniqueMessages).toBe(4);
  expect(countSummaryFavorites(summary.favorites)).toBe(4);
  expect(parseCompactAppPropertyCounts(formatCompactAppPropertyCounts(summary))?.favorites).toBe(4);

  // Single starred message written to both shared and legacy reports s=1, not s=2
  const singleStar = makeSampleBackup();
  singleStar.sections.favorites = {
    shared: {
      messages: {
        'gpt:conv:conv-1': [
          {
            turnId: 'turn-1',
            conversationId: 'gpt:conv:conv-1',
            conversationUrl: 'https://chatgpt.com/c/conv-1',
            content: 'Only one star',
            starredAt: 1,
          },
        ],
      },
    },
    legacy: { 'gpt:conv:conv-1': ['turn-1'] },
  };
  const encoded = await encodeCloudBackupEnvelope({
    snapshotId: 'snap-single',
    operationId: 'op-single',
    parentSnapshotId: null,
    deviceId: 'dev-1',
    hostOrigin: 'https://chatgpt.com',
    accountFingerprint: ACCOUNT_A,
    drivePermissionId: 'perm-1',
    backup: singleStar,
    settings: makeSampleSettings(),
  });
  expect(encoded.envelope.sectionSummary.favorites.uniqueMessages).toBe(1);
  expect(formatCompactAppPropertyCounts(encoded.envelope.sectionSummary)).toContain('s=1,');

  // Pre-fix v1 cloud snapshot (without uniqueMessages in sectionSummary.favorites) still decodes cleanly
  const preFixEnvelope = structuredClone(encoded.envelope);
  delete preFixEnvelope.sectionSummary.favorites.uniqueMessages;
  const preFixBytes = new TextEncoder().encode(JSON.stringify(preFixEnvelope));
  const decodedLegacy = await decodeAndValidateCloudBackupBytes(preFixBytes);
  expect(decodedLegacy.envelope.sectionSummary.favorites.uniqueMessages).toBe(1);

  // Pre-fix lastSectionSummary in IDB does not trigger a false shrinkage warning when the 1 star is unchanged
  const shrinkageVsPreFix = detectSummaryShrinkage(
    preFixEnvelope.sectionSummary,
    encoded.envelope.sectionSummary,
  );
  expect(shrinkageVsPreFix.hasWarning).toBe(false);
  expect(shrinkageVsPreFix.droppedItems).toBe(0);
  // Existing Drive appProperties with s=2 continue to parse cleanly
  expect(parseCompactAppPropertyCounts('f=1/1,s=2,p=0,h=0,pr=0,st=2')?.favorites).toBe(2);
});
