import { StorageKeys } from "@/core/types/common";
import { buildConversationIdFromUrl } from "@/core/utils/conversationIdentity";
import {
  type HierarchyEdit,
  editHierarchyField,
  isRecord,
} from "@/pages/content/timeline/hierarchyEdit";

let pending: Promise<void> = Promise.resolve();

// The extension-wide aggregate is shared even between tabs on different host origins.
export function queueTimelineHierarchyEdit(
  url: string,
  payload: unknown,
): Promise<void> {
  if (
    !isRecord(payload) ||
    typeof payload.turnId !== "string" ||
    !payload.turnId
  ) {
    return Promise.reject(new Error("invalid_hierarchy_edit"));
  }
  const { kind, turnId, value } = payload;
  let edit: HierarchyEdit;
  if (kind === "level" && (value === 1 || value === 2 || value === 3)) {
    edit = { kind, turnId, value };
  } else if (kind === "collapsed" && typeof value === "boolean") {
    edit = { kind, turnId, value };
  } else {
    return Promise.reject(new Error("invalid_hierarchy_edit"));
  }
  const id = buildConversationIdFromUrl(url);
  if (payload.conversationId !== id)
    return Promise.reject(new Error("stale_hierarchy_context"));
  const save = async () => {
    const key = StorageKeys.TIMELINE_HIERARCHY;
    const raw = (await chrome.storage.local.get(key))[key];
    const aggregate: unknown = raw === undefined ? { conversations: {} } : raw;
    if (!isRecord(aggregate) || !isRecord(aggregate.conversations))
      throw new Error("invalid_hierarchy");
    const rows = aggregate.conversations;
    const row = Object.hasOwn(rows, id)
      ? rows[id]
      : { levels: {}, collapsed: [] };
    if (!isRecord(row)) throw new Error("invalid_hierarchy_row");
    const field = kind === "level" ? "levels" : "collapsed";
    const previous =
      row[field] === undefined ? (kind === "level" ? {} : []) : row[field];
    const next = editHierarchyField(previous, edit);
    // Keep an explicitly emptied row: older host data may still exist underneath it.
    await chrome.storage.local.set({
      [key]: {
        ...aggregate,
        conversations: {
          ...rows,
          [id]: {
            ...row,
            [field]: next,
            conversationUrl: url,
            updatedAt: Date.now(),
          },
        },
      },
    });
  };
  const result = pending.then(save);
  pending = result.catch(() => {});
  return result;
}
