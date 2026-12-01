import { findChatInput } from '../chatInput';

const COLLAPSED_CLASS = 'gv-input-collapsed';
const PLACEHOLDER_CLASS = 'gv-collapse-placeholder';
function findCollapsedComposer(): { container: HTMLElement; editor: HTMLElement } | null {
  if (typeof document === 'undefined') return null;
  const editor = findChatInput({ requireVisible: false });
  const container = editor?.closest<HTMLElement>(`.${COLLAPSED_CLASS}`);
  return editor && container ? { container, editor } : null;
}

function moveCursorToEnd(element: HTMLElement): void {
  if (element instanceof HTMLTextAreaElement) {
    element.setSelectionRange(element.value.length, element.value.length);
    return;
  }
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(element.lastChild || element);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function expandCollapsedComposer(moveCursor: boolean): void {
  const match = findCollapsedComposer();
  if (!match) return;

  match.container.classList.remove(COLLAPSED_CLASS);
  match.container
    .querySelector<HTMLElement>(`.${PLACEHOLDER_CLASS}`)
    ?.setAttribute('aria-expanded', 'true');

  window.setTimeout(() => {
    if (!match.editor.isConnected || match.editor !== findChatInput({ requireVisible: false })) return;
    match.editor.focus();
    if (moveCursor) moveCursorToEnd(match.editor);
  }, 0);
}

/** Expand an already-collapsed composer without importing the feature runtime. */
export function expandInputCollapseIfNeeded(): void {
  expandCollapsedComposer(false);
}

/** Expand an already-collapsed composer and place the caret at its end. */
export function expandInputWithCursorAtEnd(): void {
  expandCollapsedComposer(true);
}
