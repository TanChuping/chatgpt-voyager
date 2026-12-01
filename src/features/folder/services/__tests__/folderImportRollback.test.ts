import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FolderData } from '@/core/types/folder';
import type { FolderExportPayload } from '../../types/import-export';
import { FolderImportExportService as service } from '../FolderImportExportService';

function data(...ids: string[]): FolderData {
  return {
    folders: [{ id: 'f', name: 'F', instructions: 'Keep my instructions', historicalField: 17 }],
    folderContents: { f: ids.map(id => ({ conversationId: id, title: id, url: `/c/${id}`, legacyExtra: 12 })) },
    legacyTopLevel: 'old',
  } as unknown as FolderData;
}

const archive = (value: FolderData): FolderExportPayload => ({
  format: 'gpt-voyager.folders.v1', version: '2.0.0', exportedAt: '2020-01-01', data: value,
});

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('historical folder import', () => {
  it('exports instructions and leaves older folders without instructions unchanged', () => {
    const original = data('kept');
    const legacy = { ...original.folders[0] };
    delete legacy.instructions;
    original.folders.push(legacy);
    const exported = service.exportToPayload(original).data.folders;
    expect(exported[0].instructions).toBe('Keep my instructions');
    expect(exported[1]).not.toHaveProperty('instructions');
  });

  it('keeps the existing model and its exact pre-merge backup independent', async () => {
    const current = data('kept');
    const before = structuredClone(current);
    const imported = await service.importFromPayload(archive(data('new')), current, { strategy: 'merge' });
    expect(imported.success).toBe(true);
    expect(current).toEqual(before);
    expect(JSON.parse(sessionStorage.getItem('gvFolderBackup')!)).toEqual(before);
    if (imported.success) {
      expect(imported.data.data).toMatchObject({ legacyTopLevel: 'old' });
      expect(imported.data.data.folderContents.f.map(c => c.conversationId)).toEqual(['kept', 'new']);
    }
  });

  it('does not count the same conversation or folder twice in one imported file', () => {
    const imported = data('new', 'new');
    const folder = { ...imported.folders[0], id: 'added' as typeof imported.folders[0]['id'] };
    imported.folders.push(folder, folder);
    const { merged, stats } = service.mergeData(data('original'), imported);
    expect(merged.folders.filter(item => item.id === folder.id)).toHaveLength(1);
    expect(merged.folderContents.f.map(c => c.conversationId)).toEqual(['original','new']);
    expect(stats.conversationsImported).toBe(1);
  });

  it('refuses replacement when a requested safety copy cannot be written', async () => {
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new Error('test quota'); });
    const result = await service.importFromPayload(archive(data('new')), data('old'), { strategy: 'overwrite' });
    expect(result.success).toBe(false);
  });

  it('rejects a damaged conversation bucket before handing it to the folder manager', () => {
    const entry = archive(data('valid'));
    const damaged = { ...entry, data: { ...entry.data, folderContents: { f: {} } } };
    expect(service.validatePayload(damaged).success).toBe(false);
    expect(service.validatePayload(entry).success).toBe(true);
  });
});
