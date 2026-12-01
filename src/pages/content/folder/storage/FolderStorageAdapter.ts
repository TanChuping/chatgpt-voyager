/**
 * Folder Storage Adapter
 *
 * Enterprise-grade storage abstraction using Strategy Pattern
 * Provides unified interface for different storage backends
 *
 * Design Patterns:
 * - Strategy Pattern: Different storage implementations (localStorage vs browser.storage)
 * - Factory Pattern: Automatic strategy selection based on browser
 * - Adapter Pattern: Converts different storage APIs to unified interface
 *
 * Benefits:
 * - Single Responsibility: Each adapter handles one storage type
 * - Open/Closed: Easy to add new storage backends without modifying existing code
 * - Dependency Inversion: FolderManager depends on interface, not implementation
 * - Testability: Easy to mock storage in unit tests
 */
import { isSafari } from '@/core/utils/browser';
import browser from 'webextension-polyfill';

import type { FolderData } from '../types';
import { equalFolderValue, FolderEditConflict } from './mergeFolderEdits';

/** Keep legacy folder payloads permissive: old optional fields remain valid. */
export function isValidFolderData(value: unknown): value is FolderData {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<FolderData>;
  return (
    Array.isArray(candidate.folders) &&
    !!candidate.folderContents &&
    typeof candidate.folderContents === 'object' &&
    !Array.isArray(candidate.folderContents) &&
    candidate.folders.every(folder => folder && typeof folder.id === 'string' && typeof folder.name === 'string') &&
    Object.values(candidate.folderContents).every(rows => Array.isArray(rows) &&
      rows.every(row => row && typeof row.conversationId === 'string'))
  );
}

/** A failed read cannot establish that the user's folder collection is empty. */
export class FolderReadUnavailableError extends Error {}

/**
 * Unified storage interface for folder data
 * All implementations must provide async methods
 */
export interface IFolderStorageAdapter {
  /**
   * Initialize the storage adapter
   * Used for adapter-specific setup like data migration
   * @param key Storage key
   */
  init(key: string): Promise<void>;

  /**
   * Load folder data from storage
   * @returns FolderData or null if no data exists
   */
  loadData(key: string): Promise<FolderData | null>;
  loadForUpdate?(key: string): Promise<FolderData | null>;

  /**
   * Save folder data to storage
   * @param key Storage key
   * @param data Folder data to save
   * @returns true if save succeeded
   */
  saveData(key: string, data: FolderData, expected?: FolderData | null): Promise<boolean>;

  /**
   * Remove folder data from storage
   * @param key Storage key
   */
  removeData(key: string): Promise<void>;

  /**
   * Get storage backend name for debugging
   */
  getBackendName(): string;
}

/**
 * LocalStorage implementation for Chrome/Firefox/Edge
 * Synchronous localStorage API wrapped in async interface for consistency
 */
export class LocalStorageFolderAdapter implements IFolderStorageAdapter {
  protected get extensionStorage(): Pick<typeof chrome.storage.local, 'get' | 'set' | 'remove'> {
    return chrome.storage.local;
  }
  protected readonly stringStorage: boolean = false;

  async init(_key: string): Promise<void> {
    // Opening the folder manager never changes which backends hold this key.
  }

  private decodeExtension(value: unknown): unknown {
    if (!this.stringStorage || value === undefined) return value;
    if (typeof value !== 'string') throw new FolderReadUnavailableError('Unknown Safari folder value');
    return JSON.parse(value);
  }

  async loadData(key: string): Promise<FolderData | null> {
    let absentExtension = false;
    try {
      const ext = this.decodeExtension((await this.extensionStorage.get(key))[key]);
      if (isValidFolderData(ext)) return ext;
      absentExtension = ext === undefined;
    } catch { /* A readable host copy may still be displayed. */ }

    try {
      const raw = localStorage.getItem(key);
      if (raw === null && absentExtension) return null;
      if (raw !== null) {
        const host: unknown = JSON.parse(raw);
        if (isValidFolderData(host)) return host;
      }
    } catch { /* Neither an unknown value nor a failed read authorizes recovery writes. */ }
    throw new FolderReadUnavailableError('Folder storage could not be read in its original format');
  }

