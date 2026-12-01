import {
  type CloudBackupEnvelope,
  type CloudBackupSectionSummary,
  MAX_CLOUD_BACKUP_BYTES,
  type SupportedChatHostOrigin,
  decodeAndValidateCloudBackupBytes,
  encodeCloudBackupEnvelope,
  formatCompactAppPropertyCounts,
  parseCompactAppPropertyCounts,
  sha256Hex,
} from './cloudEnvelope';
import {
  type PendingDriveUploadRecord,
  clearPendingDriveUpload,
  completePendingDriveUpload,
  getPendingDriveUpload,
  savePendingDriveUpload,
} from './cloudRecoveryStore';

export const PLACEHOLDER_GOOGLE_OAUTH_CLIENT_ID =
  '000000000000-replace-with-google-oauth-client-id.apps.googleusercontent.com';
export const OFFICIAL_CWS_EXTENSION_ID = 'ofhnmgjaffpdldimjdenjoneocicolfi';
export const PRODUCTION_GOOGLE_OAUTH_CLIENT_ID =
  '873243951092-hsmbsin9ia8t69o3osmuchqvdf824gda.apps.googleusercontent.com';
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_API_ORIGIN_PATTERN = 'https://www.googleapis.com/*';
export const DRIVE_BACKUP_FOLDER_NAME = 'GPT-Voyager Backups';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const REVOKE_ORIGIN_PATTERN = 'https://oauth2.googleapis.com/*';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_LIST_PAGES = 50;
const DRIVE_APP_PROP_MAX_BYTES = 124;

export const DRIVE_FOLDER_MARKER = { key: 'gvFolder', value: '1' } as const;
export const DRIVE_FILE_MARKER = { key: 'gvBackup', value: '1' } as const;

export type CloudDriveErrorCode =
  | 'incognito-blocked'
  | 'browser-unsupported'
  | 'oauth-unconfigured'
  | 'permission-denied'
  | 'auth-failed'
  | 'cache-unconfirmed'
  | 'revoke-unconfirmed'
  | 'revoked-cache-unconfirmed'
  | 'removal-unconfirmed'
  | 'session-disabled'
  | 'drive-identity-failed'
  | 'list-incomplete'
  | 'upload-failed'
  | 'upload-busy'
  | 'upload-verify-failed'
  | 'download-failed'
  | 'app-property-too-long';

type OAuthDiagnostic =
  | 'IDENTITY_UNAVAILABLE'
  | 'INTERACTION_REQUIRED'
  | 'CONSENT_DECLINED'
  | 'BROWSER_SIGNIN'
  | 'OAUTH_CLIENT'
  | 'IDENTITY_OTHER'
  | 'EMPTY_TOKEN'
  | 'REAUTH_REQUIRED'
  | 'HTTP_401';

function classifyIdentityError(raw: string): OAuthDiagnostic {
  if (/interaction|user gesture/i.test(raw)) return 'INTERACTION_REQUIRED';
  if (/did not approve|denied access|access_denied/i.test(raw)) return 'CONSENT_DECLINED';
  if (/not signed in|browser signin/i.test(raw)) return 'BROWSER_SIGNIN';
  if (/invalid.{0,12}client/i.test(raw)) return 'OAUTH_CLIENT';
  return 'IDENTITY_OTHER';
}

export class CloudDriveError extends Error {
  constructor(
    readonly code: CloudDriveErrorCode,
    message?: string,
    cause?: unknown,
    readonly diagnostic?: OAuthDiagnostic,
  ) {
    super(message ?? code, { cause });
    this.name = 'CloudDriveError';
  }
}

export interface DriveUserAccount {
  permissionId: string;
  displayName: string | null;
  emailAddress: string | null;
}

export interface DriveSnapshotListItem {
  driveFileId: string;
  fileName: string;
  sizeBytes: number;
  sha256Checksum: string | null;
  createdTime: string;
  snapshotId: string;
  parentSnapshotId: string | null;
  operationId: string | null;
  accountFingerprint: string | null;
  hostOrigin: string | null;
  exportedAt: string | null;
  compactCounts: ReturnType<typeof parseCompactAppPropertyCounts>;
  isAllEmpty: boolean;
  isBranchHead: boolean;
}

export interface ManifestOAuthStatus {
  supportedBrowser: boolean;
  inIncognito: boolean;
  configured: boolean;
  clientId: string;
  extensionId: string;
  unpackedIdMismatchWithProdClient: boolean;
}

