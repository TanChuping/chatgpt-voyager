import {
  accountMatch,
  assertCloudAccountMatch,
  currentAccountFingerprint,
  currentAccountIdentity,
  isValidAccountFingerprint,
} from './account';
import { applyLocalImport, exportLocalBackup, previewLocalImport } from './data';
import {
  LOCAL_BACKUP_FORMAT,
  LOCAL_SECTIONS,
  type LocalBackup,
  type LocalSection,
  canonicalJson,
} from './model';
import { exportVoyagerBackup, readVoyagerBackup } from './voyager';

type Request = {
  action: string;
  file?: unknown;
  mode?: 'merge' | 'replace';
  sections?: LocalSection[];
  format?: string;
  token?: string;
  requireBackup?: boolean;
  expectedFingerprint?: string;
};

const SUPPORTED_CLOUD_ORIGINS = new Set(['https://chatgpt.com', 'https://chat.openai.com']);

function assertSupportedCloudOrigin(origin: string): 'https://chatgpt.com' | 'https://chat.openai.com' {
  if (!SUPPORTED_CLOUD_ORIGINS.has(origin)) throw new Error('wrong-site');
  return origin as 'https://chatgpt.com' | 'https://chat.openai.com';
}

export async function nativeExport(backup?: LocalBackup) {
  backup ??= await exportLocalBackup();
  const fingerprint = await currentAccountFingerprint();
  return {
    filename: 'GPT-Voyager-' + new Date().toISOString().slice(0, 10) + '.json',
    payload: fingerprint ? { ...backup, accountFingerprint: fingerprint } : backup,
  };
}

