import { isFormulaCopyFormat, StorageKeys } from '@/core/types/common';
import type { ModifierKey, ShortcutAction } from '@/core/types/keyboardShortcut';
import type { SettingsExportPayload } from '@/core/types/sync';
import { VISUAL_WIDTH, isVisualWidth } from '@/core/utils/layoutWidth';
import { EXTENSION_VERSION } from '@/core/utils/version';
import {
  isReservedExtensionApiDomain,
  normalizeCustomWebsiteDomain,
} from '@/pages/background/customWebsiteDomains';
import { APP_LANGUAGES } from '@/utils/language';

export type BackupableSyncSettings = Record<string, unknown>;

export type StorageAreaLike = Pick<chrome.storage.StorageArea, 'get' | 'set'> &
  Partial<Pick<chrome.storage.StorageArea, 'remove'>>;

const VALID_MODIFIERS = new Set<ModifierKey>(['Alt', 'Ctrl', 'Shift', 'Meta']);
const SHORTCUT_SLOT_ACTIONS: Readonly<Record<string, ShortcutAction>> = {
  previous: 'timeline:previous',
  next: 'timeline:next',
  first: 'timeline:first',
  last: 'timeline:last',
};

const DEFAULT_TIMELINE_SHORTCUTS = {
  shortcuts: {
    previous: {
      action: 'timeline:previous',
      modifiers: [],
      key: 'k',
    },
    next: {
      action: 'timeline:next',
      modifiers: [],
      key: 'j',
    },
    first: {
      action: 'timeline:first',
      modifiers: [],
      key: 'g',
      sequenceLength: 2,
    },
    last: {
      action: 'timeline:last',
      modifiers: ['Shift'],
      key: 'G',
      sequenceLength: 2,
    },
  },
  enabled: true,
} as const;

