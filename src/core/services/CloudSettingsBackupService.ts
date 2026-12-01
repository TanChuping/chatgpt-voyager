import { StorageKeys } from '@/core/types/common';
import { EXTENSION_VERSION } from '@/core/utils/version';
import {
  isReservedExtensionApiDomain,
  normalizeCustomWebsiteDomain,
} from '@/pages/background/customWebsiteDomains';
import {
  BACKUPABLE_SYNC_SETTINGS_KEYS,
  type StorageAreaLike,
  getStorageArea,
  isPlainObject,
  isValidBackupableSettingValue,
} from './SettingsBackupService';

const LEGACY_CLOUD_SETTINGS_FORMAT = 'gpt-voyager.cloud-settings.v1' as const;
export const CLOUD_SETTINGS_FORMAT = 'gpt-voyager.cloud-settings.v2' as const;

// These keys belong to the existing Prompt Manager's storage.local adapter.
// A v1 snapshot read sync for them and cannot attest they were absent.
const LOCAL_LAYOUT_KEYS: ReadonlySet<string> = new Set([
  StorageKeys.PROMPT_PANEL_LOCKED, StorageKeys.PROMPT_PANEL_POSITION, StorageKeys.PROMPT_TRIGGER_POSITION,
]);
export const SYNC_STORAGE_QUOTA_BYTES = 102_400;
export const SYNC_STORAGE_QUOTA_BYTES_PER_ITEM = 8_192;
export const SYNC_STORAGE_MAX_ITEMS = 512;

export const FALLBACK_CAPABLE_SETTING_KEYS = [
  StorageKeys.LANGUAGE,
  StorageKeys.PROMPT_THEME,
  StorageKeys.PROMPT_VIEW_MODE,
] as const;

export type FallbackCapableSettingKey = (typeof FALLBACK_CAPABLE_SETTING_KEYS)[number];

const CUSTOM_FONT_SETTING_KEYS = [
  StorageKeys.CHAT_FONT_FAMILY,
  StorageKeys.CHAT_CUSTOM_FONT_NAME,
  StorageKeys.CHAT_CUSTOM_FONT_FORMAT,
  StorageKeys.CHAT_FONT_FAMILY_ENABLED,
] as const;

function canonicalSettingJson(value: unknown): string {
  return (
    JSON.stringify(value, (_k, entry: unknown) => {
      if (!isPlainObject(entry)) return entry;
      return Object.fromEntries(
        Object.keys(entry)
          .sort()
          .map((key) => [key, entry[key]]),
      );
    }) ?? ''
  );
}

export function measureSyncStorageItemBytes(key: string, value: unknown): number {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return 0;
  return new TextEncoder().encode(key + serialized).byteLength;
}

function getLocalStorageArea(localArea?: StorageAreaLike): StorageAreaLike | null {
  if (localArea) return localArea;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage.local;
  return null;
}

export interface CloudSettingsSnapshot {
  format: typeof CLOUD_SETTINGS_FORMAT | typeof LEGACY_CLOUD_SETTINGS_FORMAT;
  exportedAt: string;
  version: string;
  /** Only keys actually present in storage at export time (no synthesized defaults). */
  entries: Record<string, unknown>;
  /** Subset of FALLBACK_CAPABLE_SETTING_KEYS sourced from storage.local because sync lacked them. */
  fallbackKeys?: FallbackCapableSettingKey[];
}

export interface CloudSettingsDiffPreview {
  /** Canonical before-image of the selected settings, kept only in the open workbench. */
  revision: string;
  incomingPresentCount: number;
  toSetCount: number;
  toRemoveCount: number;
  unchangedCount: number;
  skippedCustomFont: boolean;
  projectedTotalBytes: number;
  projectedItemCount: number;
  oversizedKeys: string[];
  quotaOk: boolean;
  quotaReason?: 'item-bytes' | 'total-bytes' | 'max-items';
}

