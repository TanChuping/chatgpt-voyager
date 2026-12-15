import { describe, expect, it, vi } from "vitest";
import { StorageKeys, StorageKeys as K } from "@/core/types/common";
import { CLOUD_SETTINGS_FORMAT, applyCloudSettingsRestore, exportCloudSettingsSnapshot, previewCloudSettingsRestore, validateCloudSettingsSnapshot, applyCloudSettingsRestore as apply, exportCloudSettingsSnapshot as capture, previewCloudSettingsRestore as preview, measureSyncStorageItemBytes } from "../CloudSettingsBackupService";
import { BACKUPABLE_SYNC_SETTINGS_DEFAULTS, exportBackupableSyncSettings, restoreBackupableSyncSettings } from "../SettingsBackupService";

describe('SettingsBackupService', () => {
  it('exports only backupable sync settings with defaults applied', async () => {
    const storageArea = {
      get: vi.fn().mockResolvedValue({
        ...BACKUPABLE_SYNC_SETTINGS_DEFAULTS,
        [StorageKeys.CHAT_WIDTH]: 88,
        unknownKey: 'ignore-me',
      }),
      set: vi.fn(),
    };

    const payload = await exportBackupableSyncSettings(storageArea);

    expect(storageArea.get).toHaveBeenCalledWith(BACKUPABLE_SYNC_SETTINGS_DEFAULTS);
    expect(payload).toEqual({
      format: 'gpt-voyager.settings.v1',
      exportedAt: expect.any(String),
      version: expect.any(String),
      data: expect.objectContaining({
        [StorageKeys.CHAT_WIDTH]: 88,
        [StorageKeys.VISUAL_WIDTH]: 60,
        [StorageKeys.VISUAL_WIDTH_ENABLED]: false,
        [StorageKeys.CHAT_FONT_SIZE]: 100,
        [StorageKeys.CODE_FONT_SIZE]: 100,
        [StorageKeys.PLAIN_TEXT_INPUT_ENABLED]: false,
      }),
    });
    expect(payload.data).not.toHaveProperty('unknownKey');
  });

  it('round-trips the visual cap separately and rejects pixel values or invalid switches', async () => {
    const settings = { [K.VISUAL_WIDTH]: 48, [K.VISUAL_WIDTH_ENABLED]: true };
    const storageArea = { get: vi.fn().mockResolvedValue(settings), set: vi.fn() };
    const backup = await exportBackupableSyncSettings(storageArea);
    expect(backup.data).toEqual(settings);
    await restoreBackupableSyncSettings(backup.data, storageArea);
    expect(storageArea.set).toHaveBeenCalledWith(settings);
    for (const width of [29, 101, 960, '60', NaN]) {
      const invalid = { [K.VISUAL_WIDTH]: width, [K.VISUAL_WIDTH_ENABLED]: 1 };
      expect(await restoreBackupableSyncSettings(invalid, storageArea)).toEqual({});
    }
    expect(storageArea.set).toHaveBeenCalledTimes(1);
  });

  it('restores only whitelisted settings keys', async () => {
    const storageArea = {
      get: vi.fn(),
      set: vi.fn().mockResolvedValue(undefined),
    };

    const restored = await restoreBackupableSyncSettings(
      {
        [StorageKeys.CHAT_WIDTH]: 92,
        [StorageKeys.PLAIN_TEXT_INPUT_ENABLED]: true,
        unknownKey: 'ignore-me',
      },
      storageArea,
    );

    expect(restored).toEqual({
      [StorageKeys.CHAT_WIDTH]: 92,
      [StorageKeys.PLAIN_TEXT_INPUT_ENABLED]: true,
    });
    expect(storageArea.set).toHaveBeenCalledWith({
      [StorageKeys.CHAT_WIDTH]: 92,
      [StorageKeys.PLAIN_TEXT_INPUT_ENABLED]: true,
    });
  });

  it('skips storage writes for invalid settings payloads', async () => {
    const storageArea = {
      get: vi.fn(),
      set: vi.fn().mockResolvedValue(undefined),
    };

    const restored = await restoreBackupableSyncSettings(null, storageArea);

    expect(restored).toEqual({});
    expect(storageArea.set).not.toHaveBeenCalled();
  });

  it('exports cloud settings preserving key-presence and sync-first/local-fallback semantics', async () => {
    const syncArea = {
      get: vi.fn().mockResolvedValue({
        [StorageKeys.CHAT_WIDTH]: 85,
        [StorageKeys.PROMPT_CUSTOM_WEBSITES]: ['claude.ai', 'www.googleapis.com'],
        privateKey: 'ignored',
      }),
      set: vi.fn(),
    };
    const localArea = {
      get: vi.fn().mockResolvedValue({
        [StorageKeys.LANGUAGE]: 'zh',
        [StorageKeys.PROMPT_THEME]: 'dark',
      }),
      set: vi.fn(),
    };

    const snapshot = await exportCloudSettingsSnapshot({ syncArea, localArea });

    expect(snapshot.format).toBe(CLOUD_SETTINGS_FORMAT);
    expect(snapshot.entries).toEqual({
      [StorageKeys.CHAT_WIDTH]: 85,
      [StorageKeys.PROMPT_CUSTOM_WEBSITES]: ['claude.ai'],
      [StorageKeys.LANGUAGE]: 'zh',
      [StorageKeys.PROMPT_THEME]: 'dark',
    });
    expect(snapshot.entries).not.toHaveProperty(StorageKeys.CHAT_FONT_SIZE);
    expect(snapshot.fallbackKeys).toEqual([StorageKeys.LANGUAGE, StorageKeys.PROMPT_THEME]);
  });

  it('validates per-key ranges/enums and rejects invalid cloud settings payloads', () => {
    expect(() =>
      validateCloudSettingsSnapshot({
        format: CLOUD_SETTINGS_FORMAT,
        exportedAt: '2026-12-01T00:00:00.000Z',
        version: '1.9.7',
        entries: {
          [StorageKeys.CHAT_FONT_SIZE]: 9999,
        },
      }),
    ).toThrow('invalid-settings');

    expect(() =>
      validateCloudSettingsSnapshot({
        format: CLOUD_SETTINGS_FORMAT,
        exportedAt: '2026-12-01T00:00:00.000Z',
        version: '1.9.7',
        entries: {
          [StorageKeys.PROMPT_CUSTOM_WEBSITES]: ['googleapis.com'],
        },
      }),
    ).toThrow('invalid-settings');
  });

  it('skips custom font selection when target device has no local custom font data', async () => {
    const syncStore: Record<string, unknown> = {
      [StorageKeys.CHAT_WIDTH]: 70,
    };
    const syncArea = {
      get: vi.fn().mockImplementation(async () => ({ ...syncStore })),
      set: vi.fn().mockImplementation(async (items: Record<string, unknown>) => {
        Object.assign(syncStore, items);
      }),
      remove: vi.fn(),
    };
    const localArea = {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn(),
    };

    const snapshot = validateCloudSettingsSnapshot({
      format: CLOUD_SETTINGS_FORMAT,
      exportedAt: '2026-12-01T00:00:00.000Z',
      version: '1.9.7',
      entries: {
        [StorageKeys.CHAT_WIDTH]: 90,
        [StorageKeys.CHAT_FONT_FAMILY_ENABLED]: true,
        [StorageKeys.CHAT_FONT_FAMILY]: 'custom',
        [StorageKeys.CHAT_CUSTOM_FONT_NAME]: 'JetBrains Mono',
        [StorageKeys.CHAT_CUSTOM_FONT_FORMAT]: 'woff2',
      },
    });

    const preview = await previewCloudSettingsRestore(snapshot, 'merge', { syncArea, localArea });
    expect(preview.skippedCustomFont).toBe(true);
    expect(preview.toSetCount).toBe(1);

    const applied = await applyCloudSettingsRestore(snapshot, 'merge', { syncArea, localArea });
    expect(applied.status).toBe('applied');
    expect(applied.skippedCustomFont).toBe(true);
    expect(syncStore).toEqual({
      [StorageKeys.CHAT_WIDTH]: 90,
    });
  });

  it('blocks writes on chrome.storage.sync quota overflow and supports local fallback on sync error', async () => {
    const bigExisting = Object.fromEntries(
      Array.from({ length: 14 }, (_, idx) => [`existingLargeKey_${idx}`, 'x'.repeat(7500)]),
    );
    const syncAreaQuota = {
      get: vi.fn().mockResolvedValue(bigExisting),
      set: vi.fn(),
    };
    const snapshot = validateCloudSettingsSnapshot({
      format: CLOUD_SETTINGS_FORMAT,
      exportedAt: '2026-12-01T00:00:00.000Z',
      version: '1.9.7',
      entries: {
        [StorageKeys.LANGUAGE]: 'ja',
        [StorageKeys.CHAT_WIDTH]: 80,
      },
    });

    const quotaRes = await applyCloudSettingsRestore(snapshot, 'merge', {
      syncArea: syncAreaQuota,
      localArea: null,
    });
    expect(quotaRes.status).toBe('quota-exceeded');
    expect(quotaRes.quotaReason).toBe('total-bytes');
    expect(syncAreaQuota.set).not.toHaveBeenCalled();

    const failingSyncArea = {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockRejectedValue(new Error('Sync disabled by policy')),
    };
    const localFallbackStore: Record<string, unknown> = {};
    const localArea = {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockImplementation(async (items: Record<string, unknown>) => {
        Object.assign(localFallbackStore, items);
      }),
    };

    const fallbackRes = await applyCloudSettingsRestore(snapshot, 'merge', {
      syncArea: failingSyncArea,
      localArea,
    });
    expect(fallbackRes.status).toBe('partial-fallback');
    expect(fallbackRes.fallbackWrittenKeys).toEqual([StorageKeys.LANGUAGE]);
    expect(localFallbackStore).toEqual({ [StorageKeys.LANGUAGE]: 'ja' });
  });
});