export function createTransferHost(_port: chrome.runtime.Port) {
  let preview: Awaited<ReturnType<typeof previewLocalImport>> | null = null;
  let previewRequiresVerifiedAccount = false;
  let source: unknown = null;
  let accountAtPreview: string | null = null;
  let recovery: { token: string; backup: LocalBackup } | null = null;
  let closed = false;
  function assertOpen() {
    if (closed) throw new Error('changed');
  }
  async function account(expectedFingerprint?: string) {
    const current = await currentAccountFingerprint();
    assertOpen();
    if (preview && current !== accountAtPreview) throw new Error('changed');
    if (previewRequiresVerifiedAccount) {
      assertCloudAccountMatch(source, current);
      if (expectedFingerprint && expectedFingerprint !== current) {
        throw new Error('account-mismatch');
      }
      return current;
    }
    accountMatch(source, current);
    return current;
  }
  async function taggedBackup(expectedFingerprint?: string) {
    const current = await account(expectedFingerprint);
    const backup = await exportLocalBackup();
    assertOpen();
    if (previewRequiresVerifiedAccount) {
      const rechecked = await currentAccountFingerprint();
      if (!rechecked || rechecked !== current) throw new Error('changed');
    }
    return current ? { ...backup, accountFingerprint: current } : backup;
  }
  async function run(request: Request) {
    assertOpen();
    if (request.action === 'cloud-export') {
      const beforeIdentity = await currentAccountIdentity();
      assertOpen();
      const hostOrigin = assertSupportedCloudOrigin(beforeIdentity.hostOrigin);
      if (!isValidAccountFingerprint(beforeIdentity.fingerprint)) {
        throw new Error('login-required');
      }
      if (
        request.expectedFingerprint !== undefined &&
        request.expectedFingerprint !== beforeIdentity.fingerprint
      ) {
        throw new Error('account-mismatch');
      }
      const backup = await exportLocalBackup();
      assertOpen();
      const afterIdentity = await currentAccountIdentity();
      assertOpen();
      if (
        afterIdentity.fingerprint !== beforeIdentity.fingerprint ||
        afterIdentity.hostOrigin !== hostOrigin
      ) {
        throw new Error('changed');
      }
      return {
        backup: { ...backup, accountFingerprint: beforeIdentity.fingerprint },
        accountFingerprint: beforeIdentity.fingerprint,
        displayHint: beforeIdentity.displayHint,
        hostOrigin,
      };
    }
    if (request.action === 'export') {
      const backup = await exportLocalBackup();
      if (request.format === 'folders' || request.format === 'prompts')
        return exportVoyagerBackup(request.format, backup);
      if (request.format !== 'native') throw new Error('invalid');
      return nativeExport(backup);
    }
    if (request.action === 'cloud-preview') {
      preview = null;
      previewRequiresVerifiedAccount = false;
      recovery = null;
      source = null;
      const raw = request.file as Record<string, unknown> | null;
      if (!raw || typeof raw !== 'object' || raw.format !== LOCAL_BACKUP_FORMAT) {
        throw new Error('invalid');
      }
      const identity = await currentAccountIdentity();
      assertOpen();
      const hostOrigin = assertSupportedCloudOrigin(identity.hostOrigin);
      const verifiedAccount = assertCloudAccountMatch(raw.accountFingerprint, identity.fingerprint);
      if (
        request.expectedFingerprint !== undefined &&
        request.expectedFingerprint !== verifiedAccount
      ) {
        throw new Error('account-mismatch');
      }
      source = raw.accountFingerprint;
      accountAtPreview = verifiedAccount;
      previewRequiresVerifiedAccount = true;
      preview = await previewLocalImport(raw, { includeDiff: true });
      const rechecked = await currentAccountFingerprint();
      assertOpen();
      if (rechecked !== verifiedAccount) {
        preview = null;
        previewRequiresVerifiedAccount = false;
        throw new Error('changed');
      }
      return {
        sections: preview.sections,
        diff: preview.diff!,
        accountFingerprint: verifiedAccount,
        displayHint: identity.displayHint,
        hostOrigin,
      };
    }
    if (request.action === 'preview') {
      preview = null;
      previewRequiresVerifiedAccount = false;
      recovery = null;
      source = null;
      const raw = request.file as Record<string, unknown> | null;
      if (!raw || typeof raw !== 'object') throw new Error('invalid');
      let converted;
      try {
        converted = raw.format === LOCAL_BACKUP_FORMAT ? null : readVoyagerBackup(raw);
      } catch (e) {
        throw new Error(
          (e as { reason?: string }).reason === 'wrong-site'
            ? 'wrong-site'
            : ['stars', 'highlights'].includes((e as { reason: string }).reason)
              ? 'unsupported'
              : 'invalid',
        );
      }
      source = raw.format === LOCAL_BACKUP_FORMAT ? raw.accountFingerprint : null;
      accountAtPreview = await currentAccountFingerprint();
      const match = accountMatch(source, accountAtPreview);
      preview = await previewLocalImport(converted ?? raw);
      return { sections: preview.sections, match };
    }
    if (!preview) throw new Error('changed');
    if (request.action === 'recovery') {
      const backup = await taggedBackup(request.expectedFingerprint);
      recovery = { token: crypto.randomUUID(), backup };
      return recovery;
    }
    if (
      request.action !== 'apply' ||
      !['merge', 'replace'].includes(request.mode ?? '') ||
      !request.sections?.length ||
      !request.sections.every((s) => LOCAL_SECTIONS.includes(s) && !!preview?.sections[s])
    )
      throw new Error('invalid');
    const plan = preview;
    const mustRequireBackup =
      request.mode === 'replace' || request.requireBackup === true || previewRequiresVerifiedAccount;
    const commit = async () => {
      await account(request.expectedFingerprint);
      await applyLocalImport(plan, request.mode!, {
        sections: request.sections,
        requireBackup: mustRequireBackup,
        saveBackup: mustRequireBackup
          ? async (latest) => {
              assertOpen();
              if (
                !recovery ||
                recovery.token !== request.token ||
                canonicalJson(latest.sections) !== canonicalJson(recovery.backup.sections)
              )
                throw new Error('changed');
            }
          : undefined,
      });
      preview = null;
      previewRequiresVerifiedAccount = false;
      recovery = null;
      return null;
    };
    return navigator.locks
      ? navigator.locks.request('gpt-voyager.manual-import', commit)
      : commit();
  }
  return {
    run,
    dispose() {
      closed = true;
      preview = null;
      previewRequiresVerifiedAccount = false;
      recovery = null;
    },
  };
}
