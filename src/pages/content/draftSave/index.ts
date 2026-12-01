/**
 * Draft Auto-Save Module
 *
 * Automatically saves input box content as a draft and restores it
 * when the user returns to the same conversation after page refresh
 * or accidental tab close.
 *
 * - Drafts are keyed by conversation URL path
 * - Saved to chrome.storage.local (persists across sessions)
 * - Cleared when a message is sent
 * - Controlled by the `gvDraftAutoSave` storage setting
 *
 * ARCHITECTURE:
 * - Observer and listeners are ONLY active when the feature is enabled
 * - When disabled, no DOM observation or event handling occurs
 * - Storage listener remains active to respond to setting changes
 */
import { StorageKeys } from '@/core/types/common';
import { isExtensionContextInvalidatedError } from '@/core/utils/extensionContext';

import { canConfirmPageRoute, findActivePageScope } from '../shared/activePage';
import { findChatInput } from '../chatInput';
import { stripInstructionBlock } from '../folderProject/instructionBlock';
import { setInputText } from '../utils/inputHelper';

// ============================================================================
// Constants
// ============================================================================

const LOG_PREFIX = '[DraftSave]';

/** Storage key prefix for draft entries in chrome.storage.local */
const DRAFT_STORAGE_PREFIX = 'gvDraft_';

/** Maximum number of drafts to keep (oldest are pruned) */
const MAX_DRAFTS = 5;

/** Debounce delay for saving drafts (ms) */
const SAVE_DEBOUNCE_MS = 1000;

/** Only run pruneOldDrafts every N saves to avoid reading all storage too often */
const PRUNE_EVERY_N_SAVES = 10;

/** Delay before restoring a draft to ensure input is ready (ms) */
const RESTORE_DELAY_MS = 500;

/** Interval to check if a message was sent and clear draft (ms) */
const SEND_CHECK_INTERVAL_MS = 1000;

// ============================================================================
// State
// ============================================================================

let isEnabled = false;
let observer: MutationObserver | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let sendCheckTimer: ReturnType<typeof setInterval> | null = null;
let urlCheckTimer: ReturnType<typeof setInterval> | null = null;
type DraftRecord = Record<string, unknown> & { content: string; timestamp?: number; path?: string };
type DraftOwner = { path: string; observed?: DraftRecord | null };

let currentDraft: DraftOwner = { path: '' };
let storageTail: Promise<void> = Promise.resolve();
let currentScope: Document | HTMLElement | null = null;
let stagedInput: { input: HTMLElement; scope: Document | HTMLElement; content: string } | null = null;
let restoringInput: HTMLElement | null = null;
let pendingDraft: { owner: DraftOwner; content: string; input: HTMLElement } | null = null;
let routeRevision = 0;
let saveCount = 0;
// An edited legacy row can lack a timestamp. Preserve that shape and remember
// at most the five most recent such edits for this document's pruning pass.
const recentUndated = new Map<string, { content: string; time: number }>();
let storageListener:
  | ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
  | null = null;
let inputListener: ((event: Event) => void) | null = null;
let attachedInput: HTMLElement | null = null;
let hasRestoredForCurrentPath = false;
let started = false;
let lifecycleGeneration = 0;
const pendingLifecycleTimers = new Set<ReturnType<typeof setTimeout>>();

function isActiveGeneration(generation: number): boolean {
  return started && lifecycleGeneration === generation;
}

function scheduleLifecycleTimer(generation: number, callback: () => void, delay: number): void {
  const timer = setTimeout(() => {
    pendingLifecycleTimers.delete(timer);
    if (isActiveGeneration(generation)) callback();
  }, delay);
  pendingLifecycleTimers.add(timer);
}

