import {
  type CloudSettingsSnapshot,
  validateCloudSettingsSnapshot,
} from '@/core/services/CloudSettingsBackupService';
import { EXTENSION_VERSION } from '@/core/utils/version';
import { isValidAccountFingerprint } from '@/features/localTransfer/account';
import {
  LOCAL_SECTIONS,
  type LocalBackup,
  type LocalSection,
  type LocalSections,
  canonicalJson,
  countUniqueFavorites,
  parseLocalBackup,
} from '@/features/localTransfer/model';

export const CLOUD_BACKUP_FORMAT = 'gpt-voyager.cloud-backup.v1' as const;
export const CLOUD_BACKUP_SCHEMA_VERSION = 1 as const;
export const MAX_CLOUD_BACKUP_BYTES = 25 * 1024 * 1024;

export type SupportedChatHostOrigin = 'https://chatgpt.com' | 'https://chat.openai.com';

export interface CloudBackupSectionSummary {
  folders: {
    folders: number;
    references: number;
    withInstructions: number;
  };
  favorites: {
    sharedConversations: number;
    sharedMessages: number;
    legacyConversations: number;
    legacyIds: number;
    /** Deduplicated unique (conversationId, turnId) count across shared + legacy. Optional on pre-fix v1 snapshots. */
    uniqueMessages?: number;
  };
  textPins: {
    conversations: number;
    pins: number;
    withText: number;
  };
  highlights: {
    conversations: number;
    highlights: number;
    withNotes: number;
  };
  prompts: {
    items: number;
  };
  settings: {
    presentKeys: number;
  };
}

export interface CloudBackupEnvelope {
  format: typeof CLOUD_BACKUP_FORMAT;
  schemaVersion: typeof CLOUD_BACKUP_SCHEMA_VERSION;
  extensionVersion: string;
  snapshotId: string;
  operationId: string;
  parentSnapshotId: string | null;
  exportedAt: string;
  deviceId: string;
  hostOrigin: SupportedChatHostOrigin;
  accountFingerprint: string;
  drivePermissionId: string;
  sectionSummary: CloudBackupSectionSummary;
  /**
   * SHA-256 hex over the exact UTF-8 bytes of `canonicalJson({ backup, settings })`.
   * Separately, the uploaded Drive file's whole-file UTF-8 bytes are verified against
   * Drive's server-computed `sha256Checksum` (or raw-byte download hash fallback).
   */
  contentSha256: string;
  /** Complete native LocalBackup (all 5 sections required). */
  backup: LocalBackup;
  /** Stored sibling to `backup` so `LocalBackup.sections` stays 100% native-compatible. */
  settings: CloudSettingsSnapshot;
}

export type CloudEnvelopeErrorCode =
  | 'empty-bytes'
  | 'oversized'
  | 'invalid-utf8'
  | 'invalid-json'
  | 'invalid-envelope'
  | 'unsupported-version'
  | 'incomplete-sections'
  | 'duplicate-id'
  | 'fingerprint-mismatch'
  | 'checksum-mismatch'
  | 'summary-mismatch';

