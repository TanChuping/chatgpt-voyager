import { StorageKeyMissingError } from '@/core/errors/AppError';
import { ChromeLocalStorageService } from '@/core/services/StorageService';
import { StorageKeys } from '@/core/types/common';
import { canonicalJson } from '@/features/localTransfer/model';

export const promptKeys = [
  StorageKeys.PROMPT_ITEMS, StorageKeys.PROMPT_PANEL_LOCKED,
  StorageKeys.PROMPT_PANEL_POSITION, StorageKeys.PROMPT_TRIGGER_POSITION,
] as const;
export type PromptKey = (typeof promptKeys)[number];

type Source = 'host' | 'extension' | 'absent';
export interface PromptSnapshot { source: Source; value: unknown }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validate(key: PromptKey, value: unknown): void {
  let valid: boolean;
  if (key === StorageKeys.PROMPT_ITEMS) {
    valid = Array.isArray(value) && value.every(row => record(row) &&
      typeof row.id === 'string' && typeof row.text === 'string' &&
      (row.tags === undefined || (Array.isArray(row.tags) && row.tags.every(tag => typeof tag === 'string'))) &&
      (row.name === undefined || typeof row.name === 'string'));
  } else if (key === StorageKeys.PROMPT_PANEL_LOCKED) {
    valid = typeof value === 'boolean';
  } else {
    const [x,y] = key === StorageKeys.PROMPT_PANEL_POSITION ? ['left','top'] : ['right','bottom'];
    valid = record(value) && Number.isFinite(value[x]) && Number.isFinite(value[y]);
  }
  if (!valid) throw new Error('Unsupported stored prompt format');
}

/** One instance per mounted panel. An acknowledged missing extension key
 * permits the host read. An unavailable extension area cannot prove absence. */
export class PromptOriginStorage {
  private readonly extension = new ChromeLocalStorageService();
  private readonly shown = new Map<PromptKey, PromptSnapshot>();

  snapshot(key: PromptKey): PromptSnapshot | undefined { return this.shown.get(key); }

  async read(key: PromptKey): Promise<PromptSnapshot> {
    const result = await this.extension.get<unknown>(key);
    if (result.success) {
      validate(key, result.data);
      return { source: 'extension', value: result.data };
    }
    if (!(result.error instanceof StorageKeyMissingError)) throw result.error;
    const raw = localStorage.getItem(key);
    if (raw === null) return { source: 'absent', value: undefined };
    const value: unknown = JSON.parse(raw);
    validate(key, value);
    return { source: 'host', value };
  }

  remember(key: PromptKey, snapshot: PromptSnapshot): void {
    this.shown.set(key, snapshot);
  }

  async write(key: PromptKey, next: unknown, base = this.snapshot(key)): Promise<boolean> {
    if (!base) return false;
    const commit = async () => {
      const current = await this.read(key);
      if (base.source !== current.source || canonicalJson(base.value) !== canonicalJson(current.value)) return false;
      const coords = key === StorageKeys.PROMPT_TRIGGER_POSITION || key === StorageKeys.PROMPT_PANEL_POSITION;
      const value = coords && record(next) && record(current.value) ? { ...current.value, ...next } : next;
      validate(key, value);
      const source = current.source === 'host' ? 'host' : 'extension';
      if (source === 'host') {
        const raw = localStorage.getItem(key);
        if (raw === null || canonicalJson(JSON.parse(raw)) !== canonicalJson(current.value)) return false;
        localStorage.setItem(key, JSON.stringify(value));
      } else {
        const result = await this.extension.set(key, value);
        if (!result.success) return false;
      }
      this.remember(key, { source, value });
      return true;
    };
    try {
      return navigator.locks ? await navigator.locks.request('gpt-voyager.prompt-write:' + key, commit) : await commit();
    } catch { return false; }
  }
}