export const BACKUPABLE_SYNC_SETTINGS_DEFAULTS: Record<string, unknown> = {
  [StorageKeys.TIMELINE_ENABLED]: true,
  [StorageKeys.TIMELINE_SCROLL_MODE]: 'flow',
  [StorageKeys.TIMELINE_HIDE_CONTAINER]: false,
  [StorageKeys.TIMELINE_BAR_WIDTH]: null,
  [StorageKeys.TIMELINE_DRAGGABLE]: false,
  [StorageKeys.TIMELINE_POSITION]: null,
  [StorageKeys.TIMELINE_PREVIEW_PINNED]: false,
  [StorageKeys.TIMELINE_MARKER_LEVEL]: false,
  [StorageKeys.TIMELINE_SHORTCUTS]: DEFAULT_TIMELINE_SHORTCUTS,
  [StorageKeys.CHAT_WIDTH]: 70,
  [StorageKeys.CHAT_WIDTH_ENABLED]: false,
  [StorageKeys.VISUAL_WIDTH]: VISUAL_WIDTH.defaultValue,
  [StorageKeys.VISUAL_WIDTH_ENABLED]: false,
  [StorageKeys.CHAT_FONT_SIZE]: 100,
  [StorageKeys.CHAT_FONT_SIZE_ENABLED]: false,
  [StorageKeys.CODE_FONT_SIZE]: 100,
  [StorageKeys.CODE_FONT_SIZE_ENABLED]: false,
  [StorageKeys.LONG_CODE_BLOCK_COLLAPSE_ENABLED]: false,
  [StorageKeys.CHAT_LINE_HEIGHT]: 160,
  [StorageKeys.CHAT_LINE_HEIGHT_ENABLED]: false,
  [StorageKeys.CHAT_PARAGRAPH_SPACING]: 12,
  [StorageKeys.CHAT_PARAGRAPH_SPACING_ENABLED]: false,
  [StorageKeys.EDIT_INPUT_WIDTH]: 60,
  [StorageKeys.EDIT_INPUT_WIDTH_ENABLED]: false,
  [StorageKeys.SIDEBAR_WIDTH]: 312,
  [StorageKeys.SIDEBAR_WIDTH_ENABLED]: false,
  [StorageKeys.GENTLE_DARK_ENABLED]: false,
  [StorageKeys.PROMPT_PANEL_LOCKED]: false,
  [StorageKeys.PROMPT_PANEL_POSITION]: null,
  [StorageKeys.PROMPT_TRIGGER_POSITION]: null,
  [StorageKeys.PROMPT_CUSTOM_WEBSITES]: [],
  [StorageKeys.PROMPT_THEME]: null,
  [StorageKeys.PROMPT_INSERT_ON_CLICK]: false,
  [StorageKeys.PROMPT_VIEW_MODE]: 'compact',
  [StorageKeys.LANGUAGE]: null,
  [StorageKeys.FORMULA_COPY_FORMAT]: 'latex',
  [StorageKeys.FORMULA_COPY_ANKI_INLINE]: false,
  [StorageKeys.HIDE_PROMPT_MANAGER]: false,
  [StorageKeys.MERMAID_ENABLED]: true,
  [StorageKeys.QUOTE_REPLY_ENABLED]: true,
  [StorageKeys.HIGHLIGHT_BRANCH_COPY]: true,
  [StorageKeys.TEXT_HIGHLIGHTS_ENABLED]: false,
  [StorageKeys.RESPONSE_COMPLETE_NOTIFICATION_ENABLED]: true,
  [StorageKeys.CTRL_ENTER_SEND]: false,
  [StorageKeys.SAFARI_ENTER_FIX]: false,
  [StorageKeys.INPUT_COLLAPSE_ENABLED]: false,
  [StorageKeys.INPUT_COLLAPSE_WHEN_NOT_EMPTY]: false,
  [StorageKeys.INPUT_VIM_MODE]: false,
  [StorageKeys.PLAIN_TEXT_INPUT_ENABLED]: false,
  [StorageKeys.DRAFT_AUTO_SAVE]: false,
  [StorageKeys.PREVENT_AUTO_SCROLL_ENABLED]: false,
  [StorageKeys.DRIVE_AUTO_ALLOW_ENABLED]: false,
  [StorageKeys.GV_SIDEBAR_AUTO_HIDE]: false,
  [StorageKeys.GV_SIDEBAR_FULL_HIDE]: false,
  [StorageKeys.GV_RAIL_TOGGLE_ENABLED]: true,
  [StorageKeys.GV_QUOTA_RING_ENABLED]: true,
  [StorageKeys.GV_FOLDER_SPACING]: 2,
  [StorageKeys.GV_FOLDER_TREE_INDENT]: -8,
  [StorageKeys.GV_FOLDER_ITEM_FONT_SIZE]: 13,
  [StorageKeys.GV_FOLDER_BELOW_PROJECTS]: false,
  [StorageKeys.FORK_ENABLED]: false,
  [StorageKeys.GV_SHOW_MESSAGE_TIMESTAMPS]: false,
  [StorageKeys.GV_POPUP_SECTION_ORDER]: null,
  [StorageKeys.FOLDER_ENABLED]: true,
  [StorageKeys.FOLDER_FLOATING_MODE_ENABLED]: false,
  [StorageKeys.FOLDER_FLOATING_POS]: null,
  [StorageKeys.FOLDER_FLOATING_FAB_POS]: null,
  [StorageKeys.FOLDER_FLOATING_SIZE]: null,
  [StorageKeys.FOLDER_CONVERSATION_SORT_MODE]: 'manual',
  [StorageKeys.FOLDER_PROJECT_ENABLED]: false,
  [StorageKeys.FOLDER_HIDE_ARCHIVED_CONVERSATIONS]: false,
  [StorageKeys.FOLDER_HEADER_BUTTON_ENABLED]: false,
  [StorageKeys.EXPORT_IMAGE_WIDTH]: 1200,
  [StorageKeys.SINGLE_CONV_EXPORT_FORMAT]: 'markdown',
  // Chat font family — preset selection only. The custom font bytes
  // (`CHAT_CUSTOM_FONT_DATA`) deliberately live in chrome.storage.local
  // and are NOT round-tripped through settings backup: they can be
  // multi-MB and we don't want to bloat the exported JSON.
  [StorageKeys.CHAT_FONT_FAMILY_ENABLED]: false,
  [StorageKeys.CHAT_FONT_FAMILY]: 'default',
  [StorageKeys.CHAT_CUSTOM_FONT_NAME]: '',
  [StorageKeys.CHAT_CUSTOM_FONT_FORMAT]: '',
};