export class CloudEnvelopeError extends Error {
  constructor(
    readonly code: CloudEnvelopeErrorCode,
    cause?: unknown,
  ) {
    super(code, { cause });
    this.name = 'CloudEnvelopeError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyId(value: unknown, maxLen = 128): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function isSupportedHostOrigin(value: unknown): value is SupportedChatHostOrigin {
  return value === 'https://chatgpt.com' || value === 'https://chat.openai.com';
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const slice = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const digest = await crypto.subtle.digest('SHA-256', slice);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeCanonicalContentSha256(
  backup: LocalBackup,
  settings: CloudSettingsSnapshot,
): Promise<string> {
  const canonicalBytes = new TextEncoder().encode(canonicalJson({ backup, settings }));
  return sha256Hex(canonicalBytes);
}

export function summarizeLocalSectionsOnly(
  sections: LocalSections,
): Omit<CloudBackupSectionSummary, 'settings'> {
  const folderRefs = Object.values(sections.folders.folderContents).reduce(
    (sum, rows) => sum + rows.length,
    0,
  );
  const withInstructions = sections.folders.folders.filter((f) => !!f.instructions?.trim()).length;

  const sharedEntries = Object.values(sections.favorites.shared.messages);
  const sharedMessages = sharedEntries.reduce((sum, rows) => sum + rows.length, 0);
  const legacyEntries = Object.values(sections.favorites.legacy);
  const legacyIds = legacyEntries.reduce((sum, rows) => sum + rows.length, 0);
  const uniqueMessages = countUniqueFavorites(sections.favorites);

  const pinBuckets = Object.values(sections.textPins);
  const pins = pinBuckets.reduce((sum, rows) => sum + rows.length, 0);
  const withText = pinBuckets.reduce(
    (sum, rows) => sum + rows.filter((p) => !!p.text?.trim()).length,
    0,
  );

  const highlightBuckets = Object.values(sections.highlights);
  const highlights = highlightBuckets.reduce((sum, rows) => sum + rows.length, 0);
  const withNotes = highlightBuckets.reduce(
    (sum, rows) => sum + rows.filter((h) => !!h.note.trim()).length,
    0,
  );

  return {
    folders: {
      folders: sections.folders.folders.length,
      references: folderRefs,
      withInstructions,
    },
    favorites: {
      sharedConversations: sharedEntries.filter((rows) => rows.length > 0).length,
      sharedMessages,
      legacyConversations: legacyEntries.filter((rows) => rows.length > 0).length,
      legacyIds,
      uniqueMessages,
    },
    textPins: {
      conversations: pinBuckets.filter((rows) => rows.length > 0).length,
      pins,
      withText,
    },
    highlights: {
      conversations: highlightBuckets.filter((rows) => rows.length > 0).length,
      highlights,
      withNotes,
    },
    prompts: {
      items: sections.prompts.length,
    },
  };
}

export function summarizeBackupSections(
  sections: LocalSections,
  settings: CloudSettingsSnapshot,
): CloudBackupSectionSummary {
  return {
    ...summarizeLocalSectionsOnly(sections),
    settings: {
      presentKeys: Object.keys(settings.entries).length,
    },
  };
}

export function countSummaryFavorites(
  favorites: CloudBackupSectionSummary['favorites'],
): number {
  if (
    typeof favorites.uniqueMessages === 'number' &&
    Number.isFinite(favorites.uniqueMessages) &&
    favorites.uniqueMessages >= 0
  ) {
    return favorites.uniqueMessages;
  }
  return Math.max(favorites.sharedMessages, favorites.legacyIds);
}

export function countSummaryBusinessItems(
  summary: Pick<
    CloudBackupSectionSummary,
    'folders' | 'favorites' | 'textPins' | 'highlights' | 'prompts'
  >,
): number {
  return (
    summary.folders.folders +
    summary.folders.references +
    countSummaryFavorites(summary.favorites) +
    summary.textPins.pins +
    summary.highlights.highlights +
    summary.prompts.items
  );
}

export function isSectionSummaryAllEmpty(
  summary: Pick<
    CloudBackupSectionSummary,
    'folders' | 'favorites' | 'textPins' | 'highlights' | 'prompts'
  >,
): boolean {
  return countSummaryBusinessItems(summary) === 0;
}

export interface SummaryShrinkageReport {
  hasWarning: boolean;
  candidateAllEmpty: boolean;
  wipedSections: LocalSection[];
  notesReduced: boolean;
  droppedItems: number;
}

export function detectSummaryShrinkage(
  baseline: Pick<
    CloudBackupSectionSummary,
    'folders' | 'favorites' | 'textPins' | 'highlights' | 'prompts'
  > | null,
  candidate: Pick<
    CloudBackupSectionSummary,
    'folders' | 'favorites' | 'textPins' | 'highlights' | 'prompts'
  >,
): SummaryShrinkageReport {
  const candidateAllEmpty = isSectionSummaryAllEmpty(candidate);
  if (!baseline) {
    return {
      hasWarning: candidateAllEmpty,
      candidateAllEmpty,
      wipedSections: [],
      notesReduced: false,
      droppedItems: 0,
    };
  }

  const sectionTotals = (
    s: Pick<
      CloudBackupSectionSummary,
      'folders' | 'favorites' | 'textPins' | 'highlights' | 'prompts'
    >,
  ): Record<LocalSection, number> => ({
    folders: s.folders.folders + s.folders.references,
    favorites: countSummaryFavorites(s.favorites),
    textPins: s.textPins.pins,
    highlights: s.highlights.highlights,
    prompts: s.prompts.items,
  });

  const beforeTotals = sectionTotals(baseline);
  const afterTotals = sectionTotals(candidate);
  const wipedSections = LOCAL_SECTIONS.filter(
    (sec) => beforeTotals[sec] > 0 && afterTotals[sec] === 0,
  );
  const notesReduced =
    candidate.folders.withInstructions < baseline.folders.withInstructions ||
    candidate.textPins.withText < baseline.textPins.withText ||
    candidate.highlights.withNotes < baseline.highlights.withNotes;
  const droppedItems = Math.max(
    0,
    countSummaryBusinessItems(baseline) - countSummaryBusinessItems(candidate),
  );

  return {
    hasWarning:
      (candidateAllEmpty && countSummaryBusinessItems(baseline) > 0) ||
      wipedSections.length > 0 ||
      notesReduced ||
      droppedItems > 0,
    candidateAllEmpty,
    wipedSections,
    notesReduced,
    droppedItems,
  };
}

function hasUniqueStrings(values: string[]): boolean {
  return new Set(values).size === values.length;
}

/**
 * Enforce stricter invariants required for cloud snapshots on top of `parseLocalBackup`:
 * 1. All 5 local sections must be explicitly present.
 * 2. Every prompt ID, highlight ID, pin ID, and favorite turnId must be unique.
 */
export function validateCompleteCloudLocalBackup(
  input: unknown,
): LocalBackup & { sections: LocalSections; accountFingerprint: string } {
  let parsed: LocalBackup;
  try {
    parsed = parseLocalBackup(input);
  } catch (error) {
    throw new CloudEnvelopeError('invalid-envelope', error);
  }

  if (!isValidAccountFingerprint(parsed.accountFingerprint)) {
    throw new CloudEnvelopeError('fingerprint-mismatch');
  }

  for (const section of LOCAL_SECTIONS) {
    if (!(section in parsed.sections) || parsed.sections[section] === undefined) {
      throw new CloudEnvelopeError('incomplete-sections');
    }
  }

  const sections = parsed.sections as LocalSections;

  if (!hasUniqueStrings(sections.prompts.map((item) => item.id))) {
    throw new CloudEnvelopeError('duplicate-id');
  }

  for (const list of Object.values(sections.highlights)) {
    if (!hasUniqueStrings(list.map((item) => item.id))) {
      throw new CloudEnvelopeError('duplicate-id');
    }
  }

  for (const list of Object.values(sections.textPins)) {
    if (!hasUniqueStrings(list.map((item) => item.id))) {
      throw new CloudEnvelopeError('duplicate-id');
    }
  }

  for (const list of Object.values(sections.favorites.shared.messages)) {
    if (!hasUniqueStrings(list.map((item) => item.turnId))) {
      throw new CloudEnvelopeError('duplicate-id');
    }
  }

  for (const list of Object.values(sections.favorites.legacy)) {
    if (list.some((id) => !id.trim()) || !hasUniqueStrings(list)) {
      throw new CloudEnvelopeError('duplicate-id');
    }
  }

  return parsed as LocalBackup & { sections: LocalSections; accountFingerprint: string };
}

export async function encodeCloudBackupEnvelope(params: {
  snapshotId: string;
  operationId: string;
  parentSnapshotId: string | null;
  deviceId: string;
  hostOrigin: SupportedChatHostOrigin;
  accountFingerprint: string;
  drivePermissionId: string;
  backup: LocalBackup;
  settings: CloudSettingsSnapshot;
  exportedAt?: string;
}): Promise<{
  envelope: CloudBackupEnvelope;
  bytes: Uint8Array;
  fileSha256: string;
  contentSha256: string;
}> {
  if (!isValidAccountFingerprint(params.accountFingerprint)) {
    throw new CloudEnvelopeError('fingerprint-mismatch');
  }
  if (!isSupportedHostOrigin(params.hostOrigin) || !isNonEmptyId(params.drivePermissionId)) {
    throw new CloudEnvelopeError('invalid-envelope');
  }
  if (!isNonEmptyId(params.snapshotId) || !isNonEmptyId(params.operationId) || !isNonEmptyId(params.deviceId)) {
    throw new CloudEnvelopeError('invalid-envelope');
  }
  if (params.parentSnapshotId !== null && !isNonEmptyId(params.parentSnapshotId)) {
    throw new CloudEnvelopeError('invalid-envelope');
  }

  const taggedBackup: LocalBackup = {
    ...params.backup,
    accountFingerprint: params.accountFingerprint,
  };
  const validatedBackup = validateCompleteCloudLocalBackup(taggedBackup);
  let validatedSettings: CloudSettingsSnapshot;
  try {
    validatedSettings = validateCloudSettingsSnapshot(params.settings);
  } catch (error) {
    throw new CloudEnvelopeError('invalid-envelope', error);
  }

  const exportedAt = params.exportedAt ?? validatedBackup.exportedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(exportedAt))) {
    throw new CloudEnvelopeError('invalid-envelope');
  }