function area(initial: Record<string, unknown> = {}) {
  const values = { ...initial };
  return {
    values,
    get: vi.fn(async (query: unknown) => {
      if (query === null) return { ...values };
      const keys = Array.isArray(query) ? query : [query];
      return Object.fromEntries(keys.flatMap(k => typeof k === 'string' && Object.hasOwn(values, k) ? [[k, values[k]]] : []));
    }),
    set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(values, items); }),
    remove: vi.fn(async (items: string | string[]) => { for (const key of [items].flat()) delete values[key]; }),
  };
}
function snapshot(entries: Record<string, unknown>) {
  return validateCloudSettingsSnapshot({ format: CLOUD_SETTINGS_FORMAT, version: '1.9.7', exportedAt: '2026-12-01T00:00:00Z', entries });
}

describe('cloud settings release invariants', () => {
  it('does not publish an unreadable sync area as an authoritative empty snapshot', async () => {
    const syncArea = area({ [K.CHAT_WIDTH]: 91 });
    syncArea.get.mockRejectedValueOnce(new Error('unavailable'));
    await expect(capture({ syncArea, localArea: area() })).rejects.toThrow();
  });
  it('does not publish a missing fallback read as the absence of an effective setting', async () => {
    const localArea = area({ [K.LANGUAGE]: 'ja' });
    localArea.get.mockRejectedValueOnce(new Error('unavailable'));
    await expect(capture({ syncArea: area(), localArea })).rejects.toThrow();
  });
  it('does not run replace based on an unreadable current state', async () => {
    const syncArea = area({ [K.CHAT_WIDTH]: 72 });
    syncArea.get.mockRejectedValueOnce(new Error('unavailable'));
    const res = await apply(snapshot({ [K.LANGUAGE]: 'ru' }), 'replace', { syncArea, localArea: area() });
    expect(res.status).toBe('failed');
    expect(syncArea.values).toEqual({ [K.CHAT_WIDTH]: 72 });
  });
  it('leaves old keys intact if the incoming sync write is rate-limited', async () => {
    const syncArea = area({ [K.CHAT_WIDTH]: 72 });
    syncArea.set.mockRejectedValueOnce(new Error('MAX_WRITE_OPERATIONS_PER_MINUTE'));
    const res = await apply(snapshot({ [K.CODE_FONT_SIZE]: 103 }), 'replace', { syncArea, localArea: area() });
    expect(res.status).toBe('failed');
    expect(syncArea.values).toEqual({ [K.CHAT_WIDTH]: 72 });
  });
  it('reports a local fallback removal failure, preserving the effective old language', async () => {
    const localArea = area({ [K.LANGUAGE]: 'zh' });
    localArea.remove.mockRejectedValueOnce(new Error('unavailable'));
    const res = await apply(snapshot({}), 'replace', { syncArea: area(), localArea });
    expect(res.status).toBe('failed');
    expect(localArea.values[K.LANGUAGE]).toBe('zh');
  });
  it('shows local-only language removal in the preview and does not fabricate a no-op removal', async () => {
    const localArea = area({ [K.LANGUAGE]: 'zh' });
    const opts = { syncArea: area(), localArea };
    expect((await preview(snapshot({}), 'replace', opts)).toRemoveCount).toBe(1);
    expect((await apply(snapshot({}), 'replace', opts)).removedCount).toBe(1);
    expect((await apply(snapshot({}), 'replace', opts)).status).toBe('noop');
  });
  it('binds authorization to concrete preimages even when removal counts stay equal', async () => {
    const syncArea = area({ [K.CHAT_WIDTH]: 72 });
    const opts = { syncArea, localArea: area() };
    const incoming = snapshot({});
    const reviewed = await preview(incoming, 'replace', opts);
    delete syncArea.values[K.CHAT_WIDTH];
    syncArea.values[K.CODE_FONT_SIZE] = 110;
    expect((await preview(incoming, 'replace', opts)).toRemoveCount).toBe(reviewed.toRemoveCount);
    const res = await apply(incoming, 'replace', { ...opts, expectedRevision: reviewed.revision });
    expect(res.status).toBe('failed');
    expect(syncArea.values).toEqual({ [K.CODE_FONT_SIZE]: 110 });
  });
  it('ignores a simultaneous edit to an unrelated, unselected merge key', async () => {
    const syncArea = area({ [K.CHAT_WIDTH]: 72 });
    const opts = { syncArea, localArea: area() };
    const incoming = snapshot({ [K.CHAT_WIDTH]: 80 });
    const reviewed = await preview(incoming, 'merge', opts);
    syncArea.values[K.CODE_FONT_SIZE] = 110;
    const res = await apply(incoming, 'merge', { ...opts, expectedRevision: reviewed.revision });
    expect(res.status).toBe('applied');
    expect(syncArea.values).toEqual({ [K.CHAT_WIDTH]: 80, [K.CODE_FONT_SIZE]: 110 });
  });
});