function clearLifecycleTimers(): void {
  for (const timer of pendingLifecycleTimers) clearTimeout(timer);
  pendingLifecycleTimers.clear();
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Get the conversation path for use as a draft key.
 * Strips hash and query, keeps the path.
 * e.g. "/c/abc123" (query strings and hashes are already excluded)
 */
function getConversationPath(): string {
  return window.location.pathname;
}

/**
 * Get the storage key for a conversation path.
 */
function getDraftStorageKey(path: string): string {
  return `${DRAFT_STORAGE_PREFIX}${path}`;
}

/**
 * Get the text content of the chat input.
 */
function getInputText(input: HTMLElement): string {
  if (input instanceof HTMLTextAreaElement) {
    return input.value;
  }
  return input.innerText ?? input.textContent ?? '';
}

/**
 * Check if input content is effectively empty.
 */
function isInputEffectivelyEmpty(input: HTMLElement): boolean {
  const text = getInputText(input).trim();
  if (text.length === 0) return true;

  // Check if the text is just placeholder text
  const richTextarea = input.closest('rich-textarea');
  const placeholders = [
    input.getAttribute('data-placeholder'),
    input.getAttribute('aria-placeholder'),
    input.getAttribute('placeholder'),
    richTextarea?.getAttribute('data-placeholder'),
    richTextarea?.getAttribute('aria-placeholder'),
    richTextarea?.getAttribute('placeholder'),
  ].filter((v): v is string => Boolean(v));

  return placeholders.some((p) => p.trim() === text);
}

// ============================================================================
// Draft Storage Operations
// ============================================================================

/** Queue reads and mutations from this document in the order they were requested.
 * Clearing and pruning wait for Chrome's completion callback before the next write. */
function inDraftOrder<T>(operation: () => Promise<T>): Promise<T> {
  const task = storageTail.then(operation);
  storageTail = task.then(() => {}, () => {});
  return task;
}

function storageResult<T>(run: (done: (result: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    run(result => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(result);
    });
  });
}

function readRows(keys: string | string[] | null): Promise<Record<string, unknown>> {
  return storageResult(done => chrome.storage.local.get(keys, done));
}

function reportStorageFailure(error: unknown): void {
  if (!isExtensionContextInvalidatedError(error)) console.warn(LOG_PREFIX, 'Draft storage failed:', error);
}

