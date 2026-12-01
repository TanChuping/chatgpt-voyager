import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';

import CloudSyncWorkbench from '../CloudSyncWorkbench';

const state = vi.hoisted(() => ({
  text: (name: string) => name === 'cloudSyncShrinkageWarningBody' ? '{details}' : name,
  useHighlightFixture: false,
  fingerprint: 'a'.repeat(64),
  origins: ['https://chatgpt.com', 'https://chat.openai.com', 'https://chatgpt.com'],
  ping: vi.fn(),
  exportTab: vi.fn(),
  onUpdated: vi.fn(),
  onLost: new Map<number, () => void>(),
  lookup: vi.fn(),
  ring: vi.fn(),
  connected: false,
  request: vi.fn(),
  save: vi.fn(),
  upload: vi.fn(),
  download: vi.fn(),
  list: vi.fn(),
  settingsPreview: vi.fn(),
  verify: vi.fn(),
  updateScope: vi.fn(),
  legacySaveScope: vi.fn(),
  finalize: vi.fn(),
  applySettings: vi.fn(),
}));

vi.mock('@/contexts/LanguageContext', () => ({ useLanguage: () => ({ t: state.text }) }));
vi.mock('webextension-polyfill', () => ({ default: {} }));
vi.mock('@/core/services/CloudSettingsBackupService', async (original) => ({
  ...await original<typeof import('@/core/services/CloudSettingsBackupService')>(),
  exportCloudSettingsSnapshot: async () => ({ format: 'gpt-voyager.cloud-settings.v2', entries: {} }),
  previewCloudSettingsRestore: state.settingsPreview,
  applyCloudSettingsRestore: state.applySettings,
}));
vi.mock('../cloudDriveClient', async (original) => ({
  ...await original<typeof import('../cloudDriveClient')>(),
  getManifestOAuthStatus: () => ({ configured: true, supportedBrowser: true }),
  CloudDriveSession: class {
    async connectInteractive() { state.connected = true; return { permissionId: 'drive' }; }
    isEnabled() { return state.connected; }
    disconnectSession() { state.connected = false; }
    verifyCurrentDriveAccountMatches = state.verify;
    listSnapshots = state.list;
    uploadSnapshotAppendOnly = state.upload;
    downloadValidatedSnapshot = state.download;
  },
}));
vi.mock('../cloudRecoveryStore', async (original) => ({
  ...await original<typeof import('../cloudRecoveryStore')>(),
  getCloudSyncScopeState: state.lookup,
  listCloudRecoverySnapshots: state.ring,
  saveCloudRecoverySnapshot: state.save,
  finalizeCloudRecoverySnapshot: state.finalize,
  saveCloudSyncScopeState: state.legacySaveScope,
  updateCloudSyncScopeState: state.updateScope,
}));
vi.mock('../transferClient', () => ({
  connectTransfer(tab: number, onLost?: () => void) {
    if (onLost) state.onLost.set(tab, onLost);
    return {
      close() {},
      async request(action: string) {
        if (action === 'ping') return state.ping(tab);
        if (action !== 'cloud-export') return state.request(action);
        await state.exportTab(tab);
        const accountFingerprint = state.fingerprint;
        return {
          accountFingerprint,
          displayHint: `profile-${tab}`,
          hostOrigin: state.origins[tab - 1],
          backup: {
            format: 'gpt-voyager.local-backup.v1',
            exportedAt: '2026-01-01T00:00:00.000Z',
            accountFingerprint,
            sections: {
              folders: { folders: [], folderContents: {} },
              favorites: { shared: { messages: {} }, legacy: {} },
              textPins: {},
              highlights: state.useHighlightFixture ? {
                conv: [{ id: 'h1', messageId: 'm1', quote: 'q', start: 0, end: 1, color: 'yellow', note: '', updatedAt: 1 }],
              } : {},
              prompts: [],
            },
          },
        };
      },
    };
  },
}));