export const BACKUPABLE_SYNC_SETTINGS_KEYS = Object.keys(BACKUPABLE_SYNC_SETTINGS_DEFAULTS);
const BACKUPABLE_KEY_SET = new Set(BACKUPABLE_SYNC_SETTINGS_KEYS);
const RESERVED_OBJECT_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isNumberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isPoint(
  value: unknown,
  xKey: string,
  yKey: string,
  min = -10_000,
  max = 20_000,
): boolean {
  if (value === null) return true;
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 2 &&
    isNumberInRange(value[xKey], min, max) &&
    isNumberInRange(value[yKey], min, max)
  );
}

function isValidTimelinePosition(value: unknown): boolean {
  if (value === null) return true;
  if (!isPlainObject(value)) return false;
  if (value.version === 2) {
    return (
      Object.keys(value).length === 3 &&
      isNumberInRange(value.topPercent, -50, 150) &&
      isNumberInRange(value.leftPercent, -50, 150)
    );
  }
  return isPoint(value, 'top', 'left');
}

function isValidTimelineShortcuts(value: unknown): boolean {
  if (!isPlainObject(value) || !isBoolean(value.enabled) || !isPlainObject(value.shortcuts)) {
    return false;
  }
  const slots = Object.keys(SHORTCUT_SLOT_ACTIONS);
  if (Object.keys(value.shortcuts).some((key) => !Object.hasOwn(SHORTCUT_SLOT_ACTIONS, key))) {
    return false;
  }
  for (const slot of slots) {
    const item = value.shortcuts[slot];
    if (!isPlainObject(item)) return false;
    if (item.action !== SHORTCUT_SLOT_ACTIONS[slot]) return false;
    if (typeof item.key !== 'string' || item.key.length === 0 || item.key.length > 32) return false;
    if (
      !Array.isArray(item.modifiers) ||
      item.modifiers.length > 4 ||
      item.modifiers.some((mod) => !VALID_MODIFIERS.has(mod as ModifierKey)) ||
      new Set(item.modifiers).size !== item.modifiers.length
    ) {
      return false;
    }
    if (
      item.sequenceLength !== undefined &&
      (!Number.isInteger(item.sequenceLength) ||
        (item.sequenceLength as number) < 1 ||
        (item.sequenceLength as number) > 5)
    ) {
      return false;
    }
  }
  return true;
}

function isValidCustomWebsiteList(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.every((entry) => {
    if (typeof entry !== 'string' || entry.length > 253) return false;
    const normalized = normalizeCustomWebsiteDomain(entry);
    return !!normalized && normalized === entry && !isReservedExtensionApiDomain(normalized);
  });
}