it('compensates a successful sync write when its subsequent deletion fails', async () => {
  const syncArea = area({ [K.CHAT_WIDTH]: 72, [K.TIMELINE_ENABLED]: true });
  syncArea.remove.mockRejectedValueOnce(new Error('rate limit'));
  const r = await apply(snapshot({ [K.CHAT_WIDTH]: 85, [K.CODE_FONT_SIZE]: 110 }), 'replace', { syncArea, localArea: area() });
  expect(r.status).toBe('failed');
  expect(r.writtenCount).toBe(0);
  expect(syncArea.values).toEqual({ [K.CHAT_WIDTH]: 72, [K.TIMELINE_ENABLED]: true });
});

it('preserves a concurrent edit observed during compensation and labels it for verification', async () => {
  const syncArea = area({ [K.CHAT_WIDTH]: 72, [K.TIMELINE_ENABLED]: true });
  syncArea.remove.mockImplementationOnce(async () => {
    syncArea.values[K.CHAT_WIDTH] = 90;
    throw new Error('write rejected');
  });
  const r = await apply(snapshot({ [K.CHAT_WIDTH]: 85 }), 'replace', { syncArea, localArea: area() });
  expect(r.status).toBe('failed');
  expect(r.error).toContain('verify');
  expect(syncArea.values).toEqual({ [K.CHAT_WIDTH]: 90, [K.TIMELINE_ENABLED]: true });
});