  const sectionSummary = summarizeBackupSections(validatedBackup.sections, validatedSettings);
  const contentSha256 = await computeCanonicalContentSha256(validatedBackup, validatedSettings);

  const envelope: CloudBackupEnvelope = {
    format: CLOUD_BACKUP_FORMAT,
    schemaVersion: CLOUD_BACKUP_SCHEMA_VERSION,
    extensionVersion: EXTENSION_VERSION,
    snapshotId: params.snapshotId,
    operationId: params.operationId,
    parentSnapshotId: params.parentSnapshotId,
    exportedAt,
    deviceId: params.deviceId,
    hostOrigin: params.hostOrigin,
    accountFingerprint: params.accountFingerprint,
    drivePermissionId: params.drivePermissionId,
    sectionSummary,
    contentSha256,
    backup: validatedBackup,
    settings: validatedSettings,
  };

  const bytes = new TextEncoder().encode(JSON.stringify(envelope, null, 2));
  if (bytes.byteLength === 0) throw new CloudEnvelopeError('empty-bytes');
  if (bytes.byteLength > MAX_CLOUD_BACKUP_BYTES) throw new CloudEnvelopeError('oversized');

  const fileSha256 = await sha256Hex(bytes);
  return { envelope, bytes, fileSha256, contentSha256 };
}