const SETTING_VALIDATORS: Readonly<Record<string, (value: unknown) => boolean>> = {
  [StorageKeys.TIMELINE_ENABLED]: isBoolean,
  [StorageKeys.TIMELINE_SCROLL_MODE]: (v) => v === 'flow' || v === 'jump',
  [StorageKeys.TIMELINE_HIDE_CONTAINER]: isBoolean,
  [StorageKeys.TIMELINE_BAR_WIDTH]: (v) => v === null || isNumberInRange(v, 2, 200),
  [StorageKeys.TIMELINE_DRAGGABLE]: isBoolean,
  [StorageKeys.TIMELINE_POSITION]: isValidTimelinePosition,
  [StorageKeys.TIMELINE_PREVIEW_PINNED]: isBoolean,
  [StorageKeys.TIMELINE_MARKER_LEVEL]: isBoolean,
  [StorageKeys.TIMELINE_SHORTCUTS]: isValidTimelineShortcuts,
  [StorageKeys.CHAT_WIDTH]: (v) => isNumberInRange(v, 30, 2400),
  [StorageKeys.CHAT_WIDTH_ENABLED]: isBoolean,
  [StorageKeys.VISUAL_WIDTH]: isVisualWidth,
  [StorageKeys.VISUAL_WIDTH_ENABLED]: isBoolean,
  [StorageKeys.CHAT_FONT_SIZE]: (v) => isNumberInRange(v, 80, 150),
  [StorageKeys.CHAT_FONT_SIZE_ENABLED]: isBoolean,
  [StorageKeys.CODE_FONT_SIZE]: (v) => isNumberInRange(v, 80, 150),
  [StorageKeys.CODE_FONT_SIZE_ENABLED]: isBoolean,
  [StorageKeys.LONG_CODE_BLOCK_COLLAPSE_ENABLED]: isBoolean,
  [StorageKeys.CHAT_LINE_HEIGHT]: (v) => isNumberInRange(v, 120, 220),
  [StorageKeys.CHAT_LINE_HEIGHT_ENABLED]: isBoolean,
  [StorageKeys.CHAT_PARAGRAPH_SPACING]: (v) => isNumberInRange(v, 0, 32),
  [StorageKeys.CHAT_PARAGRAPH_SPACING_ENABLED]: isBoolean,
  [StorageKeys.EDIT_INPUT_WIDTH]: (v) => isNumberInRange(v, 30, 2400),
  [StorageKeys.EDIT_INPUT_WIDTH_ENABLED]: isBoolean,
  [StorageKeys.SIDEBAR_WIDTH]: (v) => (isNumberInRange(v, 15, 45) || isNumberInRange(v, 160, 1200)),
  [StorageKeys.SIDEBAR_WIDTH_ENABLED]: isBoolean,
  [StorageKeys.GENTLE_DARK_ENABLED]: isBoolean,
  [StorageKeys.PROMPT_PANEL_LOCKED]: isBoolean,
  [StorageKeys.PROMPT_PANEL_POSITION]: (v) => isPoint(v, 'left', 'top'),
  [StorageKeys.PROMPT_TRIGGER_POSITION]: (v) => isPoint(v, 'right', 'bottom'),
  [StorageKeys.PROMPT_CUSTOM_WEBSITES]: isValidCustomWebsiteList,
  [StorageKeys.PROMPT_THEME]: (v) => v === null || v === 'light' || v === 'dark',
  [StorageKeys.PROMPT_INSERT_ON_CLICK]: isBoolean,
  [StorageKeys.PROMPT_VIEW_MODE]: (v) => v === 'compact' || v === 'comfortable',
  [StorageKeys.LANGUAGE]: (v) =>
    v === null || (typeof v === 'string' && (APP_LANGUAGES as readonly string[]).includes(v)),
  [StorageKeys.FORMULA_COPY_FORMAT]: isFormulaCopyFormat,
  [StorageKeys.FORMULA_COPY_ANKI_INLINE]: isBoolean,
  [StorageKeys.HIDE_PROMPT_MANAGER]: isBoolean,
  [StorageKeys.MERMAID_ENABLED]: isBoolean,
  [StorageKeys.QUOTE_REPLY_ENABLED]: isBoolean,
  [StorageKeys.HIGHLIGHT_BRANCH_COPY]: isBoolean,
  [StorageKeys.TEXT_HIGHLIGHTS_ENABLED]: isBoolean,
  [StorageKeys.RESPONSE_COMPLETE_NOTIFICATION_ENABLED]: isBoolean,
  [StorageKeys.CTRL_ENTER_SEND]: isBoolean,
  [StorageKeys.SAFARI_ENTER_FIX]: isBoolean,
  [StorageKeys.INPUT_COLLAPSE_ENABLED]: isBoolean,
  [StorageKeys.INPUT_COLLAPSE_WHEN_NOT_EMPTY]: isBoolean,
  [StorageKeys.INPUT_VIM_MODE]: isBoolean,
  [StorageKeys.PLAIN_TEXT_INPUT_ENABLED]: isBoolean,
  [StorageKeys.DRAFT_AUTO_SAVE]: isBoolean,
  [StorageKeys.PREVENT_AUTO_SCROLL_ENABLED]: isBoolean,
  [StorageKeys.DRIVE_AUTO_ALLOW_ENABLED]: isBoolean,
  [StorageKeys.GV_SIDEBAR_AUTO_HIDE]: isBoolean,
  [StorageKeys.GV_SIDEBAR_FULL_HIDE]: isBoolean,
  [StorageKeys.GV_RAIL_TOGGLE_ENABLED]: isBoolean,
  [StorageKeys.GV_QUOTA_RING_ENABLED]: isBoolean,
  [StorageKeys.GV_FOLDER_SPACING]: (v) => isNumberInRange(v, 0, 16),
  [StorageKeys.GV_FOLDER_TREE_INDENT]: (v) => isNumberInRange(v, -8, 32),
  [StorageKeys.GV_FOLDER_ITEM_FONT_SIZE]: (v) => isNumberInRange(v, 12, 18),
  [StorageKeys.GV_FOLDER_BELOW_PROJECTS]: isBoolean,
  [StorageKeys.FORK_ENABLED]: isBoolean,
  [StorageKeys.GV_SHOW_MESSAGE_TIMESTAMPS]: isBoolean,
  [StorageKeys.GV_POPUP_SECTION_ORDER]: (v) =>
    v === null ||
    (Array.isArray(v) &&
      v.length <= 50 &&
      v.every((item) => typeof item === 'string' && item.length > 0 && item.length <= 80)),
  [StorageKeys.FOLDER_ENABLED]: isBoolean,
  [StorageKeys.FOLDER_FLOATING_MODE_ENABLED]: isBoolean,
  [StorageKeys.FOLDER_FLOATING_POS]: (v) => isPoint(v, 'x', 'y'),
  [StorageKeys.FOLDER_FLOATING_FAB_POS]: (v) => isPoint(v, 'x', 'y'),
  [StorageKeys.FOLDER_FLOATING_SIZE]: (v) => isPoint(v, 'w', 'h', 100, 10_000),
  [StorageKeys.FOLDER_CONVERSATION_SORT_MODE]: (v) => v === 'manual' || v === 'recent',
  [StorageKeys.FOLDER_PROJECT_ENABLED]: isBoolean,
  [StorageKeys.FOLDER_HIDE_ARCHIVED_CONVERSATIONS]: isBoolean,
  [StorageKeys.FOLDER_HEADER_BUTTON_ENABLED]: isBoolean,
  [StorageKeys.EXPORT_IMAGE_WIDTH]: (v) => isNumberInRange(v, 200, 8192),
  [StorageKeys.SINGLE_CONV_EXPORT_FORMAT]: (v) =>
    v === 'markdown' ||
    v === 'markdown-simple' ||
    v === 'json' ||
    v === 'json-simple' ||
    v === 'html',
  [StorageKeys.CHAT_FONT_FAMILY_ENABLED]: isBoolean,
  [StorageKeys.CHAT_FONT_FAMILY]: (v) =>
    v === 'default' || v === 'claude' || v === 'gemini' || v === 'custom',
  [StorageKeys.CHAT_CUSTOM_FONT_NAME]: (v) => typeof v === 'string' && v.length <= 200,
  [StorageKeys.CHAT_CUSTOM_FONT_FORMAT]: (v) =>
    v === '' || v === 'woff2' || v === 'woff' || v === 'ttf' || v === 'otf',
};