export interface CloudSettingsRestoreResult {
  status: 'applied' | 'noop' | 'quota-exceeded' | 'partial-fallback' | 'failed';
  writtenCount: number;
  removedCount: number;
  fallbackWrittenKeys: FallbackCapableSettingKey[];
  skippedCustomFont: boolean;
  quotaReason?: 'item-bytes' | 'total-bytes' | 'max-items';
  error?: string;
}

function sanitizeExportedSettingValue(key: string, rawValue: unknown): { ok: true; value: unknown } | { ok: false } {
  if (key === StorageKeys.PROMPT_CUSTOM_WEBSITES && Array.isArray(rawValue)) {
    const cleaned = Array.from(
      new Set(
        rawValue
          .map((item) => normalizeCustomWebsiteDomain(item))
          .filter((domain): domain is string => !!domain && !isReservedExtensionApiDomain(domain)),
      ),
    );
    return isValidBackupableSettingValue(key, cleaned) ? { ok: true, value: cleaned } : { ok: false };
  }
  if (!isValidBackupableSettingValue(key, rawValue)) return { ok: false };
  return { ok: true, value: structuredClone(rawValue) };
}

export async function exportCloudSettingsSnapshot(options: {
  syncArea?: StorageAreaLike;
  localArea?: StorageAreaLike | null;
} = {}): Promise<CloudSettingsSnapshot> {
  const syncArea = getStorageArea(options.syncArea);
  const localArea = options.localArea === undefined ? getLocalStorageArea() : options.localArea;

  if (!localArea) throw new Error('read');
  let syncStored: Record<string, unknown>;
  try {
    syncStored = await syncArea.get(BACKUPABLE_SYNC_SETTINGS_KEYS.filter((key) => !LOCAL_LAYOUT_KEYS.has(key)));
  } catch {
    // Missing and unreadable have different meanings in a replace snapshot.
    throw new Error('read');
  }

  const entries: Record<string, unknown> = {};
  const fallbackKeys: FallbackCapableSettingKey[] = [];
  const save = (key: string, value: unknown) => {
    const sanitized = sanitizeExportedSettingValue(key, value);
    if (!sanitized.ok) throw new Error('read');
    entries[key] = sanitized.value;
  };
  for (const key of BACKUPABLE_SYNC_SETTINGS_KEYS) {
    if (!LOCAL_LAYOUT_KEYS.has(key) && Object.hasOwn(syncStored, key) && syncStored[key] !== undefined) {
      save(key, syncStored[key]);
    }
  }
  // An explicit null in old settings archives selects automatic language or theme.
  // Live readers consult local when sync holds no concrete language/theme.
  const missingFallbackKeys = FALLBACK_CAPABLE_SETTING_KEYS.filter((key) => entries[key] == null);
  let localStored: Record<string, unknown>;
  try {
    localStored = await localArea.get([...LOCAL_LAYOUT_KEYS, ...missingFallbackKeys]);
  } catch {
    throw new Error('read');
  }
  for (const key of LOCAL_LAYOUT_KEYS) {
    if (Object.hasOwn(localStored, key) && localStored[key] !== undefined) save(key, localStored[key]);
  }
  for (const key of missingFallbackKeys) {
    if (Object.hasOwn(localStored, key) && localStored[key] !== undefined) {
      save(key, localStored[key]);
      fallbackKeys.push(key);
    }
  }

  return {
    format: CLOUD_SETTINGS_FORMAT,
    exportedAt: new Date().toISOString(),
    version: EXTENSION_VERSION,
    entries,
    ...(fallbackKeys.length > 0 ? { fallbackKeys } : {}),
  };
}

