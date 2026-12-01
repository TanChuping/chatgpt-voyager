import { expect, it } from 'vitest';

import type { ConversationId, FolderId } from '@/core/types/common';
import type { ConversationReference, Folder } from '@/core/types/folder';

import { mergeFolderData } from './merge';

// Helper to create test folder
function createFolder(id: string, name: string, updatedAt: number): Folder {
  return {
    id: id as FolderId,
    name,
    parentId: null,
    isExpanded: true,
    createdAt: 1000,
    updatedAt,
  };
}

// Helper to create test conversation reference
function createConvo(
  conversationId: string,
  title: string,
  addedAt: number,
  extras?: Partial<ConversationReference>,
): ConversationReference {
  return {
    conversationId: conversationId as ConversationId,
    title,
    url: `/c/${conversationId}`,
    addedAt,
    ...extras,
  };
}

it('retains independent folders and takes the newer overlapping folder', () => {
  const local = createFolder('a', 'Old name', 1);
  const updated = createFolder('a', 'Renamed', 2);
  const other = createFolder('b', 'Other folder', 3);
  const result = mergeFolderData(
    { folders: [local], folderContents: {} },
    { folders: [updated, other], folderContents: {} },
  );
  expect(result.folders).toEqual(expect.arrayContaining([updated, other]));
  expect(result.folders).toHaveLength(2);
});

it.each([undefined, false])(
  'merges renamed rows and respects an absent or explicit cloud star (%s)',
  (star) => {
    const folder = createFolder('f', 'Folder', 1);
    const selected = createConvo('selected', 'Old title', 1, { starred: true });
    const renamed = createConvo('selected', 'New title', 1, {
      customTitle: true,
      ...(star === undefined ? {} : { starred: star }),
    });
    const left = createConvo('left', 'Local row', 2);
    const right = createConvo('right', 'Cloud row', 3);
    const result = mergeFolderData(
      { folders: [folder], folderContents: { f: [selected, left] } },
      { folders: [folder], folderContents: { f: [renamed, right] } },
    );
    expect(result.folderContents.f).toHaveLength(3);
    expect(result.folderContents.f).toEqual(
      expect.arrayContaining([{ ...renamed, starred: star ?? true }, left, right]),
    );
  },
);