export function isValidBackupableSettingValue(key: string, value: unknown): boolean {
  if (RESERVED_OBJECT_KEYS.has(key) || !BACKUPABLE_KEY_SET.has(key)) return false;
  const validator = SETTING_VALIDATORS[key];
  return validator ? validator(value) : false;
}

export function getStorageArea(storageArea?: StorageAreaLike): StorageAreaLike {
  if (storageArea) {
    return storageArea;
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
    return chrome.storage.sync;
  }

  return {
    get: async (keys?: unknown) =>
      typeof keys === 'object' && keys !== null && !Array.isArray(keys)
        ? (keys as Record<string, unknown>)
        : {},
    set: async () => undefined,
    remove: async () => undefined,
  } as StorageAreaLike;
}

export function filterBackupableSyncSettings(value: unknown): BackupableSyncSettings {
  if (!isPlainObject(value)) {
    return {};
  }

  return BACKUPABLE_SYNC_SETTINGS_KEYS.reduce<BackupableSyncSettings>((acc, key) => {
    if (Object.prototype.hasOwnProperty.call(value, key) && isValidBackupableSettingValue(key, value[key])) {
      acc[key] = value[key];
    }
    return acc;
  }, {});
}

export async function loadBackupableSyncSettings(
  storageArea?: StorageAreaLike,
): Promise<BackupableSyncSettings> {
  const area = getStorageArea(storageArea);
  const result = await area.get(BACKUPABLE_SYNC_SETTINGS_DEFAULTS);
  return filterBackupableSyncSettings(result);
}

export async function exportBackupableSyncSettings(
  storageArea?: StorageAreaLike,
): Promise<SettingsExportPayload> {
  return {
    format: 'gpt-voyager.settings.v1',
    exportedAt: new Date().toISOString(),
    version: EXTENSION_VERSION,
    data: await loadBackupableSyncSettings(storageArea),
  };
}

export async function restoreBackupableSyncSettings(
  settings: unknown,
  storageArea?: StorageAreaLike,
): Promise<BackupableSyncSettings> {
  const filtered = filterBackupableSyncSettings(settings);
  if (Object.keys(filtered).length === 0) {
    return filtered;
  }

  const area = getStorageArea(storageArea);
  await area.set(filtered);
  return filtered;
}
