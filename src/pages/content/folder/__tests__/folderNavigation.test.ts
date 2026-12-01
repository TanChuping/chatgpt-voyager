import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FolderManager } from '../manager';
import type { ConversationReference, FolderData } from '../types';

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    storage: {
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      local: { get: vi.fn(), set: vi.fn(), remove: vi.fn() },
      sync: { get: vi.fn(), set: vi.fn() },
    },
  },
}));

vi.mock('@/utils/i18n', () => ({
  getTranslationSync: (key: string) => key,
  getTranslationSyncUnsafe: (key: string) => key,
  initI18n: () => Promise.resolve(),
}));

type TestableManager = {
  data: FolderData;
  sidebarContainer: HTMLElement;
  navigateToConversationById: (folderId: string, conversationId: string) => void;
  markConversationAsRecentlyOpened: (conversationId: string) => void;
  navigateWithFullReload: (url: string) => void;
};

function createConversation(hexId: string): ConversationReference {
  return {
    conversationId: `c_${hexId}`,
    title: `Conversation ${hexId.slice(0, 6)}`,
    url: `https://chatgpt.com/c/${hexId}`,
    addedAt: Date.now(),
  };
}

function appendNativeConversation(
  hexId: string,
  onClick: (event: MouseEvent) => void,
): HTMLAnchorElement {
  const nativeRow = document.createElement('div');
  nativeRow.setAttribute('data-testid', 'conversation');

  const link = document.createElement('a');
  link.href = `/c/${hexId}`;
  link.addEventListener('click', onClick);

  nativeRow.appendChild(link);
  document.querySelector('nav')!.appendChild(nativeRow);

  return link;
}

describe('folder conversation navigation', () => {
  let manager: FolderManager | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<nav></nav>';
    window.history.replaceState({}, '', '/c/original12345678');
  });

  afterEach(() => {
    manager?.destroy();
    manager = null;
    document.body.innerHTML = '';
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses the native sidebar link when it successfully changes the conversation route', () => {
    const targetHexId = '2b6fe5971f124c03';

    manager = new FolderManager();
    const typedManager = manager as unknown as TestableManager;
    typedManager.sidebarContainer = document.querySelector('nav')!;
    typedManager.data = {
      folders: [],
      folderContents: {
        'folder-1': [createConversation(targetHexId)],
      },
    };

    const markSpy = vi
      .spyOn(typedManager, 'markConversationAsRecentlyOpened')
      .mockImplementation(() => {});
    const hardNavigateSpy = vi
      .spyOn(typedManager, 'navigateWithFullReload')
      .mockImplementation(() => {});
    const clickSpy = vi.fn((event: MouseEvent) => {
      event.preventDefault();
      window.history.pushState({}, '', `/c/${targetHexId}`);
    });

    appendNativeConversation(targetHexId, clickSpy);

    typedManager.navigateToConversationById('folder-1', `c_${targetHexId}`);
    vi.advanceTimersByTime(300);

    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(`/c/${targetHexId}`);
    expect(hardNavigateSpy).not.toHaveBeenCalled();
    expect(markSpy).not.toHaveBeenCalled();
  });

  it('falls back to hard navigation when the native click does not change the route', () => {
    const targetHexId = '7c1b4e3a9d5f2a11';

    manager = new FolderManager();
    const typedManager = manager as unknown as TestableManager;
    typedManager.sidebarContainer = document.querySelector('nav')!;
    typedManager.data = {
      folders: [],
      folderContents: {
        'folder-1': [createConversation(targetHexId)],
      },
    };

    const markSpy = vi
      .spyOn(typedManager, 'markConversationAsRecentlyOpened')
      .mockImplementation(() => {});
    const hardNavigateSpy = vi
      .spyOn(typedManager, 'navigateWithFullReload')
      .mockImplementation(() => {});
    const clickSpy = vi.fn((event: MouseEvent) => {
      event.preventDefault();
    });

    appendNativeConversation(targetHexId, clickSpy);

    typedManager.navigateToConversationById('folder-1', `c_${targetHexId}`);
    vi.advanceTimersByTime(299);
    expect(hardNavigateSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);

    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(markSpy).toHaveBeenCalledTimes(1);
    expect(markSpy).toHaveBeenCalledWith(targetHexId);
    expect(hardNavigateSpy).toHaveBeenCalledTimes(1);
    expect(hardNavigateSpy).toHaveBeenCalledWith(`https://chatgpt.com/c/${targetHexId}`);
  });
  it('does not navigate back after the user opens a different conversation during confirmation', () => {
    const target = 'abc-target';
    manager = new FolderManager();
    const nav = manager as unknown as TestableManager;
    nav.sidebarContainer = document.querySelector('nav')!;
    nav.data = { folders: [], folderContents: { f: [createConversation(target)] } };
    const hard = vi.spyOn(nav, 'navigateWithFullReload').mockImplementation(() => {});
    vi.spyOn(nav, 'markConversationAsRecentlyOpened').mockImplementation(() => {});
    appendNativeConversation(target, (event) => {
      event.preventDefault();
      window.history.pushState({}, '', `/c/${target}`);
    });
    appendNativeConversation('another-history-row', (event) => event.preventDefault());
    nav.navigateToConversationById('f', `c_${target}`);
    window.history.pushState({}, '', '/c/user-later-choice');
    vi.advanceTimersByTime(300);
    expect(hard).not.toHaveBeenCalled();
  });
});
