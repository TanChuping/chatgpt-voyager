import {
  LOCAL_SECTIONS,
  type LocalSection,
  type LocalSections,
  ROOT_FOLDER,
  buildFavoriteConversationAliasMap,
  canonicalJson,
  collectUniqueFavorites,
} from './model';

export interface DiffChangeItem {
  section: LocalSection;
  kind: 'removed' | 'modified' | 'note-cleared';
  id: string;
  label: string;
  detail?: string;
}

export interface SectionDiffDetail {
  removedCount: number;
  modifiedCount: number;
  noteClearedCount: number;
  samples: DiffChangeItem[];
}

export interface LocalTransferDetailedDiff {
  bySection: Partial<Record<LocalSection, SectionDiffDetail>>;
  favoriteContentConflictCount: number;
  totalRemoved: number;
  totalModified: number;
  totalNoteCleared: number;
}

const MAX_SAMPLES_PER_SECTION = 12;

function clip(value: string | undefined, limit = 48): string {
  if (!value) return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length <= limit ? normalized : `${normalized.slice(0, limit - 1)}…`;
}

function pushSample(list: DiffChangeItem[], item: DiffChangeItem): void {
  if (list.length < MAX_SAMPLES_PER_SECTION) list.push(item);
}

export function analyzeLocalTransferDiff(
  local: LocalSections,
  incoming: Partial<LocalSections>,
): LocalTransferDetailedDiff {
  const bySection: Partial<Record<LocalSection, SectionDiffDetail>> = {};
  let favoriteContentConflictCount = 0;
  let totalRemoved = 0;
  let totalModified = 0;
  let totalNoteCleared = 0;

  if (incoming.folders) {
    const samples: DiffChangeItem[] = [];
    let removedCount = 0;
    let modifiedCount = 0;
    let noteClearedCount = 0;

    const incomingFolders = new Map(incoming.folders.folders.map((f) => [f.id, f]));
    for (const localFolder of local.folders.folders) {
      const next = incomingFolders.get(localFolder.id);
      if (!next) {
        removedCount += 1;
        pushSample(samples, {
          section: 'folders',
          kind: 'removed',
          id: localFolder.id,
          label: clip(localFolder.name) || localFolder.id,
        });
        continue;
      }
      const hadInstructions = !!localFolder.instructions?.trim();
      const hasInstructions = !!next.instructions?.trim();
      if (hadInstructions && !hasInstructions) {
        noteClearedCount += 1;
        modifiedCount += 1;
        pushSample(samples, {
          section: 'folders',
          kind: 'note-cleared',
          id: localFolder.id,
          label: clip(localFolder.name) || localFolder.id,
          detail: clip(localFolder.instructions, 36),
        });
      } else if (
        localFolder.name !== next.name ||
        (localFolder.parentId ?? null) !== (next.parentId ?? null) ||
        (localFolder.instructions ?? '') !== (next.instructions ?? '') ||
        (localFolder.color ?? '') !== (next.color ?? '') ||
        Boolean(localFolder.pinned) !== Boolean(next.pinned) ||
        localFolder.sortIndex !== next.sortIndex
      ) {
        modifiedCount += 1;
        pushSample(samples, {
          section: 'folders',
          kind: 'modified',
          id: localFolder.id,
          label: localFolder.name === next.name ? clip(localFolder.name) : `${clip(localFolder.name)} → ${clip(next.name)}`,
        });
      }
    }

    const allFolderIds = new Set([
      ...Object.keys(local.folders.folderContents),
      ...Object.keys(incoming.folders.folderContents),
    ]);
    for (const bucketId of allFolderIds) {
      const localRefs = local.folders.folderContents[bucketId] ?? [];
      const nextRefs = new Map(
        (incoming.folders.folderContents[bucketId] ?? []).map((r) => [r.conversationId, r]),
      );
      for (const ref of localRefs) {
        const nextRef = nextRefs.get(ref.conversationId);
        if (!nextRef) {
          removedCount += 1;
          pushSample(samples, {
            section: 'folders',
            kind: 'removed',
            id: `${bucketId}:${ref.conversationId}`,
            label: clip(ref.title) || ref.conversationId,
            detail: bucketId === ROOT_FOLDER ? 'root' : bucketId,
          });
        } else if (
          ref.title !== nextRef.title ||
          ref.url !== nextRef.url ||
          Boolean(ref.starred) !== Boolean(nextRef.starred) ||
          Boolean(ref.customTitle) !== Boolean(nextRef.customTitle) ||
          ref.sortIndex !== nextRef.sortIndex ||
          Boolean(ref.isGem) !== Boolean(nextRef.isGem) ||
          ref.gemId !== nextRef.gemId
        ) {
          modifiedCount += 1;
          pushSample(samples, {
            section: 'folders',
            kind: 'modified',
            id: `${bucketId}:${ref.conversationId}`,
            label: ref.title === nextRef.title ? clip(ref.title) : `${clip(ref.title)} → ${clip(nextRef.title)}`,
          });
        }
      }
    }

    bySection.folders = { removedCount, modifiedCount, noteClearedCount, samples };
    totalRemoved += removedCount;
    totalModified += modifiedCount;
    totalNoteCleared += noteClearedCount;
  }

  if (incoming.favorites) {
    const samples: DiffChangeItem[] = [];
    let removedCount = 0;
    let modifiedCount = 0;

    const aliasMap = buildFavoriteConversationAliasMap(
      local.favorites.shared,
      incoming.favorites.shared,
    );
    const localUnique = collectUniqueFavorites(local.favorites, aliasMap);
    const incomingUnique = collectUniqueFavorites(incoming.favorites, aliasMap);

    for (const [key, localStar] of localUnique.entries()) {
      const displayId = key.replace('\u0000', ':');
      if (!incomingUnique.has(key)) {
        removedCount += 1;
        pushSample(samples, {
          section: 'favorites',
          kind: 'removed',
          id: localStar ? displayId : `legacy:${displayId}`,
          label: localStar ? clip(localStar.content) || localStar.turnId : displayId,
        });
        continue;
      }
      const nextStar = incomingUnique.get(key) ?? null;
      if (localStar !== null && nextStar === null) {
        modifiedCount += 1;
        if (localStar.content) favoriteContentConflictCount++;
        pushSample(samples, {
          section: 'favorites',
          kind: 'modified',
          id: displayId,
          label: clip(localStar.content) || localStar.turnId,
        });
      } else if (
        localStar !== null &&
        nextStar !== null &&
        canonicalJson(localStar) !== canonicalJson(nextStar)
      ) {
        modifiedCount += 1;
        if (localStar.content !== nextStar.content) favoriteContentConflictCount++;
        pushSample(samples, {
          section: 'favorites',
          kind: 'modified',
          id: displayId,
          label: clip(localStar.content) || localStar.turnId,
        });
      }
    }

    bySection.favorites = { removedCount, modifiedCount, noteClearedCount: 0, samples };
    totalRemoved += removedCount;
    totalModified += modifiedCount;
  }

  if (incoming.textPins) {
    const samples: DiffChangeItem[] = [];
    let removedCount = 0;
    let modifiedCount = 0;
    let noteClearedCount = 0;

    for (const [convId, localPins] of Object.entries(local.textPins)) {
      const nextPins = new Map((incoming.textPins[convId] ?? []).map((p) => [p.id, p]));
      for (const pin of localPins) {
        const nextPin = nextPins.get(pin.id);
        if (!nextPin) {
          removedCount += 1;
          pushSample(samples, {
            section: 'textPins',
            kind: 'removed',
            id: `${convId}:${pin.id}`,
            label: clip(pin.text) || pin.id,
          });
          continue;
        }
        if (pin.text?.trim() && !nextPin.text?.trim()) {
          noteClearedCount += 1;
          modifiedCount += 1;
          pushSample(samples, {
            section: 'textPins',
            kind: 'note-cleared',
            id: `${convId}:${pin.id}`,
            label: clip(pin.text) || pin.id,
          });
        } else if (canonicalJson(pin) !== canonicalJson(nextPin)) {
          modifiedCount += 1;
          pushSample(samples, {
            section: 'textPins',
            kind: 'modified',
            id: `${convId}:${pin.id}`,
            label: clip(pin.text) || pin.id,
          });
        }
      }
    }

    bySection.textPins = { removedCount, modifiedCount, noteClearedCount, samples };
    totalRemoved += removedCount;
    totalModified += modifiedCount;
    totalNoteCleared += noteClearedCount;
  }

  if (incoming.highlights) {
    const samples: DiffChangeItem[] = [];
    let removedCount = 0;
    let modifiedCount = 0;
    let noteClearedCount = 0;

    for (const [convId, localMarks] of Object.entries(local.highlights)) {
      const nextMarks = new Map((incoming.highlights[convId] ?? []).map((m) => [m.id, m]));
      for (const mark of localMarks) {
        const nextMark = nextMarks.get(mark.id);
        if (!nextMark) {
          removedCount += 1;
          pushSample(samples, {
            section: 'highlights',
            kind: 'removed',
            id: `${convId}:${mark.id}`,
            label: clip(mark.quote) || mark.id,
            detail: mark.note.trim() ? clip(mark.note, 36) : undefined,
          });
          continue;
        }
        if (mark.note.trim() && !nextMark.note.trim()) {
          noteClearedCount += 1;
          modifiedCount += 1;
          pushSample(samples, {
            section: 'highlights',
            kind: 'note-cleared',
            id: `${convId}:${mark.id}`,
            label: clip(mark.quote) || mark.id,
            detail: clip(mark.note, 36),
          });
        } else if (canonicalJson(mark) !== canonicalJson(nextMark)) {
          modifiedCount += 1;
          pushSample(samples, {
            section: 'highlights',
            kind: 'modified',
            id: `${convId}:${mark.id}`,
            label: clip(mark.quote) || mark.id,
          });
        }
      }
    }

    bySection.highlights = { removedCount, modifiedCount, noteClearedCount, samples };
    totalRemoved += removedCount;
    totalModified += modifiedCount;
    totalNoteCleared += noteClearedCount;
  }

  if (incoming.prompts) {
    const samples: DiffChangeItem[] = [];
    let removedCount = 0;
    let modifiedCount = 0;

    const nextPrompts = new Map(incoming.prompts.map((p) => [p.id, p]));
    for (const prompt of local.prompts) {
      const nextPrompt = nextPrompts.get(prompt.id);
      if (!nextPrompt) {
        removedCount += 1;
        pushSample(samples, {
          section: 'prompts',
          kind: 'removed',
          id: prompt.id,
          label: clip(prompt.name || prompt.text) || prompt.id,
        });
      } else if (canonicalJson(prompt) !== canonicalJson(nextPrompt)) {
        modifiedCount += 1;
        pushSample(samples, {
          section: 'prompts',
          kind: 'modified',
          id: prompt.id,
          label: clip(prompt.name || prompt.text) || prompt.id,
        });
      }
    }

    bySection.prompts = { removedCount, modifiedCount, noteClearedCount: 0, samples };
    totalRemoved += removedCount;
    totalModified += modifiedCount;
  }

  // Ensure every included section key has an initialized diff bucket.
  for (const key of LOCAL_SECTIONS) {
    if (key in incoming && !bySection[key]) {
      bySection[key] = { removedCount: 0, modifiedCount: 0, noteClearedCount: 0, samples: [] };
    }
  }

  return {
    bySection,
    favoriteContentConflictCount,
    totalRemoved,
    totalModified,
    totalNoteCleared,
  };
}