export function validateCloudSettingsSnapshot(input: unknown): CloudSettingsSnapshot {
  if (
    !isPlainObject(input) ||
    (input.format !== CLOUD_SETTINGS_FORMAT && input.format !== LEGACY_CLOUD_SETTINGS_FORMAT) ||
    typeof input.exportedAt !== 'string' ||
    !Number.isFinite(Date.parse(input.exportedAt)) ||
    typeof input.version !== 'string' ||
    !input.version.trim() ||
    !isPlainObject(input.entries)
  ) {
    throw new Error('invalid-settings');
  }

  for (const [key, value] of Object.entries(input.entries)) {
    if (!isValidBackupableSettingValue(key, value)) {
      throw new Error('invalid-settings');
    }
  }

  if (input.fallbackKeys !== undefined) {
    if (
      !Array.isArray(input.fallbackKeys) ||
      new Set(input.fallbackKeys).size !== input.fallbackKeys.length ||
      input.fallbackKeys.some(
        (key) =>
          !(FALLBACK_CAPABLE_SETTING_KEYS as readonly string[]).includes(String(key)) ||
          !Object.prototype.hasOwnProperty.call(input.entries, String(key)),
      )
    ) {
      throw new Error('invalid-settings');
    }
  }

  return structuredClone(input) as unknown as CloudSettingsSnapshot;
}

function hasUsableLocalCustomFontData(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const payload = value.replace(/^data:font\/(?:woff2|woff|ttf|otf);base64,/, '');
  return /^[A-Za-z0-9+/]+={0,2}$/.test(payload);
}

interface ComputedSettingsPlan {
  preview: CloudSettingsDiffPreview;
  toSet: Record<string, unknown>;
  toRemove: string[];
  localToSet: Record<string, unknown>;
  currentSync: Record<string, unknown>;
  currentLocal: Record<string, unknown>;
  localRemovals: string[];
}