function isDraftRecord(value: unknown, key: string): value is DraftRecord {
  if (!key.startsWith(DRAFT_STORAGE_PREFIX + '/') || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.content === 'string' &&
    (!('path' in row) || typeof row.path === 'string' && key === getDraftStorageKey(row.path)) &&
    (!('timestamp' in row) || typeof row.timestamp === 'number' && Number.isFinite(row.timestamp));
}

function sameRecord(a: unknown, b: DraftRecord): boolean {
  // chrome.storage.local supplies JSON data. Also retain a row whose metadata
  // changed while a clear/prune was waiting, even if its text stayed the same.
  return JSON.stringify(a) === JSON.stringify(b);
}

function saveDraft(owner: DraftOwner, content: string): void {
  const sanitized = stripInstructionBlock(content).trim();
  if (!sanitized) {
    removeDraft(owner);
    return;
  }
  void inDraftOrder(async () => {
    const key = getDraftStorageKey(owner.path);
    const current = (await readRows(key))[key];
    if (current !== undefined && !isDraftRecord(current, key)) return;
    if (owner.observed !== undefined && current?.content !== owner.observed?.content) return;

    const data: DraftRecord = current
      ? { ...current, content: sanitized }
      : { content: sanitized, path: owner.path, timestamp: Date.now() };
    if (current && 'timestamp' in current) data.timestamp = Date.now();
    await storageResult<void>(done => chrome.storage.local.set({ [key]: data }, done));
    owner.observed = data;
    recentUndated.delete(key);
    if (data.timestamp === undefined) {
      recentUndated.set(key, { content: sanitized, time: Date.now() });
      for (const oldest of recentUndated.keys()) {
        if (recentUndated.size <= MAX_DRAFTS) break;
        recentUndated.delete(oldest);
      }
    }
    if (++saveCount % PRUNE_EVERY_N_SAVES === 0) await pruneOldDrafts();
  }).catch(reportStorageFailure);
}

function removeDraft(owner: DraftOwner): void {
  void inDraftOrder(async () => {
    const key = getDraftStorageKey(owner.path);
    const current = (await readRows(key))[key];
    if (!owner.observed || !isDraftRecord(current, key) || !sameRecord(current, owner.observed)) return;
    await storageResult<void>(done => chrome.storage.local.remove(key, done));
    owner.observed = null;
    recentUndated.delete(key);
  }).catch(reportStorageFailure);
}

async function loadDraft(owner: DraftOwner): Promise<string | null> {
  try {
    return await inDraftOrder(async () => {
      const key = getDraftStorageKey(owner.path);
      const raw = (await readRows(key))[key];
      if (raw === undefined) owner.observed = null;
      if (isDraftRecord(raw, key)) owner.observed = raw;
      // Preserve the historical read contract independently of write ownership.
      return raw && typeof raw === 'object' && 'content' in raw && typeof raw.content === 'string'
        ? raw.content : null;
    });
  } catch (error) {
    reportStorageFailure(error);
    return null;
  }
}

async function pruneOldDrafts(): Promise<void> {
  const items = await readRows(null);
  const known = Object.entries(items).filter((entry): entry is [string, DraftRecord] =>
    isDraftRecord(entry[1], entry[0]));
  if (known.length <= MAX_DRAFTS) return;
  const lastEdit = ([key, row]: [string, DraftRecord]): number => {
    if (row.timestamp !== undefined) return row.timestamp;
    const recent = recentUndated.get(key);
    return recent?.content === row.content ? recent.time : 0;
  };
  known.sort((a, b) => lastEdit(a) - lastEdit(b));
  const oldest = known.slice(0, known.length - MAX_DRAFTS);
  const latest = await readRows(oldest.map(([key]) => key));
  const keys = oldest.filter(([key, row]) => sameRecord(latest[key], row)).map(([key]) => key);
  if (keys.length) await storageResult<void>(done => chrome.storage.local.remove(keys, done));
}

// ============================================================================
// Input Monitoring
// ============================================================================

/**
 * Handle input changes with debounce.
 */
function flushPendingDraft(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const draft = pendingDraft;
  pendingDraft = null;
  if (!draft) return;
  // A native send can clear the same editor without an input event.
  const sent = draft.owner === currentDraft && isConfirmedPage() &&
    currentScope?.contains(draft.input) && attachedInput === draft.input && isInputEffectivelyEmpty(draft.input);
  saveDraft(draft.owner, sent ? '' : draft.content);
}

function isConfirmedPage(): boolean {
  return currentScope !== null && currentDraft.path === getConversationPath() && findActivePageScope() === currentScope;
}

function queueDraft(input: HTMLElement, content: string): void {
  if (pendingDraft && pendingDraft.owner !== currentDraft) flushPendingDraft();
  if (saveTimer) clearTimeout(saveTimer);
  routeRevision++;
  hasRestoredForCurrentPath = true;
  pendingDraft = { owner: currentDraft, input, content };
  saveTimer = setTimeout(flushPendingDraft, SAVE_DEBOUNCE_MS);
}

/**
 * Attach input listener to the chat input.
 */
function attachInputListener(input: HTMLElement): void {
  if (attachedInput === input) return;

  detachInputListener();

  inputListener = () => {
    if (input === restoringInput) return;
    const scope = findActivePageScope();
    if (!scope?.contains(input)) return;
    reconcilePage(lifecycleGeneration, scope);
    const content = getInputText(input);
    if (scope === currentScope) {
      // A late positive input still belongs to the confirmed old shell.
      // An empty editor during a partial transition cannot prove a send.
      if (currentDraft.path === getConversationPath() || content.trim()) queueDraft(input, content);
    } else {
      stagedInput = { input, scope, content };
    }
  };
  input.addEventListener('input', inputListener, { capture: true });
  attachedInput = input;
}

/**
 * Detach input listener.
 */
function detachInputListener(): void {
  if (attachedInput && inputListener) {
    attachedInput.removeEventListener('input', inputListener, { capture: true });
  }
  attachedInput = null;
  inputListener = null;
}

// ============================================================================
// Send Detection
// ============================================================================

/**
 * Start polling to detect when a message is sent.
 * When the input becomes empty after having content, the draft is cleared.
 */
function startSendDetection(generation: number): void {
  if (sendCheckTimer) return;

  let previousPath = getConversationPath();
  let previousInput: HTMLElement | null = null;
  let wasNonEmpty = false;

  sendCheckTimer = setInterval(() => {
    if (!isActiveGeneration(generation) || !isEnabled) return;
    if (!isConfirmedPage()) {
      previousInput = null;
      wasNonEmpty = false;
      return;
    }
    const input = findChatInput();
    if (!input || !currentScope?.contains(input)) return;

    const empty = isInputEffectivelyEmpty(input);

    const path = getConversationPath();
    if (previousPath === path && previousInput === input && wasNonEmpty && empty) {
      // Input went from non-empty to empty 鈥?message was likely sent
      removeDraft(currentDraft);
    }
    wasNonEmpty = !empty;
    previousInput = input;
    previousPath = path;
  }, SEND_CHECK_INTERVAL_MS);
}

/**
 * Stop send detection polling.
 */
function stopSendDetection(): void {
  if (sendCheckTimer) {
    clearInterval(sendCheckTimer);
    sendCheckTimer = null;
  }
}

// ============================================================================
// Draft Restoration
// ============================================================================

/**
 * Attempt to restore a draft for the current conversation.
 */
async function restoreDraft(generation: number): Promise<void> {
  if (!isConfirmedPage() || hasRestoredForCurrentPath) return;
  const path = currentDraft.path;

  const revision = routeRevision;
  const isCurrent = () => isActiveGeneration(generation) && isEnabled &&
    revision === routeRevision && path === currentDraft.path && isConfirmedPage();
  const savedContent = await loadDraft(currentDraft);
  if (!isCurrent()) return;
  const content = savedContent ? stripInstructionBlock(savedContent).trim() : null;
  if (!content) {
    hasRestoredForCurrentPath = true;
    return;
  }

  // Wait for the input to be available
  const tryRestore = (attempts: number) => {
    if (!isCurrent()) return;
    const input = findChatInput();
    if (input && isInputEffectivelyEmpty(input)) {
      restoringInput = input;
      try {
        setInputText(input, content);
        hasRestoredForCurrentPath = true;
      } finally {
        restoringInput = null;
      }
      return;
    }

    if (input && !isInputEffectivelyEmpty(input)) {
      // Input already has content (user typed something), don't overwrite
      hasRestoredForCurrentPath = true;
      return;
    }

    if (attempts > 0) {
      scheduleLifecycleTimer(generation, () => tryRestore(attempts - 1), RESTORE_DELAY_MS);
    }
  };

  tryRestore(5);
}

// ============================================================================
// URL Change Detection
// ============================================================================

/**
 * Watch for URL changes (SPA navigation) and restore drafts.
 */
function reconcilePage(generation: number, scope = findActivePageScope()): void {
  const path = getConversationPath();
  if (!scope || (path === currentDraft.path && scope === currentScope)) return;
  if (!canConfirmPageRoute(currentScope, scope, path !== currentDraft.path)) return;
  flushPendingDraft();
  currentDraft = { path };
  currentScope = scope;
  routeRevision++;
  hasRestoredForCurrentPath = false;
  const staged = stagedInput;
  stagedInput = null;
  if (staged?.scope === scope && scope.contains(staged.input)) {
    queueDraft(staged.input, staged.content);
  }
  scheduleLifecycleTimer(generation, () => void restoreDraft(generation), RESTORE_DELAY_MS);
}

function startUrlWatcher(generation: number): void {
  if (urlCheckTimer) return;
  urlCheckTimer = setInterval(() => {
    if (isActiveGeneration(generation) && isEnabled) reconcilePage(generation);
  }, 500);
}

/**
 * Stop URL watcher.
 */
function stopUrlWatcher(): void {
  if (urlCheckTimer) {
    clearInterval(urlCheckTimer);
    urlCheckTimer = null;
  }
}

// ============================================================================
// Observer Management
// ============================================================================

/**
 * Setup observer to watch for dynamically added input elements.
 */
function setupObserver(generation: number): void {
  if (observer) return;

  observer = new MutationObserver(() => {
    if (!isActiveGeneration(generation) || !isEnabled) return;
    reconcilePage(generation);
    const input = findChatInput();
    if (input) {
      attachInputListener(input);
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributeFilter: ['data-app-shell-active-page'],
  });
}

/**
 * Disconnect the observer.
 */
function disconnectObserver(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
}

// ============================================================================
// Feature Enable/Disable
// ============================================================================

/**
 * Enable the feature.
 */
function enableFeature(generation: number): void {
  if (!isActiveGeneration(generation) || isEnabled) return;

  isEnabled = true;
  currentScope = findActivePageScope();
  currentDraft = { path: getConversationPath() };
  routeRevision++;
  hasRestoredForCurrentPath = false;

  // Attach to existing input
  const input = findChatInput();
  if (input) {
    attachInputListener(input);
  }

  setupObserver(generation);
  startSendDetection(generation);
  startUrlWatcher(generation);

  // Restore draft for the current page
  void restoreDraft(generation);
}

/**
 * Disable the feature.
 */
function disableFeature(): void {
  isEnabled = false;
  routeRevision++;
  flushPendingDraft();
  currentScope = null;
  stagedInput = null;

  detachInputListener();
  disconnectObserver();
  stopSendDetection();
  stopUrlWatcher();
  clearLifecycleTimers();
}

// ============================================================================
// Storage & Initialization
// ============================================================================

/**
 * Load the enabled state from storage.
 */
async function loadSettings(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (!chrome.storage?.sync?.get) {
        resolve(false);
        return;
      }
      chrome.storage.sync.get({ [StorageKeys.DRAFT_AUTO_SAVE]: false }, (result) => {
        const enabled = result?.[StorageKeys.DRAFT_AUTO_SAVE] === true;
        resolve(enabled);
      });
    } catch (error) {
      if (isExtensionContextInvalidatedError(error)) {
        resolve(false);
        return;
      }
      console.warn(LOG_PREFIX, 'Failed to load settings:', error);
      resolve(false);
    }
  });
}