describe('cloud settings v1 and v2 provenance', () => {
  const panel = { [K.PROMPT_PANEL_LOCKED]: true, [K.PROMPT_PANEL_POSITION]: { left: 18, top: 38 },
    [K.PROMPT_TRIGGER_POSITION]: { right: 12, bottom: 24 } };

  it('passes local-layout data through real envelope encode, checksums, decode and apply', async () => {
    const { encodeCloudBackupEnvelope, decodeAndValidateCloudBackupBytes } = await import('@/pages/options/cloudEnvelope');
    const { LOCAL_BACKUP_FORMAT } = await import('@/features/localTransfer/model');
    const settings = await capture({ syncArea: area({ [K.PROMPT_PANEL_LOCKED]: false }), localArea: area(panel) });
    expect(settings.format).toBe('gpt-voyager.cloud-settings.v2');
    expect(settings.entries).toEqual(panel);
    const fingerprint = 'a'.repeat(64);
    const params = {
      accountFingerprint: fingerprint, snapshotId: 'snapshot', operationId: 'operation',
      parentSnapshotId: null, deviceId: 'device', hostOrigin: 'https://chatgpt.com' as const,
      drivePermissionId: 'id', backup: {
        format: LOCAL_BACKUP_FORMAT, exportedAt: settings.exportedAt, accountFingerprint: fingerprint,
        sections: {
          folders: { folders: [], folderContents: {} }, favorites: { shared: { messages: {} }, legacy: {} },
          textPins: {}, highlights: {}, prompts: [],
        },
      },
    };
    for (const fmt of ['gpt-voyager.cloud-settings.v1', CLOUD_SETTINGS_FORMAT] as const) {
      const encoded = await encodeCloudBackupEnvelope({ ...params, settings: { ...settings, format: fmt } });
      const { envelope } = await decodeAndValidateCloudBackupBytes(encoded.bytes, { expectedFileSha256: encoded.fileSha256 });
      expect(envelope.contentSha256).toBe(encoded.contentSha256);
      expect(envelope.settings.format).toBe(fmt);
      expect(envelope.sectionSummary.settings.presentKeys).toBe(3);
      const syncArea = area({ [K.PROMPT_PANEL_LOCKED]: false });
      const localArea = area();
      await apply(envelope.settings, 'replace', { syncArea, localArea });
      expect(syncArea.values).toEqual({ [K.PROMPT_PANEL_LOCKED]: false });
      expect(localArea.values).toEqual(fmt === CLOUD_SETTINGS_FORMAT ? panel : {});
    }
  });

  it.each([{}, { [K.LANGUAGE]: 'ja' }])('never clears missing v1 keys even in replace mode', async entries => {
    const legacy = { ...snapshot(entries), format: 'gpt-voyager.cloud-settings.v1' as const };
    const syncArea = area({ [K.CODE_FONT_SIZE]: 110 });
    const localArea = area({ [K.PROMPT_PANEL_LOCKED]: true, [K.PROMPT_VIEW_MODE]: 'compact' });
    expect((await preview(legacy, 'replace', { syncArea, localArea })).toRemoveCount).toBe(0);
    await apply(legacy, 'replace', { syncArea, localArea });
    expect(syncArea.values[K.CODE_FONT_SIZE]).toBe(110);
    expect(localArea.values).toEqual({ [K.PROMPT_PANEL_LOCKED]: true, [K.PROMPT_VIEW_MODE]: 'compact' });
  });

  it('clears only the actual local layout key when complete v2 attests it is missing', async () => {
    const localArea = area({ [K.PROMPT_PANEL_LOCKED]: true, unrelated: 5 });
    const syncArea = area({ [K.PROMPT_PANEL_LOCKED]: false });
    expect((await apply(snapshot({}), 'replace', { syncArea, localArea })).removedCount).toBe(1);
    expect(localArea.values).toEqual({ unrelated: 5 });
    expect(syncArea.values[K.PROMPT_PANEL_LOCKED]).toBe(false);
  });

  it('retains the current product keyboard Space binding, legacy sidebar percent, and 201 legal short hosts', async () => {
    const { BACKUPABLE_SYNC_SETTINGS_DEFAULTS } = await import('../SettingsBackupService');
    const shortcuts = structuredClone(BACKUPABLE_SYNC_SETTINGS_DEFAULTS[K.TIMELINE_SHORTCUTS]) as { shortcuts: { previous: { key: string } } };
    shortcuts.shortcuts.previous.key = ' ';
    const entries = {
      [K.SIDEBAR_WIDTH]: 25, [K.TIMELINE_SHORTCUTS]: shortcuts,
      [K.PROMPT_CUSTOM_WEBSITES]: Array.from({ length: 201 }, (_, i) => `user${i}.example`),
    };
    const actual = await capture({ syncArea: area(entries), localArea: area() });
    expect(actual.entries).toEqual(entries);
  });
});