async function computeSettingsRestorePlan(
  snapshot: CloudSettingsSnapshot,
  mode: 'merge' | 'replace',
  options: {
    syncArea?: StorageAreaLike;
    localArea?: StorageAreaLike | null;
  } = {},
): Promise<ComputedSettingsPlan> {
  const validated = validateCloudSettingsSnapshot(snapshot);
  const syncArea = getStorageArea(options.syncArea);
  const localArea = options.localArea === undefined ? getLocalStorageArea() : options.localArea;

  let currentSync: Record<string, unknown>;
  let currentLocal: Record<string, unknown>;
  try {
    currentSync = await syncArea.get(null);
    if (!localArea && validated.format === CLOUD_SETTINGS_FORMAT &&
        (mode === 'replace' || Object.keys(validated.entries).some((key) => LOCAL_LAYOUT_KEYS.has(key)))) {
      throw new Error('read');
    }
    currentLocal = localArea ? await localArea.get([...FALLBACK_CAPABLE_SETTING_KEYS, ...LOCAL_LAYOUT_KEYS]) : {};
  } catch {
    throw new Error('read');
  }

  const incomingEntries = { ...validated.entries };
  const coverageKnown = validated.format === CLOUD_SETTINGS_FORMAT;
  if (!coverageKnown) for (const key of LOCAL_LAYOUT_KEYS) delete incomingEntries[key];
  const incomingWantsCustomFont =
    incomingEntries[StorageKeys.CHAT_FONT_FAMILY] === 'custom' ||
    (typeof incomingEntries[StorageKeys.CHAT_CUSTOM_FONT_NAME] === 'string' &&
      incomingEntries[StorageKeys.CHAT_CUSTOM_FONT_NAME] !== '') ||
    (typeof incomingEntries[StorageKeys.CHAT_CUSTOM_FONT_FORMAT] === 'string' &&
      incomingEntries[StorageKeys.CHAT_CUSTOM_FONT_FORMAT] !== '');

  let hasLocalCustomFont = false;
  if (localArea && incomingWantsCustomFont) {
    const localFont = await localArea.get(StorageKeys.CHAT_CUSTOM_FONT_DATA);
    hasLocalCustomFont = hasUsableLocalCustomFontData(localFont[StorageKeys.CHAT_CUSTOM_FONT_DATA]);
  }
  // The bytes are owned by this device. Never relabel a different local file
  // with the source machine's name/format, even when both machines use "custom".
  const localName = currentSync[StorageKeys.CHAT_CUSTOM_FONT_NAME];
  const localFormat = currentSync[StorageKeys.CHAT_CUSTOM_FONT_FORMAT];
  const matchesMetadata = hasLocalCustomFont && typeof localName === 'string' && !!localName &&
    typeof localFormat === 'string' && !!localFormat &&
    localName === incomingEntries[StorageKeys.CHAT_CUSTOM_FONT_NAME] &&
    localFormat === incomingEntries[StorageKeys.CHAT_CUSTOM_FONT_FORMAT];
  const skippedCustomFont = incomingWantsCustomFont && !matchesMetadata;
  if (skippedCustomFont) {
    delete incomingEntries[StorageKeys.CHAT_CUSTOM_FONT_NAME];
    delete incomingEntries[StorageKeys.CHAT_CUSTOM_FONT_FORMAT];
    if (incomingEntries[StorageKeys.CHAT_FONT_FAMILY] === 'custom') {
      delete incomingEntries[StorageKeys.CHAT_FONT_FAMILY];
      delete incomingEntries[StorageKeys.CHAT_FONT_FAMILY_ENABLED];
    }
  }

  const toSet: Record<string, unknown> = {};
  const localToSet: Record<string, unknown> = {};
  let unchangedCount = 0;
  for (const [key, nextVal] of Object.entries(incomingEntries)) {
    const area = LOCAL_LAYOUT_KEYS.has(key) ? currentLocal : currentSync;
    const hasCurrent = Object.hasOwn(area, key);
    if (hasCurrent && canonicalSettingJson(area[key]) === canonicalSettingJson(nextVal)) {
      unchangedCount += 1;
      continue;
    }
    if (LOCAL_LAYOUT_KEYS.has(key)) localToSet[key] = nextVal;
    else toSet[key] = nextVal;
  }

  const toRemove: string[] = [];
  const localRemovals: string[] = [];
  if (mode === 'replace' && coverageKnown) {
    const skippedFontKeySet = new Set<string>(skippedCustomFont ? CUSTOM_FONT_SETTING_KEYS : []);
    for (const key of BACKUPABLE_SYNC_SETTINGS_KEYS) {
      if (skippedFontKeySet.has(key)) continue;
      const present = Object.hasOwn(validated.entries, key);
      if (!present && !LOCAL_LAYOUT_KEYS.has(key) && Object.hasOwn(currentSync, key)) {
        toRemove.push(key);
      }
      const fallbackKey = (FALLBACK_CAPABLE_SETTING_KEYS as readonly string[]).includes(key);
      // A stored null means automatic language/theme. The runtime skips null
      // in sync and reads local. A previous local override must not shadow it.
      const clearLocal = (LOCAL_LAYOUT_KEYS.has(key) && !present) ||
        (fallbackKey && (!present || validated.entries[key] === null));
      if (clearLocal && Object.hasOwn(currentLocal, key)) localRemovals.push(key);
    }
  }

  const simulatedSync: Record<string, unknown> = { ...currentSync };
  for (const key of toRemove) delete simulatedSync[key];
  Object.assign(simulatedSync, toSet);

  const oversizedKeys: string[] = [];
  for (const [key, value] of Object.entries(toSet)) {
    if (measureSyncStorageItemBytes(key, value) > SYNC_STORAGE_QUOTA_BYTES_PER_ITEM) {
      oversizedKeys.push(key);
    }
  }

  let projectedTotalBytes = 0;
  const simulatedEntries = Object.entries(simulatedSync).filter(([, value]) => value !== undefined);
  for (const [key, value] of simulatedEntries) {
    projectedTotalBytes += measureSyncStorageItemBytes(key, value);
  }
  const projectedItemCount = simulatedEntries.length;

  let quotaReason: CloudSettingsDiffPreview['quotaReason'];
  if (oversizedKeys.length > 0) {
    quotaReason = 'item-bytes';
  } else if (projectedItemCount > SYNC_STORAGE_MAX_ITEMS) {
    quotaReason = 'max-items';
  } else if (projectedTotalBytes > SYNC_STORAGE_QUOTA_BYTES) {
    quotaReason = 'total-bytes';
  }

  const reviewedKeys = mode === 'replace' && coverageKnown ? BACKUPABLE_SYNC_SETTINGS_KEYS : Object.keys(incomingEntries);
  const scope = (values: Record<string, unknown>) => Object.fromEntries(
    reviewedKeys.filter((key) => Object.hasOwn(values, key)).map((key) => [key, values[key]]),
  );
  const revision = canonicalSettingJson({
    sync: scope(currentSync), local: scope(currentLocal), skippedCustomFont,
    // These can change independently of the stored values (e.g. custom font availability).
    toSet, localToSet, toRemove, localRemovals,
  });
  return {
    preview: {
      revision,
      incomingPresentCount: Object.keys(validated.entries).length,
      toSetCount: Object.keys(toSet).length + Object.keys(localToSet).length,
      toRemoveCount: new Set([...toRemove, ...localRemovals]).size,
      unchangedCount,
      skippedCustomFont,
      projectedTotalBytes,
      projectedItemCount,
      oversizedKeys,
      quotaOk: !quotaReason,
      ...(quotaReason ? { quotaReason } : {}),
    },
    currentSync, currentLocal, localToSet,
    toSet,
    toRemove,
    localRemovals,
  };
}