/**
 * Setup storage change listener.
 */
function setupStorageListener(generation: number): void {
  if (storageListener) return;

  storageListener = (changes, areaName) => {
    if (!isActiveGeneration(generation)) return;
    if (areaName !== 'sync') return;
    if (!(StorageKeys.DRAFT_AUTO_SAVE in changes)) return;

    const newValue = changes[StorageKeys.DRAFT_AUTO_SAVE].newValue === true;

    if (newValue && !isEnabled) {
      enableFeature(generation);
    } else if (!newValue && isEnabled) {
      disableFeature();
    }
  };

  try {
    chrome.storage?.onChanged?.addListener(storageListener);
  } catch (error) {
    if (isExtensionContextInvalidatedError(error)) return;
    console.warn(LOG_PREFIX, 'Failed to setup storage listener:', error);
  }
}

/**
 * Cleanup all resources.
 */
export function stopDraftSave(): void {
  started = false;
  lifecycleGeneration += 1;
  disableFeature();

  if (storageListener) {
    try {
      chrome.storage?.onChanged?.removeListener(storageListener);
    } catch {
      // Ignore cleanup errors
    }
    storageListener = null;
  }
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Initialize the draft auto-save module.
 * @returns A cleanup function to be called on unmount
 */
export async function startDraftSave(): Promise<() => void> {
  if (started) return stopDraftSave;
  started = true;
  const generation = ++lifecycleGeneration;
  setupStorageListener(generation);

  const initialEnabled = await loadSettings();
  if (!isActiveGeneration(generation)) return stopDraftSave;
  if (initialEnabled) {
    enableFeature(generation);
  }

  return stopDraftSave;
}