it('restores explicit automatic language without a target local shadow only for complete replace', async () => {
  const incoming = await capture({ syncArea: area({ [K.LANGUAGE]: null }), localArea: area() });
  expect(incoming.entries).toEqual({ [K.LANGUAGE]: null });
  const syncArea = area({ [K.LANGUAGE]: null });
  const localArea = area({ [K.LANGUAGE]: 'ja' });
  const opts = { syncArea, localArea };
  await apply(incoming, 'merge', opts);
  expect(localArea.values[K.LANGUAGE]).toBe('ja');
  await apply({ ...incoming, format: 'gpt-voyager.cloud-settings.v1' }, 'replace', opts);
  expect(localArea.values[K.LANGUAGE]).toBe('ja');
  const reviewed = await preview(incoming, 'replace', opts);
  expect(reviewed.toRemoveCount).toBe(1);
  expect((await apply(incoming, 'replace', { ...opts, expectedRevision: reviewed.revision })).removedCount).toBe(1);
  expect(localArea.values).toEqual({});
  expect(syncArea.values).toEqual({ [K.LANGUAGE]: null });
});

it('does not relabel or enable a different local custom font under the name of the source font', async () => {
  const syncArea = area({ [K.CHAT_CUSTOM_FONT_NAME]: 'B', [K.CHAT_CUSTOM_FONT_FORMAT]: 'ttf', [K.CHAT_FONT_FAMILY]: 'custom', [K.CHAT_FONT_FAMILY_ENABLED]: false });
  const localArea = area({ [K.CHAT_CUSTOM_FONT_DATA]: 'data:font/ttf;base64,QQ==' });
  const old = { ...syncArea.values };
  const doc = snapshot({ [K.CHAT_CUSTOM_FONT_NAME]: 'A', [K.CHAT_CUSTOM_FONT_FORMAT]: 'woff2', [K.CHAT_FONT_FAMILY]: 'custom', [K.CHAT_FONT_FAMILY_ENABLED]: true });
  const result = await apply(doc, 'replace', { syncArea, localArea });
  expect(result.skippedCustomFont).toBe(true);
  expect(syncArea.values).toEqual(old);
  expect(localArea.values[K.CHAT_CUSTOM_FONT_DATA]).toBe('data:font/ttf;base64,QQ==');
});