export async function decodeAndValidateCloudBackupBytes(
  bytes: Uint8Array,
  options: { expectedFileSha256?: string } = {},
): Promise<{ envelope: CloudBackupEnvelope; fileSha256: string }> {
  if (!bytes || bytes.byteLength === 0) {
    throw new CloudEnvelopeError('empty-bytes');
  }
  if (bytes.byteLength > MAX_CLOUD_BACKUP_BYTES) {
    throw new CloudEnvelopeError('oversized');
  }

  const fileSha256 = await sha256Hex(bytes);
  if (
    options.expectedFileSha256 !== undefined &&
    fileSha256 !== options.expectedFileSha256.trim().toLowerCase()
  ) {
    throw new CloudEnvelopeError('checksum-mismatch');
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw new CloudEnvelopeError('invalid-utf8', error);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new CloudEnvelopeError('invalid-json', error);
  }

  if (!isPlainObject(raw) || raw.format !== CLOUD_BACKUP_FORMAT) {
    throw new CloudEnvelopeError('invalid-envelope');
  }
  if (typeof raw.schemaVersion !== 'number' || !Number.isInteger(raw.schemaVersion)) {
    throw new CloudEnvelopeError('invalid-envelope');
  }
  if (raw.schemaVersion !== CLOUD_BACKUP_SCHEMA_VERSION) {
    throw new CloudEnvelopeError('unsupported-version');
  }

  if (
    typeof raw.extensionVersion !== 'string' ||
    !raw.extensionVersion.trim() ||
    !isNonEmptyId(raw.snapshotId) ||
    !isNonEmptyId(raw.operationId) ||
    (raw.parentSnapshotId !== null && !isNonEmptyId(raw.parentSnapshotId)) ||
    typeof raw.exportedAt !== 'string' ||
    !Number.isFinite(Date.parse(raw.exportedAt)) ||
    !isNonEmptyId(raw.deviceId) ||
    !isSupportedHostOrigin(raw.hostOrigin) ||
    !isValidAccountFingerprint(raw.accountFingerprint) ||
    !isNonEmptyId(raw.drivePermissionId) ||
    typeof raw.contentSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(raw.contentSha256) ||
    !isPlainObject(raw.sectionSummary)
  ) {
    throw new CloudEnvelopeError('invalid-envelope');
  }

  const validatedBackup = validateCompleteCloudLocalBackup(raw.backup);
  if (validatedBackup.accountFingerprint !== raw.accountFingerprint) {
    throw new CloudEnvelopeError('fingerprint-mismatch');
  }

  let validatedSettings: CloudSettingsSnapshot;
  try {
    validatedSettings = validateCloudSettingsSnapshot(raw.settings);
  } catch (error) {
    throw new CloudEnvelopeError('invalid-envelope', error);
  }

  const recomputedContentSha = await computeCanonicalContentSha256(
    validatedBackup,
    validatedSettings,
  );
  if (recomputedContentSha !== raw.contentSha256) {
    throw new CloudEnvelopeError('checksum-mismatch');
  }

  const recomputedSummary = summarizeBackupSections(validatedBackup.sections, validatedSettings);
  const rawFavoritesSummary = isPlainObject(raw.sectionSummary.favorites)
    ? raw.sectionSummary.favorites
    : null;
  const expectedStoredSummary =
    rawFavoritesSummary && rawFavoritesSummary.uniqueMessages === undefined
      ? {
          ...recomputedSummary,
          favorites: {
            sharedConversations: recomputedSummary.favorites.sharedConversations,
            sharedMessages: recomputedSummary.favorites.sharedMessages,
            legacyConversations: recomputedSummary.favorites.legacyConversations,
            legacyIds: recomputedSummary.favorites.legacyIds,
          },
        }
      : recomputedSummary;
  if (canonicalJson(expectedStoredSummary) !== canonicalJson(raw.sectionSummary)) {
    throw new CloudEnvelopeError('summary-mismatch');
  }

  return {
    envelope: {
      format: CLOUD_BACKUP_FORMAT,
      schemaVersion: CLOUD_BACKUP_SCHEMA_VERSION,
      extensionVersion: raw.extensionVersion,
      snapshotId: raw.snapshotId,
      operationId: raw.operationId,
      parentSnapshotId: raw.parentSnapshotId as string | null,
      exportedAt: raw.exportedAt,
      deviceId: raw.deviceId,
      hostOrigin: raw.hostOrigin,
      accountFingerprint: raw.accountFingerprint,
      drivePermissionId: raw.drivePermissionId,
      sectionSummary: recomputedSummary,
      contentSha256: recomputedContentSha,
      backup: validatedBackup,
      settings: validatedSettings,
    },
    fileSha256,
  };
}

