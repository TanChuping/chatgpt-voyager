import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderManager } from '../manager';
import type { ConversationReference, FolderData } from '../types';

vi.mock('@/utils/i18n', () => ({
  getTranslationSync: (key: string) => key, getTranslationSyncUnsafe: (key: string) => key,
  initI18n: () => Promise.resolve(),
}));

interface FolderFixture {
  data: FolderData;
  selectedConversations: Set<string>;
  multiSelectFolderId: string;
  removeConversationFromFolder(folder: string, id: string): void;
  batchDeleteConversations(): void;
  reorderOrMoveConversations(ids: string[], from: string, to: string, index: number): void;
  moveConversationToFolder(from: string, to: string, row: ConversationReference): void;
  createConversationElement(row: ConversationReference, folder: string, level: number): HTMLElement;
  setupDropZone(element: HTMLElement, folder: string): void;
  createReorderGap(folder: string, kind: 'conversation', index: number): HTMLElement;
}
function reference(title: string, starred: boolean): ConversationReference {
  return { conversationId: 'same', title, starred, customTitle: true, addedAt: 123, url: '/c/same', sortIndex: 0 };
}
function sendDrag(target: HTMLElement, name: string, transfer: unknown): void {
  const event = new Event(name, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  target.dispatchEvent(event);
}

describe('moving actual folder rows', () => {
  let manager: FolderManager;
  let fixture: FolderFixture;
  let transfer: { types: string[]; setData: (type: string, data: string) => void; getData: () => string };
  beforeEach(() => {
    manager = new FolderManager();
    fixture = manager as unknown as FolderFixture;
    fixture.data = {
      folders: [],
      folderContents: { first: [reference('First alias', false)], chosen: [reference('Chosen alias', true)], dest: [] },
    };
    Object.assign(manager, {
      saveData: vi.fn().mockResolvedValue(true),
      refresh: vi.fn(),
      syncConversationTitleFromNative: vi.fn().mockReturnValue('Server title'),
    });
    let text = '';
    transfer = { types: ['application/json'], setData: (_type, data) => { text = data; }, getData: () => text };
  });
  afterEach(() => { manager.destroy(); document.body.replaceChildren(); vi.unstubAllGlobals(); });

  it('moves the chosen reference with its local alias, star, original date and unknown fields', () => {
    const source = fixture.data.folderContents.chosen[0];
    Object.assign(source, { oldField: 17 });
    const row = fixture.createConversationElement(source, 'chosen', 0);
    const target = document.createElement('div');
    fixture.setupDropZone(target, 'dest');
    sendDrag(row, 'dragstart', transfer);
    sendDrag(target, 'drop', transfer);
    expect(fixture.data.folderContents.dest).toEqual([{ ...source, sortIndex: 0 }]);
    expect(fixture.data.folderContents.chosen).toEqual([]);
    expect(fixture.data.folderContents.first[0].title).toBe('First alias');
  });

  it('keeps both folder-specific references when the insertion gap already has that conversation', () => {
    const source = fixture.data.folderContents.chosen[0];
    const existing = reference('Destination alias', false);
    fixture.data.folderContents.dest.push(existing);
    const row = fixture.createConversationElement(source, 'chosen', 0);
    const gap = fixture.createReorderGap('dest', 'conversation', 0);
    sendDrag(row, 'dragstart', transfer);
    sendDrag(gap, 'drop', transfer);
    expect(fixture.data.folderContents.dest).toEqual([existing]);
    expect(fixture.data.folderContents.chosen).toEqual([source]);
  });

  it.each(['remove', 'batch', 'gap', 'move'])('keeps unselected duplicate metadata on %s', operation => {
    const source = fixture.data.folderContents.chosen[0];
    const hidden = { ...source, title: 'second alias', note: 'keep' };
    fixture.data.folderContents.chosen.push(structuredClone(hidden));
    fixture.selectedConversations = new Set([source.conversationId]);
    fixture.multiSelectFolderId = 'chosen';
    vi.stubGlobal('confirm', () => true);

    if (operation === 'remove') fixture.removeConversationFromFolder('chosen', source.conversationId);
    if (operation === 'batch') fixture.batchDeleteConversations();
    if (operation === 'gap') fixture.reorderOrMoveConversations([source.conversationId], 'chosen', 'dest', 0);
    if (operation === 'move') fixture.moveConversationToFolder('chosen', 'dest', source);

    expect(fixture.data.folderContents.chosen).toContainEqual(hidden);
    expect(fixture.data.folderContents.chosen).toHaveLength(operation === 'gap' ? 2 : 1);
    expect(fixture.data.folderContents.dest).toHaveLength(operation === 'move' ? 1 : 0);
  });
});