  private async readForWrite(key: string) {
    const extensionRaw: unknown = (await this.extensionStorage.get(key))[key];
    const extension = this.decodeExtension(extensionRaw);
    const hostRaw = localStorage.getItem(key);
    const host: unknown = hostRaw === null ? undefined : JSON.parse(hostRaw);
    if ((extension !== undefined && !isValidFolderData(extension)) ||
        (host !== undefined && !isValidFolderData(host)) ||
        (extension && host && !equalFolderValue(extension, host))) {
      throw new FolderEditConflict('Folder copies are unknown or have diverged');
    }
    const current = isValidFolderData(extension) ? extension : isValidFolderData(host) ? host : null;
    return { extensionRaw, hostRaw, current };
  }

  async loadForUpdate(key: string): Promise<FolderData | null> {
    return (await this.readForWrite(key)).current;
  }

  async saveData(key: string, data: FolderData, expected?: FolderData | null): Promise<boolean> {
    try {
      const { current, hostRaw, extensionRaw } = await this.readForWrite(key);
      if (expected !== undefined && !equalFolderValue(current, expected)) {
        throw new FolderEditConflict('Folder data changed before save');
      }
      const serialized = JSON.stringify(data);
      const writeExtension = extensionRaw !== undefined || current === null;
      const writeHost = hostRaw !== null || (current === null && !this.stringStorage);
      const extensionValue = this.stringStorage ? serialized : data;
      if (writeExtension) await this.extensionStorage.set({ [key]: extensionValue });
      try {
        if (localStorage.getItem(key) !== hostRaw) throw new FolderEditConflict('Host data changed');
        if (writeHost) localStorage.setItem(key, serialized);
      } catch (error) {
        // A failed second backend must not leave the first one ahead. Never
        // roll back a subsequently edited extension value.
        if (writeExtension && equalFolderValue((await this.extensionStorage.get(key))[key], extensionValue)) {
          if (extensionRaw === undefined) await this.extensionStorage.remove(key);
          else await this.extensionStorage.set({ [key]: extensionRaw });
        }
        throw error;
      }
      return (!writeHost || localStorage.getItem(key) === serialized) &&
        (!writeExtension || equalFolderValue((await this.extensionStorage.get(key))[key], extensionValue));
    } catch (error) {
      if (error instanceof FolderEditConflict) throw error;
      console.error('[FolderStorageAdapter] Failed to save data:', error);
      return false;
    }
  }

  async removeData(key: string): Promise<void> {
    localStorage.removeItem(key);
  }

  getBackendName(): string { return 'localStorage'; }
}

/** Safari has historically stored a JSON string in browser.storage.local. */
export class SafariFolderAdapter extends LocalStorageFolderAdapter {
  protected readonly stringStorage: boolean = true;
  protected get extensionStorage(): Pick<typeof chrome.storage.local, 'get' | 'set' | 'remove'> {
    return browser.storage.local as unknown as typeof chrome.storage.local;
  }

  async removeData(key: string): Promise<void> {
    await browser.storage.local.remove(key);
  }

  getBackendName(): string { return 'browser.storage.local (Safari)'; }
}

/**
 * Factory function to create appropriate storage adapter
 * Automatically selects based on browser detection
 *
 * Strategy Selection:
 * - Safari 鈫?SafariFolderAdapter (browser.storage.local)
 * - Others 鈫?LocalStorageFolderAdapter (localStorage)
 *
 * @returns Storage adapter instance
 */
export function createFolderStorageAdapter(): IFolderStorageAdapter {
  if (isSafari()) {
    console.log('[FolderStorage] Using SafariFolderAdapter (browser.storage.local)');
    return new SafariFolderAdapter();
  }

  console.log('[FolderStorage] Using LocalStorageFolderAdapter (localStorage)');
  return new LocalStorageFolderAdapter();
}