function isUnsupportedNonChromeIdentityUserAgent(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.userAgent !== 'string') {
    return false;
  }
  const ua = navigator.userAgent;
  if (/\b(?:Firefox|FxiOS|Edg|EdgA|EdgiOS)\//i.test(ua)) return true;
  if (/\bSafari\//i.test(ua) && !/\b(?:Chrome|Chromium|CriOS)\//i.test(ua)) return true;
  return false;
}

export function getManifestOAuthStatus(): ManifestOAuthStatus {
  const inIncognito = Boolean(chrome?.extension?.inIncognitoContext);
  // Note: With `optional_permissions: ["identity"]`, Chrome keeps `chrome.identity` undefined
  // until `chrome.permissions.request({ permissions: ['identity'] })` is granted.
  // Precheck must therefore inspect static capabilities/UA rather than `chrome.identity`.
  const supportedBrowser =
    typeof chrome !== 'undefined' &&
    typeof chrome.permissions?.request === 'function' &&
    typeof chrome.runtime?.getManifest === 'function' &&
    !isUnsupportedNonChromeIdentityUserAgent();
  let clientId = '';
  let extensionId = '';
  try {
    const manifest = chrome.runtime.getManifest() as chrome.runtime.ManifestV3 & {
      oauth2?: { client_id?: string; scopes?: string[] };
    };
    clientId = manifest.oauth2?.client_id?.trim() ?? '';
    extensionId = chrome.runtime.id ?? '';
  } catch {
    clientId = '';
  }
  const configured =
    clientId.length > 0 &&
    clientId !== PLACEHOLDER_GOOGLE_OAUTH_CLIENT_ID &&
    /^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(clientId);
  const unpackedIdMismatchWithProdClient = Boolean(
    configured &&
      clientId === PRODUCTION_GOOGLE_OAUTH_CLIENT_ID &&
      extensionId &&
      extensionId !== OFFICIAL_CWS_EXTENSION_ID,
  );

  return {
    supportedBrowser,
    inIncognito,
    configured,
    clientId,
    extensionId,
    unpackedIdMismatchWithProdClient,
  };
}

export function assertValidAppProperties(props: Record<string, string>): Record<string, string> {
  const encoder = new TextEncoder();
  const entries = Object.entries(props);
  if (entries.length > 30) {
    throw new CloudDriveError('app-property-too-long', 'Too many Drive appProperties');
  }
  for (const [key, value] of entries) {
    const totalBytes = encoder.encode(key).byteLength + encoder.encode(value).byteLength;
    if (totalBytes > DRIVE_APP_PROP_MAX_BYTES) {
      throw new CloudDriveError(
        'app-property-too-long',
        `appProperties entry "${key}" exceeds ${DRIVE_APP_PROP_MAX_BYTES} UTF-8 bytes (${totalBytes})`,
      );
    }
  }
  return props;
}

function extractTokenString(result: unknown): string | null {
  if (typeof result === 'string' && result.trim()) return result.trim();
  if (result && typeof result === 'object' && 'token' in result) {
    const token = (result as { token?: unknown }).token;
    if (typeof token === 'string' && token.trim()) return token.trim();
  }
  return null;
}

async function callIdentityGetAuthToken(interactive: boolean): Promise<string | null> {
  if (!chrome?.identity?.getAuthToken) {
    throw new CloudDriveError('auth-failed', undefined, undefined, 'IDENTITY_UNAVAILABLE');
  }
  return new Promise<string | null>((resolve, reject) => {
    chrome.identity.getAuthToken(
      { interactive, scopes: [DRIVE_FILE_SCOPE] },
      (result: unknown) => {
        if (chrome.runtime.lastError) {
          if (!interactive) {
            resolve(null);
            return;
          }
          reject(new CloudDriveError('auth-failed', undefined, undefined,
            classifyIdentityError(chrome.runtime.lastError.message ?? '')));
          return;
        }
        resolve(extractTokenString(result));
      },
    );
  });
}

async function removeSingleCachedToken(token: string): Promise<void> {
  if (!chrome?.identity?.removeCachedAuthToken) throw new CloudDriveError('cache-unconfirmed');
  await new Promise<void>((resolve, reject) => {
    chrome.identity.removeCachedAuthToken({ token }, () => {
      if (chrome.runtime.lastError) reject(new CloudDriveError('cache-unconfirmed'));
      else resolve();
    });
  });
}

interface UploadParams {
  cloudScopeKey: string;
  parentSnapshotId: string | null;
  deviceId: string;
  hostOrigin: SupportedChatHostOrigin;
  accountFingerprint: string;
  drivePermissionId: string;
  backup: CloudBackupEnvelope['backup'];
  settings: CloudBackupEnvelope['settings'];
}

interface UploadReceipt {
  driveFileId: string;
  fileName: string;
  snapshotId: string;
  operationId: string;
  fileSha256: string;
  sectionSummary: CloudBackupSectionSummary;
  reconciledPrevious?: PendingDriveUploadRecord;

}

export interface DriveHttpTransport {
  fetch: typeof fetch;
}

const defaultTransport: DriveHttpTransport = {
  fetch: (...args) => globalThis.fetch(...args),
};

/**
 * Stateful session controller scoped strictly to the `#cloud-sync` Options workbench.
 * Never persists raw access tokens to `chrome.storage.local`.
 */
export class CloudDriveSession {
  private enabled = false;
  private lastToken: string | null = null;
  private driveAccount: DriveUserAccount | null = null;

  constructor(private readonly transport: DriveHttpTransport = defaultTransport) {}

  isEnabled(): boolean {
    return this.enabled;
  }

  getDriveAccount(): DriveUserAccount | null {
    return this.driveAccount;
  }

  private assertConnectEnvironment(): void {
    const status = getManifestOAuthStatus();
    if (status.inIncognito) throw new CloudDriveError('incognito-blocked');
    if (!status.supportedBrowser) throw new CloudDriveError('browser-unsupported');
    if (!status.configured) throw new CloudDriveError('oauth-unconfigured');
  }

  private assertReadyForRequests(): void {
    this.assertConnectEnvironment();
    if (!this.enabled) throw new CloudDriveError('session-disabled');
  }

  /** First explicit click, only when optional permissions are missing. */
  async requestDrivePermissions(): Promise<void> {
    this.assertConnectEnvironment();
    const granted = await chrome.permissions.request({
      permissions: ['identity'],
      origins: [DRIVE_API_ORIGIN_PATTERN],
    });
    if (!granted) throw new CloudDriveError('permission-denied');
  }

  /** A direct click runs interactive identity immediately with a fresh gesture. */
  async connectInteractive(): Promise<DriveUserAccount> {
    this.assertConnectEnvironment();
    const token = await callIdentityGetAuthToken(true);
    if (!token) throw new CloudDriveError('auth-failed', undefined, undefined, 'EMPTY_TOKEN');
    this.lastToken = token;
    this.enabled = true;
    try {
      const account = await this.fetchDriveUserAccount(token);
      this.driveAccount = account;
      return account;
    } catch (error) {
      this.disconnectSession();
      throw error;
    }
  }

  /** 1) Immediately stop all Drive access in this workbench without revoking remote Google grant. */
  disconnectSession(): void {
    this.enabled = false;
    this.driveAccount = null;
    this.lastToken = null;
  }

  /** 2) Evict the current token without resetting the user's Chrome account preferences. */
  async clearCachedTokens(): Promise<void> {
    const token = this.lastToken ?? await callIdentityGetAuthToken(false);
    if (!token) throw new CloudDriveError('cache-unconfirmed');
    await removeSingleCachedToken(token);
    this.lastToken = null;
  }

  /** 3) Only the last token from this session identifies the account the user saw. */
  async revokeGoogleGrant(): Promise<void> {
    const token = this.lastToken;
    this.disconnectSession();
    if (!token) throw new CloudDriveError('revoke-unconfirmed');

    try {
      // The OAuth revocation endpoint does not support CORS. Request its exact origin
      // on this click, before the first await, rather than broadening the initial grant.
      const granted = await chrome.permissions.request({ origins: [REVOKE_ORIGIN_PATTERN] });
      if (!granted) throw new CloudDriveError('revoke-unconfirmed');
      const response = await this.transport.fetch(GOOGLE_REVOKE_ENDPOINT, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }),
      });
      if (!response.ok) throw new CloudDriveError('revoke-unconfirmed');
    } catch {
      throw new CloudDriveError('revoke-unconfirmed');
    }
    try {
      await removeSingleCachedToken(token);
    } catch {
      throw new CloudDriveError('revoked-cache-unconfirmed');
    }
  }

  /** 4) Remove only the optional permissions used for Drive, including remote revoke. */
  async removeOptionalPermissions(): Promise<boolean> {
    this.disconnectSession();
    const permissions: chrome.runtime.ManifestPermission[] = ['identity'];
    const origins = [DRIVE_API_ORIGIN_PATTERN, REVOKE_ORIGIN_PATTERN];
    try {
      const removed = await chrome.permissions.remove({ permissions, origins });
      const remaining = await Promise.all([
        chrome.permissions.contains({ permissions }),
        ...origins.map((origin) => chrome.permissions.contains({ origins: [origin] })),
      ]);
      if (!removed || remaining.some(Boolean)) throw new CloudDriveError('removal-unconfirmed');
      return true;
    } catch {
      throw new CloudDriveError('removal-unconfirmed');
    }
  }

  private async getActiveToken(explicitToken?: string): Promise<string> {
    this.assertReadyForRequests();
    const hasPerms = await chrome.permissions.contains({
      permissions: ['identity'],
      origins: [DRIVE_API_ORIGIN_PATTERN],
    });
    if (!hasPerms) {
      this.disconnectSession();
      throw new CloudDriveError('permission-denied');
    }
    const token = explicitToken ?? await callIdentityGetAuthToken(false);
    if (!token) {
      this.disconnectSession();
      throw new CloudDriveError('auth-failed', undefined, undefined, 'REAUTH_REQUIRED');
    }
    this.lastToken = token;
    return token;
  }

  private async authorizedFetch(
    input: string | URL,
    init: RequestInit = {},
    explicitToken?: string,
  ): Promise<Response> {
    let token = await this.getActiveToken(explicitToken);
    const makeHeaders = (bearer: string) => {
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${bearer}`);
      return headers;
    };

    let response = await this.transport.fetch(input, { ...init, headers: makeHeaders(token) });
    if (response.status === 401) {
      await removeSingleCachedToken(token);
      token = await this.getActiveToken();
      response = await this.transport.fetch(input, { ...init, headers: makeHeaders(token) });
      if (response.status === 401) {
        this.disconnectSession();
        throw new CloudDriveError('auth-failed', undefined, undefined, 'HTTP_401');
      }
    }
    return response;
  }

  private async fetchDriveUserAccount(explicitToken?: string): Promise<DriveUserAccount> {
    const url = `${DRIVE_API_BASE}/about?fields=user(permissionId,displayName,emailAddress)`;
    const response = await this.authorizedFetch(url, {}, explicitToken);
    if (!response.ok) {
      throw new CloudDriveError('drive-identity-failed', `Drive about HTTP ${response.status}`);
    }
    const data = (await response.json()) as {
      user?: { permissionId?: unknown; displayName?: unknown; emailAddress?: unknown };
    };
    const permissionId =
      typeof data?.user?.permissionId === 'string' ? data.user.permissionId.trim() : '';
    if (!permissionId) {
      throw new CloudDriveError('drive-identity-failed', 'Missing Drive permissionId');
    }
    return {
      permissionId,
      displayName: typeof data.user?.displayName === 'string' ? data.user.displayName : null,
      emailAddress: typeof data.user?.emailAddress === 'string' ? data.user.emailAddress : null,
    };
  }

  async verifyCurrentDriveAccountMatches(expectedPermissionId: string): Promise<DriveUserAccount> {
    const current = await this.fetchDriveUserAccount();
    this.driveAccount = current;
    if (current.permissionId !== expectedPermissionId) {
      throw new CloudDriveError('drive-identity-failed', 'Drive account changed');
    }
    return current;
  }

  private async listAllDriveFiles<T>(query: string, fields: string): Promise<T[]> {
    const collected: T[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const url = new URL(`${DRIVE_API_BASE}/files`);
      url.searchParams.set('spaces', 'drive');
      url.searchParams.set('q', query);
      url.searchParams.set('fields', `nextPageToken,incompleteSearch,${fields}`);
      url.searchParams.set('pageSize', '100');
      url.searchParams.set('orderBy', 'createdTime desc');
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const response = await this.authorizedFetch(url);
      if (!response.ok) {
        throw new CloudDriveError('list-incomplete', `Drive list HTTP ${response.status}`);
      }
      const body = (await response.json()) as {
        files?: unknown;
        nextPageToken?: unknown;
        incompleteSearch?: unknown;
      };
      if (!Array.isArray(body.files) || body.incompleteSearch === true) {
        throw new CloudDriveError('list-incomplete', 'Drive returned an incomplete file listing');
      }
      collected.push(...(body.files as T[]));

      if (body.nextPageToken === undefined || body.nextPageToken === null || body.nextPageToken === '') {
        return collected;
      }
      if (typeof body.nextPageToken !== 'string') {
        throw new CloudDriveError('list-incomplete', 'Invalid Drive nextPageToken');
      }
      pageToken = body.nextPageToken;
    }

    throw new CloudDriveError('list-incomplete', 'Drive backup listing exceeded safety page bound');
  }

  private async ensureBackupFolder(): Promise<string> {
    const query = `appProperties has { key='${DRIVE_FOLDER_MARKER.key}' and value='${DRIVE_FOLDER_MARKER.value}' } and mimeType='${FOLDER_MIME}' and trashed=false`;
    const folders = await this.listAllDriveFiles<{ id?: unknown; createdTime?: unknown }>(
      query,
      'files(id,createdTime)',
    );
    const validFolders = folders
      .filter((f): f is { id: string; createdTime?: string } => typeof f?.id === 'string' && !!f.id)
      .sort(
        (a, b) =>
          (Date.parse(a.createdTime ?? '') || 0) - (Date.parse(b.createdTime ?? '') || 0) ||
          a.id.localeCompare(b.id),
      );
    if (validFolders.length > 0) {
      return validFolders[0].id;
    }

    const appProperties = assertValidAppProperties({
      [DRIVE_FOLDER_MARKER.key]: DRIVE_FOLDER_MARKER.value,
    });
    const response = await this.authorizedFetch(`${DRIVE_API_BASE}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        name: DRIVE_BACKUP_FOLDER_NAME,
        mimeType: FOLDER_MIME,
        appProperties,
      }),
    });
    if (!response.ok) {
      throw new CloudDriveError('upload-failed', `Create folder HTTP ${response.status}`);
    }
    const created = (await response.json()) as { id?: unknown };
    if (typeof created.id !== 'string' || !created.id) {
      throw new CloudDriveError('upload-failed', 'Invalid folder ID returned by Drive');
    }
    return created.id;
  }

  private async generateDriveFileId(): Promise<string> {
    const url = `${DRIVE_API_BASE}/files/generateIds?count=1&space=drive`;
    const response = await this.authorizedFetch(url);
    if (!response.ok) {
      throw new CloudDriveError('upload-failed', `generateIds HTTP ${response.status}`);
    }
    const body = (await response.json()) as { ids?: unknown };
    const id = Array.isArray(body.ids) && typeof body.ids[0] === 'string' ? body.ids[0].trim() : '';
    if (!id) {
      throw new CloudDriveError('upload-failed', 'Drive did not return a pre-generated file ID');
    }
    return id;
  }

  /**
   * List ALL visible non-trashed GPT-Voyager backup snapshots across ALL folders in Drive
   * with complete pagination, computing branch heads (`isBranchHead`) per account stream.
   */
  async listSnapshots(filter?: {
    chatgptFingerprint?: string;
    hostOrigin?: string;
  }): Promise<{
    items: DriveSnapshotListItem[];
    branchHeads: DriveSnapshotListItem[];
    hasMultipleBranches: boolean;
  }> {
    const query = `appProperties has { key='${DRIVE_FILE_MARKER.key}' and value='${DRIVE_FILE_MARKER.value}' } and trashed=false`;
    const rawFiles = await this.listAllDriveFiles<{
      id?: unknown;
      name?: unknown;
      size?: unknown;
      sha256Checksum?: unknown;
      createdTime?: unknown;
      appProperties?: Record<string, string>;
    }>(query, 'files(id,name,size,sha256Checksum,createdTime,appProperties)');

    const parsed: DriveSnapshotListItem[] = [];
    for (const file of rawFiles) {
      if (typeof file.id !== 'string' || !file.id || typeof file.name !== 'string') continue;
      const props = file.appProperties ?? {};
      const acct = props.gvAcct || null;
      const host = props.gvHost || null;
      if (filter?.chatgptFingerprint && acct && acct !== filter.chatgptFingerprint) continue;
      if (filter?.hostOrigin && host && host !== filter.hostOrigin) continue;

      const compactCounts = parseCompactAppPropertyCounts(props.gvCounts);
      const isAllEmpty = compactCounts
        ? compactCounts.folders +
            compactCounts.references +
            compactCounts.favorites +
            compactCounts.textPins +
            compactCounts.highlights +
            compactCounts.prompts ===
          0
        : false;

      parsed.push({
        driveFileId: file.id,
        fileName: file.name,
        sizeBytes: Number(file.size ?? 0) || 0,
        sha256Checksum:
          typeof file.sha256Checksum === 'string' && /^[a-f0-9]{64}$/i.test(file.sha256Checksum)
            ? file.sha256Checksum.toLowerCase()
            : null,
        createdTime: typeof file.createdTime === 'string' ? file.createdTime : '',
        snapshotId: props.gvSnap || file.id,
        parentSnapshotId: props.gvParent ? props.gvParent : null,
        operationId: props.gvOp || null,
        accountFingerprint: acct,
        hostOrigin: host,
        exportedAt: props.gvAt || null,
        compactCounts,
        isAllEmpty,
        isBranchHead: false,
      });
    }

    const referencedParents = new Set(
      parsed.map((item) => item.parentSnapshotId).filter((id): id is string => !!id),
    );
    const items = parsed.map((item) => ({
      ...item,
      isBranchHead: !referencedParents.has(item.snapshotId),
    }));
    const branchHeads = items.filter((item) => item.isBranchHead);

    return {
      items,
      branchHeads,
      hasMultipleBranches: branchHeads.length > 1,
    };
  }

  private async downloadRawBytes(driveFileId: string): Promise<Uint8Array> {
    const response = await this.authorizedFetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}?alt=media`,
    );
    if (!response.ok) {
      throw new CloudDriveError('download-failed', `Download HTTP ${response.status}`);
    }
    const declaredBytes = Number(response.headers.get('content-length'));
    if (declaredBytes > MAX_CLOUD_BACKUP_BYTES) {
      void response.body?.cancel().catch(() => undefined);
      throw new CloudDriveError('download-failed', 'Remote snapshot exceeds maximum allowed size');
    }

    const reader = response.body?.getReader();
    if (!reader) throw new CloudDriveError('download-failed', 'Empty response body');
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_CLOUD_BACKUP_BYTES) {
          void reader.cancel().catch(() => undefined);
          throw new CloudDriveError('download-failed', 'Remote snapshot exceeds maximum allowed size');
        }
        if (value.byteLength) chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (!total) throw new CloudDriveError('download-failed', 'Empty response body');
    if (chunks.length === 1) return chunks[0];
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  private async verifyUploadedFileIntegrity(
    driveFileId: string,
    expectedByteLength: number,
    expectedFileSha256: string,
    returnedMeta?: { size?: unknown; sha256Checksum?: unknown },
  ): Promise<void> {
    let meta = returnedMeta;
    if (!meta || meta.size === undefined) {
      const metaRes = await this.authorizedFetch(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}?fields=id,size,trashed,sha256Checksum`,
      );
      if (!metaRes.ok) {
        throw new CloudDriveError('upload-verify-failed', `Verify metadata HTTP ${metaRes.status}`);
      }
      const fetched = (await metaRes.json()) as {
        size?: unknown;
        trashed?: unknown;
        sha256Checksum?: unknown;
      };
      if (fetched.trashed === true) {
        throw new CloudDriveError('upload-verify-failed', 'Uploaded file is trashed');
      }
      meta = fetched;
    }

    const remoteSize = Number(meta.size);
    if (!Number.isFinite(remoteSize) || remoteSize !== expectedByteLength) {
      throw new CloudDriveError(
        'upload-verify-failed',
        `Uploaded byte size mismatch (expected ${expectedByteLength}, got ${String(meta.size)})`,
      );
    }

    if (typeof meta.sha256Checksum === 'string' && /^[a-f0-9]{64}$/i.test(meta.sha256Checksum)) {
      if (meta.sha256Checksum.toLowerCase() !== expectedFileSha256) {
        throw new CloudDriveError('upload-verify-failed', 'Server sha256Checksum mismatch');
      }
      return;
    }

    // Fallback when Drive omits sha256Checksum: download raw bytes and recompute SHA-256.
    const rawBytes = await this.downloadRawBytes(driveFileId);
    if (rawBytes.byteLength !== expectedByteLength) {
      throw new CloudDriveError('upload-verify-failed', 'Downloaded verification byte size mismatch');
    }
    const actualSha = await sha256Hex(rawBytes);
    if (actualSha !== expectedFileSha256) {
      throw new CloudDriveError('upload-verify-failed', 'Downloaded raw-byte SHA-256 mismatch');
    }
  }

  /**
   * Reconcile an unfinished upload persisted in IndexedDB before starting a new upload,
   * preventing duplicate snapshot creation after a timeout or closed tab.
   */
  private async reconcilePendingUpload(
    cloudScopeKey: string,
    idbOptions?: { idb?: IDBFactory },
  ): Promise<
    | { status: 'none' }
    | { status: 'recovered'; pending: PendingDriveUploadRecord }
    | { status: 'cleared-missing' }
  > {
    const pending = await getPendingDriveUpload(cloudScopeKey, idbOptions);
    if (!pending) return { status: 'none' };

    const metaRes = await this.authorizedFetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(pending.driveFileId)}?fields=id,size,trashed,sha256Checksum`,
    );
    if (metaRes.status === 404) {
      if (pending.multipart) {
        await this.sendPendingUpload(pending, pending.multipart, true, idbOptions);
        await completePendingDriveUpload(pending, idbOptions);
        return { status: 'recovered', pending };
      }
      // Older records only saved hashes. Preserve their original missing-file behavior.
      await clearPendingDriveUpload(cloudScopeKey, idbOptions);
      return { status: 'cleared-missing' };
    }
    if (!metaRes.ok) {
      throw new CloudDriveError(
        'upload-verify-failed',
        `Could not verify pending upload (${metaRes.status})`,
      );
    }
    const meta = (await metaRes.json()) as {
      size?: unknown;
      trashed?: unknown;
      sha256Checksum?: unknown;
    };
    if (meta.trashed === true) {
      await clearPendingDriveUpload(cloudScopeKey, idbOptions);
      return { status: 'cleared-missing' };
    }

    await this.verifyUploadedFileIntegrity(
      pending.driveFileId,
      pending.byteLength,
      pending.expectedFileSha256,
      meta,
    );
    await completePendingDriveUpload(pending, idbOptions);
    return { status: 'recovered', pending };
  }

  /**
   * Append-only snapshot upload:
   * - Never overwrites an existing file.
   * - Pre-generates Drive file ID + persists operation record before network POST.
   * - Verifies server `sha256Checksum` (or raw-byte download SHA-256) before marking complete.
   */
  async uploadSnapshotAppendOnly(
    params: UploadParams,
    idbOptions?: { idb?: IDBFactory },
  ): Promise<UploadReceipt> {
    if (!navigator.locks?.request) return this.uploadWhileLocked(params, idbOptions);
    return navigator.locks.request(
      `gv.drive-upload:${params.cloudScopeKey}`,
      { ifAvailable: true },
      (lock) => {
        if (!lock) throw new CloudDriveError('upload-busy');
        return this.uploadWhileLocked(params, idbOptions);
      },
    );
  }

  private async uploadWhileLocked(
    params: UploadParams,
    idbOptions?: { idb?: IDBFactory },
  ): Promise<UploadReceipt> {
    const reconciled = await this.reconcilePendingUpload(params.cloudScopeKey, idbOptions);
    if (reconciled.status === 'recovered') {
      return {
        driveFileId: reconciled.pending.driveFileId,
        fileName: reconciled.pending.fileName,
        snapshotId: reconciled.pending.snapshotId,
        operationId: reconciled.pending.operationId,
        fileSha256: reconciled.pending.expectedFileSha256,
        sectionSummary: reconciled.pending.sectionSummary,
        reconciledPrevious: reconciled.pending,
      };
    }

    const snapshotId = crypto.randomUUID();
    const operationId = crypto.randomUUID();
    const exportedAt = new Date().toISOString();
    const encoded = await encodeCloudBackupEnvelope({
      snapshotId,
      operationId,
      parentSnapshotId: params.parentSnapshotId,
      deviceId: params.deviceId,
      hostOrigin: params.hostOrigin,
      accountFingerprint: params.accountFingerprint,
      drivePermissionId: params.drivePermissionId,
      backup: params.backup,
      settings: params.settings,
      exportedAt,
    });

    const folderId = await this.ensureBackupFolder();
    const driveFileId = await this.generateDriveFileId();
    const stamp = exportedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const fileName = `gpt-voyager-backup-${stamp}-${snapshotId.slice(0, 8)}.json`;

    const appProperties = assertValidAppProperties({
      [DRIVE_FILE_MARKER.key]: DRIVE_FILE_MARKER.value,
      gvVer: '1',
      gvSnap: snapshotId,
      gvParent: params.parentSnapshotId ?? '',
      gvOp: operationId,
      gvAcct: params.accountFingerprint,
      gvHost: params.hostOrigin,
      gvAt: exportedAt,
      gvCounts: formatCompactAppPropertyCounts(encoded.envelope.sectionSummary),
    });

    const boundary = `gptvoyager_${crypto.randomUUID().replace(/-/g, '')}`;
    const encoder = new TextEncoder();
    const metadataPart = encoder.encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({
        id: driveFileId,
        name: fileName,
        mimeType: 'application/json',
        parents: [folderId],
        appProperties,
      })}\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    );
    const closingPart = encoder.encode(`\r\n--${boundary}--`);
    const multipartBytes = new Uint8Array(
      metadataPart.byteLength + encoded.bytes.byteLength + closingPart.byteLength,
    );
    multipartBytes.set(metadataPart, 0);
    multipartBytes.set(encoded.bytes, metadataPart.byteLength);
    multipartBytes.set(closingPart, metadataPart.byteLength + encoded.bytes.byteLength);
    const multipart = {
      contentType: `multipart/related; boundary=${boundary}`,
      body: multipartBytes.buffer,
    };
    const pending: PendingDriveUploadRecord = {
      cloudScopeKey: params.cloudScopeKey,
      operationId,
      driveFileId,
      folderId,
      fileName,
      snapshotId,
      parentSnapshotId: params.parentSnapshotId,
      expectedFileSha256: encoded.fileSha256,
      expectedContentSha256: encoded.contentSha256,
      byteLength: encoded.bytes.byteLength,
      sectionSummary: encoded.envelope.sectionSummary,
      createdAt: exportedAt,
      multipart,
    };
    await savePendingDriveUpload(pending, idbOptions);
    await this.sendPendingUpload(pending, multipart, false, idbOptions);
    await completePendingDriveUpload(pending, idbOptions);
    return {
      driveFileId,
      fileName,
      snapshotId,
      operationId,
      fileSha256: encoded.fileSha256,
      sectionSummary: encoded.envelope.sectionSummary,
    };
  }

  private async sendPendingUpload(
    pending: PendingDriveUploadRecord,
    multipart: NonNullable<PendingDriveUploadRecord['multipart']>,
    replaying: boolean,
    idbOptions?: { idb?: IDBFactory },
  ): Promise<void> {
    const url = `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,size,sha256Checksum`;
    const response = await this.authorizedFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': multipart.contentType },
      body: multipart.body,
    });
    let meta: { id?: unknown; size?: unknown; sha256Checksum?: unknown } | undefined;
    if (response.status !== 409) {
      if (!response.ok) {
        // A replay cannot disprove acceptance of the original request. A 403
        // may also be a transient Drive quota/rate limit; retain its file ID.
        if (!replaying && [400, 404, 413].includes(response.status)) {
          await clearPendingDriveUpload(pending.cloudScopeKey, idbOptions);
        }
        throw new CloudDriveError('upload-failed', `Upload HTTP ${response.status}`);
      }
      meta = await response.json() as NonNullable<typeof meta>;
      if (meta.id !== pending.driveFileId) throw new CloudDriveError('upload-verify-failed');
    }
    await this.verifyUploadedFileIntegrity(
      pending.driveFileId, pending.byteLength, pending.expectedFileSha256, meta,
    );
  }

  /**
   * Download a specific snapshot by explicit Drive file ID and validate bytes,
   * server SHA-256, schema, 5-section completeness, unique IDs, and fingerprint match.
   */
  async downloadValidatedSnapshot(
    driveFileId: string,
    expectedMetaSha256?: string | null,
  ): Promise<{ envelope: CloudBackupEnvelope; fileSha256: string }> {
    const bytes = await this.downloadRawBytes(driveFileId);
    return decodeAndValidateCloudBackupBytes(bytes, {
      expectedFileSha256: expectedMetaSha256 ?? undefined,
    });
  }
}