export async function previewCloudSettingsRestore(
  snapshot: CloudSettingsSnapshot,
  mode: 'merge' | 'replace',
  options: {
    syncArea?: StorageAreaLike;
    localArea?: StorageAreaLike | null;
  } = {},
): Promise<CloudSettingsDiffPreview> {
  const plan = await computeSettingsRestorePlan(snapshot, mode, options);
  return plan.preview;
}

interface CompletedSettingsWrite {
  area: StorageAreaLike;
  before: Record<string, unknown>;
  expected: Record<string, unknown>;
  keys: string[];
}

// Recheck before compensating. Chrome storage exposes no compare-and-set, so
// concurrent edits observed here must remain in place for manual review.
async function undoCompletedSettingsWrites(steps: CompletedSettingsWrite[]): Promise<boolean> {
  let complete = true;
  for (const step of [...steps].reverse()) {
    try {
      const current = await step.area.get(step.keys);
      const putBack: Record<string, unknown> = {};
      const erase: string[] = [];
      for (const key of step.keys) {
        if (Object.hasOwn(current, key) !== Object.hasOwn(step.expected, key) ||
            canonicalSettingJson(current[key]) !== canonicalSettingJson(step.expected[key])) {
          complete = false;
          continue;
        }
        if (Object.hasOwn(step.before, key)) putBack[key] = step.before[key];
        else erase.push(key);
      }
      if (Object.keys(putBack).length) await step.area.set(putBack);
      if (erase.length) {
        if (!step.area.remove) throw new Error('remove-unavailable');
        await step.area.remove(erase);
      }
    } catch {
      complete = false;
    }
  }
  return complete;
}

