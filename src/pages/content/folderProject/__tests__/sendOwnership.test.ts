import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageKeys } from '@/core/types/common';
import type { FolderManager } from '../../folder/manager';
import { PLAIN_TEXT_BEFORE_SEND_EVENT } from '../../shared/plainTextInputBridge';

vi.mock('@/utils/i18n', () => ({
  getTranslationSyncUnsafe: (key: string) => key, getTranslationSync: (key: string) => key,
}));

describe('folder instruction ownership', () => {
  let stop: () => void;
  let input: HTMLTextAreaElement;
  let notes: HTMLTextAreaElement;
  beforeEach(async () => {
    vi.resetModules();
    window.history.replaceState({}, '', '/');
    document.body.innerHTML = '<form data-type="unified-composer"><textarea id="prompt-textarea" data-gv-plain-text-input="true"></textarea></form><textarea id="folder-notes"></textarea><div><button class="model-picker-container"></button></div>';
    input = document.querySelector('#prompt-textarea')!;
    notes = document.querySelector('#folder-notes')!;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 20 } as DOMRect);
    vi.mocked(chrome.storage.sync.get).mockImplementation(((_keys: unknown, cb: (v: unknown) => void) =>
      cb({ [StorageKeys.FOLDER_PROJECT_ENABLED]: true })) as typeof chrome.storage.sync.get);
    vi.mocked(chrome.storage.local.get).mockResolvedValue({ [StorageKeys.FOLDER_PROJECT_PENDING_FOLDER_ID]: 'f' });
    vi.mocked(chrome.storage.local.remove).mockResolvedValue(undefined);
    const { startFolderProject } = await import('../index');
    stop = startFolderProject({
      ensureDataLoaded: async () => {},
      getFolders: () => [{ id: 'f', name: 'F', instructions: 'Project-only guidance' }],
      addConversationToFolderFromNative: vi.fn(),
    } as unknown as FolderManager);
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.gv-fp-chip')?.dataset.selected).toBe('f'));
  });
  afterEach(() => { stop(); document.body.replaceChildren(); vi.restoreAllMocks(); });

  function send() {
    input.dispatchEvent(new CustomEvent(PLAIN_TEXT_BEFORE_SEND_EVENT, { bubbles: true, detail: { input } }));
  }

  it('leaves other textboxes untouched when Enter is pressed in an extension editor', () => {
    notes.value = 'My folder notes';
    notes.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    expect(notes.value).toBe('My folder notes');
  });

  it('does not inject the previously selected folder into an existing chat before or after route polling', () => {
    window.history.pushState({}, '', '/c/other-chat');
    input.value = 'Unrelated question';
    send();
    expect(input.value).toBe('Unrelated question');
    window.dispatchEvent(new PopStateEvent('popstate'));
    send();
    expect(input.value).toBe('Unrelated question');
  });

  it('preserves the literal marker, blank lines and changes belonging to the user on send and cleanup', () => {
    const own = 'Example\n\n[System Instructions]my sample[/System Instructions]\n\nEnd';
    input.value = own;
    send();
    expect(input.value).toContain('Project-only guidance');
    expect(input.value.endsWith(own)).toBe(true);
    input.value += '\nLater edit';
    stop();
    expect(input.value).toBe(own + '\nLater edit');
  });

  it('does not strip a user-authored marker on cleanup when no extension text was added', () => {
    input.value = 'User [System Instructions]example[/System Instructions] only.';
    stop();
    expect(input.value).toBe('User [System Instructions]example[/System Instructions] only.');
  });
});