export function formatCompactAppPropertyCounts(summary: CloudBackupSectionSummary): string {
  return [
    `f=${summary.folders.folders}/${summary.folders.references}`,
    `s=${countSummaryFavorites(summary.favorites)}`,
    `p=${summary.textPins.pins}`,
    `h=${summary.highlights.highlights}`,
    `pr=${summary.prompts.items}`,
    `st=${summary.settings.presentKeys}`,
  ]
    .join(',')
    .slice(0, 96);
}

export function parseCompactAppPropertyCounts(raw: string | undefined): {
  folders: number;
  references: number;
  favorites: number;
  textPins: number;
  highlights: number;
  prompts: number;
  settings: number;
} | null {
  if (!raw || typeof raw !== 'string') return null;
  const parts = Object.fromEntries(
    raw.split(',').map((segment) => {
      const [k, v] = segment.split('=');
      return [k, v ?? ''];
    }),
  );
  const [foldersStr, refsStr] = (parts.f ?? '').split('/');
  const nums = [
    Number(foldersStr),
    Number(refsStr),
    Number(parts.s),
    Number(parts.p),
    Number(parts.h),
    Number(parts.pr),
    Number(parts.st),
  ];
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return {
    folders: nums[0],
    references: nums[1],
    favorites: nums[2],
    textPins: nums[3],
    highlights: nums[4],
    prompts: nums[5],
    settings: nums[6],
  };
}