it('accepts a legacy bare-base64 local font when source and target metadata already match', async () => {
  const meta = { [K.CHAT_CUSTOM_FONT_NAME]: 'A', [K.CHAT_CUSTOM_FONT_FORMAT]: 'woff2' };
  const syncArea = area(meta), localArea = area({ [K.CHAT_CUSTOM_FONT_DATA]: 'QQ==' });
  const doc = snapshot({ ...meta, [K.CHAT_FONT_FAMILY]: 'custom', [K.CHAT_FONT_FAMILY_ENABLED]: true });
  const result = await apply(doc, 'merge', { syncArea, localArea });
  expect(result.skippedCustomFont).toBe(false);
  expect(syncArea.values[K.CHAT_FONT_FAMILY]).toBe('custom');
});

it('cancels a reviewed settings restore if its target changes while planning', async () => {
  const syncArea = area({ [K.CHAT_WIDTH]: 72 });
  const gate = Promise.withResolvers<Record<string, unknown>>();
  syncArea.get.mockReturnValueOnce(gate.promise);
  let current = true;
  const result = apply(snapshot({ [K.CHAT_WIDTH]: 88 }), 'merge', {
    syncArea, localArea: area(), targetIsCurrent: () => current,
  });
  current = false;
  gate.resolve({ [K.CHAT_WIDTH]: 72 });
  expect(await result).toMatchObject({ status: 'failed', error: 'changed' });
  expect(syncArea.set).not.toHaveBeenCalled();
});

