import type { MarkerLevel } from "./types";

export type HierarchyEdit =
  | { kind: "level"; turnId: string; value: MarkerLevel }
  | { kind: "collapsed"; turnId: string; value: boolean };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function editHierarchyField(
  value: unknown,
  edit: HierarchyEdit,
): unknown {
  if (edit.kind === "collapsed") {
    if (!Array.isArray(value)) throw new Error("invalid_collapsed_markers");
    const next = value.filter((item) => item !== edit.turnId);
    if (edit.value) next.push(edit.turnId);
    return next;
  }
  if (!isRecord(value)) throw new Error("invalid_marker_levels");
  const next = { ...value, [edit.turnId]: edit.value };
  if (edit.value === 1) delete next[edit.turnId];
  return next;
}
