import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StorageKeys } from '@/core/types/common';

import { analyzeLocalTransferDiff } from '../diff';
import { createTransferHost } from '../host';
import { LOCAL_BACKUP_FORMAT, type LocalSections } from '../model';

const extension = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), remove: vi.fn() }));
const sendMessage = vi.hoisted(() => vi.fn());
const identityState = vi.hoisted(() => ({
  fingerprint: 'a'.repeat(64) as string | null,
  displayHint: 'owner@example.com' as string | null,
  hostOrigin: 'https://chatgpt.com',
}));

vi.mock('webextension-polyfill', () => ({
  default: { storage: { local: extension }, runtime: { sendMessage } },
}));

vi.mock('../account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../account')>();
  return {
    ...actual,
    currentAccountFingerprint: vi.fn(async () => identityState.fingerprint),
    currentAccountIdentity: vi.fn(async () => ({ ...identityState })),
  };
});

function makeEmptySections(): LocalSections {
  return {
    folders: { folders: [], folderContents: {} },
    favorites: { shared: { messages: {} }, legacy: {} },
    textPins: {},
    highlights: {},
    prompts: [],
  };
}

describe('analyzeLocalTransferDiff and cloud transfer host gates', () => {
  let dom: JSDOM;
  let extensionData: Record<string, unknown>;
  let sharedStars: { messages: Record<string, unknown[]> } | null;

  beforeEach(() => {
    dom = new JSDOM('', { url: 'https://chatgpt.com/c/1' });
    vi.stubGlobal('localStorage', dom.window.localStorage);
    vi.stubGlobal('StorageEvent', dom.window.StorageEvent);
    vi.stubGlobal('window', dom.window);

    identityState.fingerprint = 'a'.repeat(64);
    identityState.displayHint = 'owner@example.com';
    identityState.hostOrigin = 'https://chatgpt.com';

    extensionData = {};
    sharedStars = null;

    extension.get.mockReset().mockImplementation(async (keys: string[] | string) =>
      structuredClone(
        Object.fromEntries(
          [keys]
            .flat()
            .filter((k) => k in extensionData)
            .map((k) => [k, extensionData[k]]),
        ),
      ),
    );
    extension.set.mockReset().mockImplementation(async (values: Record<string, unknown>) => {
      Object.assign(extensionData, structuredClone(values));
    });
    extension.remove.mockReset().mockImplementation(async (keys: string[] | string) => {
      for (const k of [keys].flat()) delete extensionData[k];
    });
    sendMessage.mockReset().mockImplementation(async (msg: { type: string; payload?: any }) => {
      if (msg.type === 'gv.starred.getRaw') {
        return { ok: true, data: structuredClone(sharedStars) };
      }
      if (msg.type === 'gv.starred.transferCompareAndSet') {
        sharedStars = structuredClone(msg.payload.next);
        if (sharedStars) extensionData[StorageKeys.TIMELINE_STARRED_MESSAGES] = sharedStars;
        else delete extensionData[StorageKeys.TIMELINE_STARRED_MESSAGES];
        return { ok: true };
      }
      return { ok: false };
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    dom.window.close();
  });

  it('computes concrete removed, modified, note-cleared, and favorite turnId conflicts', () => {
    const local: LocalSections = {
      folders: {
        folders: [
          {
            id: 'f1',
            name: 'Research',
            parentId: null,
            isExpanded: true,
            instructions: 'Keep citations',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'f2',
            name: 'Old Folder',
            parentId: null,
            isExpanded: true,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        folderContents: {},
      },
      favorites: {
        shared: {
          messages: {
            conv1: [
              {
                turnId: 't1',
                conversationId: 'conv1',
                conversationUrl: 'https://chatgpt.com/c/conv1',
                content: 'Local version text',
                starredAt: 10,
              },
            ],
          },
        },
        legacy: {},
      },
      textPins: {
        conv1: [{ id: 'pin1', turnId: 't1', text: 'Pinned excerpt' }],
      },
      highlights: {
        conv1: [
          {
            id: 'h1',
            messageId: 't1',
            start: 0,
            end: 5,
            quote: 'hello',
            color: 'yellow',
            note: 'Important note',
            updatedAt: 1,
          },
        ],
      },
      prompts: [{ id: 'p1', text: 'Prompt A', tags: [], createdAt: 1 }],
    };

    const incoming: LocalSections = {
      folders: {
        folders: [
          {
            id: 'f1',
            name: 'Research',
            parentId: null,
            isExpanded: true,
            instructions: '',
            createdAt: 1,
            updatedAt: 2,
          },
        ],
        folderContents: {},
      },
      favorites: {
        shared: {
          messages: {
            conv1: [
              {
                turnId: 't1',
                conversationId: 'conv1',
                conversationUrl: 'https://chatgpt.com/c/conv1',
                content: 'Cloud snapshot text',
                starredAt: 20,
              },
            ],
          },
        },
        legacy: {},
      },
      textPins: {
        conv1: [{ id: 'pin1', turnId: 't1', text: '' }],
      },
      highlights: {
        conv1: [
          {
            id: 'h1',
            messageId: 't1',
            start: 0,
            end: 5,
            quote: 'hello',
            color: 'yellow',
            note: '',
            updatedAt: 2,
          },
        ],
      },
      prompts: [],
    };

    const diff = analyzeLocalTransferDiff(local, incoming);
    expect(diff.totalRemoved).toBe(2); // f2 + p1
    expect(diff.totalNoteCleared).toBe(3); // f1 instructions + pin1 text + h1 note
    expect(diff.favoriteContentConflictCount).toBe(1);
  });

  it('enforces verified account fingerprint on cloud-export and cloud-preview, and requires recovery token even on merge', async () => {
    const host = createTransferHost({} as chrome.runtime.Port);

    // 1. Logged-out session is rejected on cloud-export
    identityState.fingerprint = null;
    await expect(host.run({ action: 'cloud-export' })).rejects.toThrow('login-required');

    // 2. Non-ChatGPT origin is rejected
    identityState.fingerprint = 'a'.repeat(64);
    identityState.hostOrigin = 'https://example.com';
    await expect(host.run({ action: 'cloud-export' })).rejects.toThrow('wrong-site');

    // 3. Verified session succeeds on cloud-export
    identityState.hostOrigin = 'https://chatgpt.com';
    extensionData[StorageKeys.PROMPT_ITEMS] = [
      { id: 'p-local', text: 'Local prompt', tags: [], createdAt: 1 },
    ];
    const exported = (await host.run({ action: 'cloud-export' })) as {
      backup: { accountFingerprint: string; sections: LocalSections };
      accountFingerprint: string;
    };
    expect(exported.accountFingerprint).toBe('a'.repeat(64));
    expect(exported.backup.accountFingerprint).toBe('a'.repeat(64));

    // 4. cloud-preview blocks mismatched or missing accountFingerprint
    const foreignBackup = {
      format: LOCAL_BACKUP_FORMAT,
      exportedAt: '2026-12-01T00:00:00.000Z',
      accountFingerprint: 'b'.repeat(64),
      sections: makeEmptySections(),
    };
    await expect(host.run({ action: 'cloud-preview', file: foreignBackup })).rejects.toThrow(
      'account-mismatch',
    );
    await expect(
      host.run({
        action: 'cloud-preview',
        file: { ...foreignBackup, accountFingerprint: undefined },
      }),
    ).rejects.toThrow('invalid');

    // 5. Matching cloud-preview requires a verified recovery copy BEFORE apply even in merge mode!
    const validCloudBackup = {
      format: LOCAL_BACKUP_FORMAT,
      exportedAt: '2026-12-01T00:00:00.000Z',
      accountFingerprint: 'a'.repeat(64),
      sections: {
        ...makeEmptySections(),
        prompts: [{ id: 'p-cloud', text: 'Cloud prompt', tags: [], createdAt: 2 }],
      },
    };
    const previewRes = (await host.run({
      action: 'cloud-preview',
      file: validCloudBackup,
      expectedFingerprint: 'a'.repeat(64),
    })) as { sections: Record<string, unknown>; diff: unknown };
    expect(previewRes.diff).toBeDefined();

    // Calling apply(merge) WITHOUT calling recovery first must fail closed with 'changed'
    await expect(
      host.run({
        action: 'apply',
        mode: 'merge',
        sections: ['prompts'],
        expectedFingerprint: 'a'.repeat(64),
      }),
    ).rejects.toThrow('changed');
    expect(extensionData[StorageKeys.PROMPT_ITEMS]).toEqual([
      { id: 'p-local', text: 'Local prompt', tags: [], createdAt: 1 },
    ]);

    // Re-preview -> recovery -> apply(merge) with valid token succeeds
    await host.run({
      action: 'cloud-preview',
      file: validCloudBackup,
      expectedFingerprint: 'a'.repeat(64),
    });
    const rec = (await host.run({
      action: 'recovery',
      expectedFingerprint: 'a'.repeat(64),
    })) as { token: string };
    await host.run({
      action: 'apply',
      mode: 'merge',
      sections: ['prompts'],
      token: rec.token,
      requireBackup: true,
      expectedFingerprint: 'a'.repeat(64),
    });
    expect((extensionData[StorageKeys.PROMPT_ITEMS] as Array<{ id: string }>).map((p) => p.id)).toEqual(
      ['p-local', 'p-cloud'],
    );
  });
});