beforeEach(() => {
  state.verify.mockReset().mockResolvedValue({ permissionId: 'drive' });
  state.finalize.mockReset().mockResolvedValue(undefined);
  state.legacySaveScope.mockReset().mockResolvedValue(undefined);
  state.updateScope.mockReset().mockImplementation(async (scope, changes) => ({ ...scope, ...changes }));
  state.applySettings.mockReset().mockResolvedValue({ status: 'noop' });
  state.upload.mockReset();
  state.download.mockReset();
  state.settingsPreview.mockReset();
  state.list.mockReset().mockResolvedValue({ items: [], branchHeads: [], hasMultipleBranches: false });
  state.useHighlightFixture = false;
  state.ping.mockReset().mockResolvedValue(true);
  state.exportTab.mockReset().mockResolvedValue(undefined);
  state.lookup.mockReset().mockResolvedValue(null);
  state.ring.mockReset().mockResolvedValue([]);
  state.onUpdated.mockReset();
  state.onLost.clear();
  state.request.mockReset();
  state.save.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(chrome, {
    tabs: {
      query: async () => state.origins.map((origin, i) => ({ id: i+1, url: origin+'/', title: `chat ${i+1}` })),
      onUpdated: { addListener: state.onUpdated, removeListener() {} },
    },
    permissions: { contains: async () => true },
  });
});