it('preserves existing sync keys if the target changes before the removal batch', async () => {
  const syncArea = area({ [K.CHAT_WIDTH]: 72, [K.TIMELINE_ENABLED]: true });
  let current = true;
  syncArea.set.mockImplementationOnce(async (values) => {
    Object.assign(syncArea.values, values);
    current = false;
  });
  const result = await apply(snapshot({ [K.CHAT_WIDTH]: 88 }), 'replace', {
    syncArea, localArea: area(), targetIsCurrent: () => current,
  });
  expect(result).toMatchObject({ status: 'failed', error: 'settings-rolled-back' });
  expect(syncArea.remove).not.toHaveBeenCalled();
  expect(syncArea.values).toEqual({ [K.CHAT_WIDTH]: 72, [K.TIMELINE_ENABLED]: true });
});

const incoming = (entries: Record<string, unknown>) => ({
  format: CLOUD_SETTINGS_FORMAT, exportedAt: '2026-12-01T10:00:00Z', version: '1.9.7', entries,
});

describe('Chrome sync size and item boundaries', () => {
  it.each([8191, 8192, 8193])('measures a legal-domain list of exactly %i UTF-8 bytes including its key', async size => {
    const sites = Array.from({ length: 39 }, (_, i) => `u${i}.${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.example`);
    while (measureSyncStorageItemBytes(K.PROMPT_CUSTOM_WEBSITES, sites) < size - 150) sites.push(`u${sites.length}.${'x'.repeat(50)}.example`);
    let left = size - measureSyncStorageItemBytes(K.PROMPT_CUSTOM_WEBSITES, sites) - 3;
    const c = [];
    while (left > 63) { c.push('d'.repeat(50)); left -= 51; }
    c.push('e'.repeat(left)); sites.push(c.join('.'));
    expect(measureSyncStorageItemBytes(K.PROMPT_CUSTOM_WEBSITES, sites)).toBe(size);
    const syncArea = area({});
    const quotaPreview = await preview(incoming({ [K.PROMPT_CUSTOM_WEBSITES]: sites }), 'merge', { syncArea, localArea: area({}) });
    expect(quotaPreview.quotaOk).toBe(size <= 8192);
    if (size > 8192) {
      expect(quotaPreview.quotaReason).toBe('item-bytes');
      expect((await apply(incoming({ [K.PROMPT_CUSTOM_WEBSITES]: sites }), 'merge', { syncArea, localArea: area({}) })).status).toBe('quota-exceeded');
      expect(syncArea.set).not.toHaveBeenCalled();
    }
  });
  it.each([511, 512, 513])('includes all unrelated sync items at projected count %i', async count => {
    const existing = Object.fromEntries(Array.from({ length: count - 1 }, (_, i) => [`private${i}`, false]));
    const result = await preview(incoming({ [K.CHAT_WIDTH]: 91 }), 'merge', { syncArea: area(existing), localArea: area({}) });
    expect(result.projectedItemCount).toBe(count);
    expect(result.quotaOk).toBe(count <= 512);
    if (count > 512) expect(result.quotaReason).toBe('max-items');
  });
  it.each([102399, 102400, 102401])('measures UTF-8 unrelated keys and values at projected total %i', async total => {
    const existing: Record<string, unknown> = {};
    for (let i = 0; i < 13; i++) existing[`机器${i}`] = 'x'.repeat(7500);
    const current = Object.entries(existing).reduce((n,[k,v])=>n+new TextEncoder().encode(k+JSON.stringify(v)).length,0);
    const fillKey = 'fill';
    existing[fillKey] = 'a'.repeat(total - current - measureSyncStorageItemBytes(K.CHAT_WIDTH, 91) - fillKey.length - 2);
    const result = await preview(incoming({ [K.CHAT_WIDTH]: 91 }), 'merge', { syncArea: area(existing), localArea: area({}) });
    expect(result.projectedTotalBytes).toBe(total);
    expect(result.quotaOk).toBe(total <= 102400);
    if (total > 102400) expect(result.quotaReason).toBe('total-bytes');
  });
});