export async function applyCloudSettingsRestore(
  snapshot: CloudSettingsSnapshot,
  mode: 'merge' | 'replace',
  options: {
    expectedRevision?: string;
    targetIsCurrent?: () => boolean;
    syncArea?: StorageAreaLike;
    localArea?: StorageAreaLike | null;
  } = {},
): Promise<CloudSettingsRestoreResult> {
  const syncArea = getStorageArea(options.syncArea);
  const localArea = options.localArea === undefined ? getLocalStorageArea() : options.localArea;
  const failed = (error: string, writtenCount = 0, removedCount = 0): CloudSettingsRestoreResult => ({
    status: 'failed', writtenCount, removedCount, fallbackWrittenKeys: [],
    skippedCustomFont: false, error,
  });
  let plan: ComputedSettingsPlan;
  try {
    plan = await computeSettingsRestorePlan(snapshot, mode, options);
  } catch {
    return failed('read');
  }
  const targetIsCurrent = options.targetIsCurrent ?? (() => true);
  if (!targetIsCurrent()) return failed('changed');
  if (options.expectedRevision !== undefined && options.expectedRevision !== plan.preview.revision) {
    return failed('changed');
  }

  if (!plan.preview.quotaOk) {
    return {
      status: 'quota-exceeded',
      writtenCount: 0,
      removedCount: 0,
      fallbackWrittenKeys: [],
      skippedCustomFont: plan.preview.skippedCustomFont,
      quotaReason: plan.preview.quotaReason,
    };
  }

  const writeKeys = Object.keys(plan.toSet);
  const localWriteKeys = Object.keys(plan.localToSet);
  if (writeKeys.length === 0 && localWriteKeys.length === 0 && plan.toRemove.length === 0 && plan.localRemovals.length === 0) {
    return {
      status: 'noop',
      writtenCount: 0,
      removedCount: 0,
      fallbackWrittenKeys: [],
      skippedCustomFont: plan.preview.skippedCustomFont,
    };
  }

  // sync.set is an indivisible batch. If its temporary footprint exceeds a
  // storage limit, leave the original keys in place and let Chrome reject it.
  // Never delete working preferences to make headroom for an uncertain write.
  const completed: CompletedSettingsWrite[] = [];
  let written = 0;
  let removed = 0;
  let phase: 'set' | 'local-set' | 'remove-sync' | 'remove-local' = 'set';
  try {
    if (writeKeys.length) {
      await syncArea.set(plan.toSet);
      completed.push({ area: syncArea, before: plan.currentSync, expected: plan.toSet, keys: writeKeys });
      written = writeKeys.length;
    }
    phase = 'local-set';
    if (localWriteKeys.length) {
      if (!localArea) throw new Error('local-unavailable');
      if (!targetIsCurrent()) throw new Error('changed');
      await localArea.set(plan.localToSet);
      completed.push({ area: localArea, before: plan.currentLocal, expected: plan.localToSet, keys: localWriteKeys });
      written += localWriteKeys.length;
    }
    phase = 'remove-sync';
    if (plan.toRemove.length) {
      if (!syncArea.remove) throw new Error('remove-unavailable');
      if (!targetIsCurrent()) throw new Error('changed');
      await syncArea.remove(plan.toRemove);
      completed.push({ area: syncArea, before: plan.currentSync, expected: {}, keys: plan.toRemove });
      removed = plan.toRemove.length;
    }
    phase = 'remove-local';
    if (plan.localRemovals.length) {
      if (!localArea?.remove) throw new Error('remove-unavailable');
      if (!targetIsCurrent()) throw new Error('changed');
      await localArea.remove([...plan.localRemovals]);
      removed = plan.preview.toRemoveCount;
    }
    return {
      status: 'applied', writtenCount: written, removedCount: removed,
      fallbackWrittenKeys: [], skippedCustomFont: plan.preview.skippedCustomFont,
    };
  } catch {
    // A reachable sync value wins over local. Never claim we changed it by
    // writing a shadow value. Only use fallback when no earlier mutation ran.
    if (phase === 'set' && localArea && targetIsCurrent()) {
      const keys = FALLBACK_CAPABLE_SETTING_KEYS.filter(
        (key) => Object.hasOwn(plan.toSet, key) && !Object.hasOwn(plan.currentSync, key),
      );
      if (keys.length) {
        try {
          await localArea.set(Object.fromEntries(keys.map((key) => [key, plan.toSet[key]])));
          return {
            status: 'partial-fallback', writtenCount: 0, removedCount: 0,
            fallbackWrittenKeys: keys, skippedCustomFont: plan.preview.skippedCustomFont,
            error: 'settings-sync-write',
          };
        } catch { /* Report the failed operation below. */ }
      }
    }
    if (completed.length) {
      if (await undoCompletedSettingsWrites(completed)) return failed('settings-rolled-back');
      // These are acknowledged forward writes. Some may already have been undone.
      return failed(`settings-verify (ack-set=${written}, ack-reset=${removed})`, written, removed);
    }
    return failed(targetIsCurrent() ? `settings-${phase}` : 'changed');
  }
}