it('hides the prior confirmation and prior recovery actions while another supported origin is loading', async () => {
  const a = state.fingerprint;
  const localA = `${a}|https://chatgpt.com`;
  const cloudA = `drive|${localA}`;
  const pendingScope = Promise.withResolvers<null>();
  const pendingRing = Promise.withResolvers<never[]>();
  state.lookup.mockImplementation(async (key: string) => key === cloudA
    ? { cloudScopeKey: key, confirmedAt: '2026-01-01T00:00:00.000Z' } : pendingScope.promise);
  state.ring.mockImplementation(async (key: string) => key === localA
    ? [{ localScopeKey: key, id: 'old-copy-1', selectedSections: ['prompts'], mode: 'merge', createdAt: '2026-01-01' }]
    : pendingRing.promise);
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = (label: string) =>
    Array.from(container.querySelectorAll('button')).find((item) => item.textContent === label);
  try {
    await act(async () => { root.render(<CloudSyncWorkbench />); });
    await act(async () => { button('cloudSyncConnectButton')!.click(); });
    expect(button('cloudSyncBackupButton')).toBeDefined();
    expect(button('cloudSyncRecoveryDownloadButton')).toBeDefined();
    const select = container.querySelector('select')!;
    await act(async () => {
      select.value = '2';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(state.lookup).toHaveBeenCalledWith(`drive|${state.fingerprint}|https://chat.openai.com`);
    expect({
      backupVisible: Boolean(button('cloudSyncBackupButton')),
      previousDownloadVisible: Boolean(button('cloudSyncRecoveryDownloadButton')),
    }).toEqual({ backupVisible: false, previousDownloadVisible: false });
    await act(async () => {
      pendingRing.resolve([]);
      pendingScope.resolve(null);
    });
    expect(button('cloudSyncBindingConfirm')).toBeDefined();
    expect(button('cloudSyncBackupButton')).toBeUndefined();
  } finally {
    pendingRing.resolve([]);
    pendingScope.resolve(null);
    await act(async () => { root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('limits undo to the sections originally restored and stops if the pre-apply copy fails', async () => {
  const localScopeKey = `${state.fingerprint}|https://chatgpt.com`;
  state.ring.mockResolvedValue([{
    localScopeKey, id: 'my-copy', selectedSections: ['prompts'], mode: 'merge', createdAt: '2026-01-01',
  }]);
  state.request.mockImplementation(async (action: string) => {
    if (action === 'folders-ready') return false;
    if (action === 'recovery') return { token: 'test', backup: {} };
    if (action !== 'cloud-preview') throw new Error(`unexpected action: ${action}`);
    const changed = { local: 1, incoming: 0, duplicates: 0, conflicts: 0, added: 0 };
    return {
      sections: { prompts: changed, highlights: changed },
      diff: { bySection: {}, favoriteContentConflictCount: 0 },
    };
  });
  state.save.mockRejectedValue(new Error('backup'));
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = (name: string) => Array.from(container.querySelectorAll('button'))
    .find((item) => item.textContent === name)!;
  try {
    await act(async () => { root.render(<CloudSyncWorkbench />); });
    await act(async () => { button('cloudSyncRecoveryPreviewButton').click(); });
    const checkedLabels = Array.from(container.querySelectorAll('tr input:checked'))
      .map((item) => item.closest('label')?.textContent);
    expect(checkedLabels).toEqual(['transferPrompts']);
    expect(button('transferApplyReplace').disabled).toBe(true);
    await act(async () => { container.querySelector<HTMLInputElement>('.gv-cloud-confirm-row input')!.click(); });
    await act(async () => { button('transferApplyReplace').click(); });
    expect(state.request).not.toHaveBeenCalledWith('folders-ready');
    expect(state.save).toHaveBeenCalledOnce();
    expect(state.request).not.toHaveBeenCalledWith('apply');
    expect(container.querySelector('.gv-cloud-status-error')?.textContent).toBe('transferBackupFailed');
  } finally {
    await act(async () => { root.unmount(); });
    vi.unstubAllGlobals();
  }
});

async function mountPairedView(lastSectionSummary: unknown = null, confirmed = true) {
  const localA = `${state.fingerprint}|${state.origins[0]}`;
  state.lookup.mockImplementation(async (key: string) => confirmed && key === `drive|${localA}`
    ? { cloudScopeKey: key, confirmedAt: '2026-01-01', lastSectionSummary } : null);
  state.ring.mockImplementation(async (key: string) => key === localA
    ? [{ localScopeKey: key, id: 'old-copy', selectedSections: ['prompts'], mode: 'merge', createdAt: '2026-01-01' }] : []);
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = (label: string) =>
    Array.from(container.querySelectorAll('button')).find((item) => item.textContent === label);
  const select = async (id: number) => {
    await act(async () => {
      const field = container.querySelector('select')!;
      field.value = String(id);
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  await act(async () => { root.render(<CloudSyncWorkbench />); });
  await act(async () => { button('cloudSyncConnectButton')!.click(); });
  return { root, container, button, select };
}

it('clears the old target before a new tab has finished exporting its identity', async () => {
  const gate = Promise.withResolvers<void>();
  state.exportTab.mockImplementation(async (tab: number) => {
    if (tab === 2) await gate.promise;
  });
  const page = await mountPairedView();
  try {
    expect(page.button('cloudSyncRecoveryDownloadButton')).toBeDefined();
    await page.select(2);
    expect(state.exportTab).toHaveBeenCalledWith(2);
    expect({
      connectedToDrive: Boolean(page.button('cloudSyncDisconnectSession')),
      backupVisible: Boolean(page.button('cloudSyncBackupButton')),
      previousDownloadVisible: Boolean(page.button('cloudSyncRecoveryDownloadButton')),
    }).toEqual({ connectedToDrive: true, backupVisible: false, previousDownloadVisible: false });
    await act(async () => { gate.resolve(); });
    expect(page.button('cloudSyncBindingConfirm')).toBeDefined();
  } finally {
    gate.resolve();
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('keeps the most recently selected tab when the earlier ping arrives last', async () => {
  const slowPing = Promise.withResolvers<boolean>();
  state.ping.mockImplementation((tab: number) => tab === 2 ? slowPing.promise : Promise.resolve(true));
  const page = await mountPairedView();
  try {
    await page.select(2);
    expect(state.ping).toHaveBeenCalledWith(2);
    await act(async () => {
      const onUpdate = state.onUpdated.mock.calls[0][0];
      onUpdate(1, { status: 'complete' }, { url: 'https://chatgpt.com/' });
    });
    await page.select(3);
    expect(state.exportTab).toHaveBeenCalledWith(3);
    await act(async () => { slowPing.resolve(true); });
    expect(page.container.querySelector('select')?.value).toBe('3');
    expect(state.exportTab).not.toHaveBeenCalledWith(2);
    expect(page.button('cloudSyncBackupButton')).toBeDefined();
  } finally {
    slowPing.resolve(true);
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('discards a late recovery preview after losing the bound port', async () => {
  const preview = Promise.withResolvers<unknown>();
  state.request.mockImplementation((action: string) => action === 'cloud-preview' ? preview.promise : undefined);
  const page = await mountPairedView();
  try {
    await act(async () => { page.button('cloudSyncRecoveryPreviewButton')!.click(); });
    await act(async () => { state.onLost.get(1)!(); });
    await act(async () => {
      preview.resolve({ sections: { prompts: { local: 1, incoming: 0 } }, diff: { bySection: {}, favoriteContentConflictCount: 0 } });
    });
    expect(page.button('transferApplyReplace')).toBeUndefined();
    expect(page.button('cloudSyncBackupButton')).toBeDefined();
  } finally {
    preview.resolve(undefined);
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('rechecks after an account switch on the same origin and discards the old pairing immediately', async () => {
  const page = await mountPairedView();
  const gate = Promise.withResolvers<void>();
  const originalQuery = chrome.tabs.query;
  const previous = state.fingerprint;
  try {
    state.fingerprint = 'b'.repeat(64);
    Object.assign(chrome.tabs, { query: async () => {
      await gate.promise;
      return state.origins.map((origin, i) => ({ id: i + 1, url: origin + '/' }));
    } });
    await act(async () => { page.button('cloudSyncRecheckTab')!.click(); });
    expect(page.button('cloudSyncRecoveryDownloadButton')).toBeUndefined();
    await act(async () => { gate.resolve(); });
    expect(state.lookup).toHaveBeenCalledWith(`drive|${state.fingerprint}|https://chatgpt.com`);
    expect(page.button('cloudSyncDisconnectSession')).toBeDefined();
    expect(page.button('cloudSyncBindingConfirm')).toBeDefined();
    expect(page.button('cloudSyncBackupButton')).toBeUndefined();
  } finally {
    state.fingerprint = previous;
    Object.assign(chrome.tabs, { query: originalQuery });
    gate.resolve();
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('preserves the reviewed business preview when only the optional settings preview fails', async () => {
  state.list.mockResolvedValue({
    items: [{ driveFileId: 'drive-file', snapshotId: 'snap-cloud', sizeBytes: 1200 }],
    branchHeads: [], hasMultipleBranches: false,
  });
  state.download.mockResolvedValue({ envelope: {
    hostOrigin: state.origins[0], accountFingerprint: state.fingerprint,
    backup: {}, snapshotId: 'snap-cloud', exportedAt: '2026-01-01', settings: { entries: {} },
  } });
  state.settingsPreview.mockRejectedValue(new Error('settings read unavailable'));
  state.request.mockImplementation(async (action: string) => {
    if (action !== 'cloud-preview') throw new Error('unexpected port action');
    return { sections: { prompts: { local: 1, incoming: 1 } }, diff: { bySection: {}, favoriteContentConflictCount: 0 } };
  });
  const page = await mountPairedView();
  try {
    await act(async () => { page.button('cloudSyncInspectButton')!.click(); });
    expect(state.settingsPreview).toHaveBeenCalledTimes(2);
    expect(page.button('transferApplyMerge')?.disabled).toBe(false);
    expect(page.container.querySelector('.gv-cloud-settings-box input')).toBeNull();
  } finally {
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('does not publish an earlier verified upload receipt into a newly bound target', async () => {
  const receipt = Promise.withResolvers<{ snapshotId: string }>();
  state.upload.mockReturnValue(receipt.promise);
  state.request.mockImplementation(async (action: string) => action === 'folders-ready');
  const oldFingerprint = state.fingerprint;
  const page = await mountPairedView();
  try {
    await act(async () => { page.button('cloudSyncBackupButton')!.click(); });
    await act(async () => { page.button('cloudSyncBackupConfirmShrinkage')!.click(); });
    expect(state.upload).toHaveBeenCalledOnce();
    state.fingerprint = 'b'.repeat(64);
    await act(async () => { state.onLost.get(1)!(); });
    expect(page.button('cloudSyncBindingConfirm')).toBeDefined();
    const lookupsBeforeReceipt = state.lookup.mock.calls.length;
    await act(async () => { receipt.resolve({ snapshotId: 'snapshot-for-old-target' }); });
    expect(state.lookup.mock.calls.slice(lookupsBeforeReceipt)).not.toContainEqual([
      `drive|${oldFingerprint}|${state.origins[0]}`,
    ]);
    expect(page.container.textContent).not.toContain('cloudSyncBackupSuccess');
    expect(page.button('cloudSyncBindingConfirm')).toBeDefined();
  } finally {
    state.fingerprint = oldFingerprint;
    receipt.resolve({ snapshotId: 'cleanup' });
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('names lost notes when counts stay constant and still checks folder readiness for full uploads', async () => {
  state.useHighlightFixture = true;
  const previous = {
    folders: { folders: 0, references: 0, withInstructions: 0 },
    favorites: { sharedMessages: 0, sharedConversations: 0, legacyIds: 0, legacyConversations: 0 },
    textPins: { pins: 0, conversations: 0, withText: 0 },
    highlights: { highlights: 1, conversations: 1, withNotes: 1 },
    prompts: { items: 0 }, settings: { presentKeys: 0 },
  };
  const page = await mountPairedView(previous);
  try {
    state.request.mockResolvedValue(false);
    await act(async () => { page.button('cloudSyncBackupButton')!.click(); });
    expect(page.container.textContent).toContain('cloudSyncTabsBusy');
    expect(state.upload).not.toHaveBeenCalled();
    state.request.mockResolvedValue(true);
    await act(async () => { page.button('cloudSyncBackupButton')!.click(); });
    expect(page.container.textContent).toContain('cloudSyncDiffNoteCleared');
    expect(page.button('cloudSyncBackupConfirmShrinkage')).toBeDefined();
    expect(state.upload).not.toHaveBeenCalled();
  } finally {
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('discards a pairing confirmation if the source tab disconnects during Drive verification', async () => {
  const page = await mountPairedView(null, false);
  const old = state.fingerprint;
  const verification = Promise.withResolvers<unknown>();
  try {
    state.verify.mockReturnValueOnce(verification.promise);
    await act(async () => { page.button('cloudSyncBindingConfirm')!.click(); });
    state.fingerprint = 'b'.repeat(64);
    await act(async () => { state.onLost.get(1)!(); });
    await act(async () => { verification.resolve({ permissionId: 'drive' }); });
    expect(state.legacySaveScope).not.toHaveBeenCalled();
    expect(state.updateScope).not.toHaveBeenCalled();
    expect(page.button('cloudSyncBindingConfirm')).toBeDefined();
  } finally {
    state.fingerprint = old;
    verification.resolve(undefined);
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

const promptPreview = {
  sections: { prompts: { local: 1, incoming: 1, duplicates: 1, conflicts: 0, added: 0 } },
  diff: { bySection: {}, favoriteContentConflictCount: 0 },
};

it('never sends apply to a replacement port after the pre-apply safety copy commits', async () => {
  const safetyCopy = Promise.withResolvers<{ id: string }>();
  state.save.mockReturnValue(safetyCopy.promise);
  state.request.mockImplementation(async (action: string) => {
    if (action === 'cloud-preview') return promptPreview;
    if (action === 'recovery') return { token: 'preview-1', backup: {} };
    throw new Error('changed');
  });
  const page = await mountPairedView();
  try {
    await act(async () => { page.button('cloudSyncRecoveryPreviewButton')!.click(); });
    await act(async () => { page.button('transferApplyReplace')!.click(); });
    expect(state.save).toHaveBeenCalledOnce();
    await act(async () => { state.onLost.get(1)!(); });
    await act(async () => { safetyCopy.resolve({ id: 'safety' }); });
    expect(state.request).not.toHaveBeenCalledWith('apply');
    expect(state.finalize).toHaveBeenCalledWith('safety', {
      ok: false, needsVerification: false, failureCode: 'changed',
    });
  } finally {
    safetyCopy.resolve({ id: 'cleanup' });
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});

it('records a committed restore on its original scope but does not start settings after rebinding', async () => {
  state.list.mockResolvedValue({
    items: [{ driveFileId: 'f', snapshotId: 'old', sizeBytes: 1200 }],
    branchHeads: [], hasMultipleBranches: false,
  });
  state.download.mockResolvedValue({ envelope: {
    hostOrigin: state.origins[0], accountFingerprint: state.fingerprint,
    backup: {}, snapshotId: 'old', exportedAt: '2026-01-01', settings: { entries: {} },
  } });
  state.settingsPreview.mockResolvedValue({
    quotaOk: true, toSetCount: 1, toRemoveCount: 0, revision: 'reviewed',
  });
  state.request.mockImplementation(async (action: string) => {
    if (action === 'cloud-preview') return promptPreview;
    if (action === 'recovery') return { token: 'copy', backup: {} };
    if (action === 'apply') return null;
    throw new Error('unexpected port request');
  });
  state.save.mockResolvedValue({ id: 'safety' });
  const completion = Promise.withResolvers<void>();
  state.finalize.mockReturnValue(completion.promise);
  const page = await mountPairedView();
  const old = state.fingerprint;
  try {
    await act(async () => { page.button('cloudSyncInspectButton')!.click(); });
    await act(async () => {
      page.container.querySelector<HTMLInputElement>('.gv-cloud-settings-box input')!.click();
    });
    await act(async () => { page.button('transferApplyMerge')!.click(); });
    expect(state.finalize).toHaveBeenCalledWith('safety', { ok: true });
    state.fingerprint = 'b'.repeat(64);
    await act(async () => { state.onLost.get(1)!(); });
    await act(async () => { completion.resolve(); });
    expect(state.applySettings).not.toHaveBeenCalled();
    expect(state.updateScope).toHaveBeenCalledWith(expect.objectContaining({
      cloudScopeKey: `drive|${old}|${state.origins[0]}`,
    }), { lastRestoreAt: expect.any(String) });
    expect(page.button('cloudSyncBindingConfirm')).toBeDefined();
    expect(page.container.textContent).not.toContain('cloudSyncRestoreSuccess');
  } finally {
    state.fingerprint = old;
    completion.resolve();
    await act(async () => { page.root.unmount(); });
    vi.unstubAllGlobals();
  }
});
