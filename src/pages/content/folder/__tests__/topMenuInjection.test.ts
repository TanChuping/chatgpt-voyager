import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FolderManager } from '../manager';

vi.mock('@/utils/i18n', () => ({
  getTranslationSync: (key: string) => key,
  getTranslationSyncUnsafe: (key: string) => key,
  initI18n: () => Promise.resolve(),
}));

describe('opening the header move-to-folder dialog', () => {
  let manager: FolderManager;
  let showDialog: ReturnType<typeof vi.fn>;
  let originalTitle: string;

  beforeEach(() => {
    originalTitle = document.title;
    document.title = 'ChatGPT';
    window.history.replaceState({}, '', '/c/abc-123');
    manager = new FolderManager();
    showDialog = vi.fn();
    Object.assign(manager, { showMoveToFolderDialog: showDialog });
  });

  afterEach(() => {
    manager.destroy();
    document.body.replaceChildren();
    document.title = originalTitle;
    window.history.replaceState({}, '', '/');
  });

  const addTitle = (text: string) => {
    const title = document.createElement('span');
    title.dataset.testid = 'conversation-title';
    title.textContent = text;
    document.body.append(title);
  };

  it.each(['/', '/app', '/app/', '/app/short', '/app/legacy-conversation-id'])(
    'does not open a dialog for a non-conversation route %s', (path) => {
      window.history.replaceState({}, '', path);
      expect(manager.openMoveToFolderDialogForCurrentConversation()).toBe(false);
      expect(showDialog).not.toHaveBeenCalled();
    },
  );

  it.each(['/c/abc-123', '/g/g-demo/c/abc-123', '/fr/c/abc-123'])(
    'reads the conversation and title from %s', (path) => {
      window.history.replaceState({}, '', path);
      addTitle('Example title');
      expect(manager.openMoveToFolderDialogForCurrentConversation()).toBe(true);
      expect(showDialog).toHaveBeenCalledWith('abc-123', 'Example title', window.location.href);
    },
  );

  it('uses the document title after removing the ChatGPT suffix', () => {
    document.title = 'Example title - ChatGPT';
    manager.openMoveToFolderDialogForCurrentConversation();
    expect(showDialog).toHaveBeenCalledWith('abc-123', 'Example title', window.location.href);
  });

  it('uses the fallback when the default product title is the only title', () => {
    manager.openMoveToFolderDialogForCurrentConversation();
    expect(showDialog).toHaveBeenCalledWith('abc-123', 'Untitled', window.location.href);
  });

  it.each(['New chat', '新对话', '新對話', '新しいチャット', '새 채팅', 'Nuevo chat',
    'Nouveau chat', 'Novo chat', 'Новый чат', 'محادثة جديدة'])(
    'ignores the new-chat placeholder %s', (placeholder) => {
      addTitle(placeholder);
      manager.openMoveToFolderDialogForCurrentConversation();
      expect(showDialog).toHaveBeenCalledWith('abc-123', 'Untitled', window.location.href);
    },
  );

  it('uses the next header title after a product placeholder', () => {
    addTitle('ChatGPT');
    const header = document.createElement('header');
    header.innerHTML = '<h1>Actual title</h1>';
    document.body.append(header);
    manager.openMoveToFolderDialogForCurrentConversation();
    expect(showDialog).toHaveBeenCalledWith('abc-123', 'Actual title', window.location.href);
  });

  it('does not save the rendered answer heading as the conversation title', () => {
    const main = document.createElement('main');
    main.innerHTML = '<article data-message-author-role="assistant"><h1>Answer body heading</h1></article>';
    document.body.append(main);
    document.title = 'Actual chat title - ChatGPT';
    manager.openMoveToFolderDialogForCurrentConversation();
    expect(showDialog).toHaveBeenCalledWith('abc-123', 'Actual chat title', window.location.href);
  });
  it('ignores retained pages and hidden title candidates on the active page', () => {
    document.body.innerHTML = `
      <div data-app-shell-active-page="false"><header><h1>Earlier chat</h1></header></div>
      <div data-app-shell-active-page="true">
        <main><h1>Heading in answer</h1></main>
        <span data-testid="conversation-title" style="visibility:hidden">Hidden title</span>
      </div>`;
    document.title = 'Current Chat';
    manager.openMoveToFolderDialogForCurrentConversation();
    expect(showDialog).toHaveBeenCalledWith('abc-123', 'Current Chat', window.location.href);
  });
});
