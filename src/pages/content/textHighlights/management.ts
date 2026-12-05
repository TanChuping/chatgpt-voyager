import { HIGHLIGHTS_PREFIX, type TextHighlight } from './anchors';

export const CHANGED = 'gv:highlights-changed';
export const isPermanent = (id: string) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id);
export const deleted = (id: string) => {
  try {
    return localStorage.getItem('gv:highlight-deleted:' + id) === '1';
  } catch {
    return false;
  }
};
function raw(id: string): TextHighlight[] {
  const all = JSON.parse(localStorage.getItem(HIGHLIGHTS_PREFIX + id) ?? '[]');
  if (!Array.isArray(all)) throw Error();
  return all;
}
function store(id: string, all: TextHighlight[]) {
  localStorage.setItem(HIGHLIGHTS_PREFIX + id, JSON.stringify(all));
  window.dispatchEvent(new Event(CHANGED));
}
function check(all: TextHighlight[], expected: TextHighlight[]) {
  const selected = new Map(expected.map((r) => [r.id, r]));
  if (selected.size !== expected.length) throw Error();
  const seen = new Set<string>();
  for (const record of all) {
    if (!selected.has(record?.id)) continue;
    if (seen.has(record.id) || JSON.stringify(record) !== JSON.stringify(selected.get(record.id)))
      throw Error();
    seen.add(record.id);
  }
  if (seen.size !== expected.length) throw Error();
  return seen;
}
export function manage(id: string, records: TextHighlight[], note?: string) {
  const all = raw(id),
    ids = check(all, records);
  store(
    id,
    note === undefined
      ? all.filter((r) => !ids.has(r?.id))
      : all.map((r) => (ids.has(r?.id) ? { ...r, note, updatedAt: Date.now() } : r)),
  );
}
export function restore(id: string, r: TextHighlight) {
  const all = raw(id);
  if (all.some((x) => x?.id === r.id) || !missing(all, [r]).length) throw Error();
  store(id, [...all, r]);
}
function missing(all: TextHighlight[], records: TextHighlight[]) {
  return records.filter(
    (r) =>
      !all.some((x) => x?.messageId === r.messageId && x.start === r.start && x.quote === r.quote),
  );
}
export const additions = (id: string, records: TextHighlight[]) => missing(raw(id), records);
export function copy(
  source: string,
  target: string,
  records: TextHighlight[],
  title?: string,
  automatic = false,
) {
  if (!isPermanent(target) || target === source || deleted(target)) throw Error();
  if (automatic && localStorage.getItem(HIGHLIGHTS_PREFIX + target) !== null) return;
  const all = raw(target);
  check(raw(source), records);
  const added = missing(all, records).map((r) => ({
    ...r,
    id: crypto.randomUUID(),
    conversationUrl: new URL('/c/' + target, location.origin).href,
    conversationTitle: title,
  }));
  if (added.length) store(target, [...all, ...added]);
}
