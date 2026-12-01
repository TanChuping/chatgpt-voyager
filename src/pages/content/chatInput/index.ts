import { findActivePageScope } from '../shared/activePage';

const CHAT_INPUT_SELECTORS = [
  'textarea[data-gv-plain-text-input="true"]',
  '#prompt-textarea:is(textarea, [contenteditable="true"], [contenteditable="plaintext-only"])',
  ':is([data-chatgpt-composer], [data-testid="composer"], form[data-type="unified-composer"]) :is(textarea, [contenteditable="true"], [contenteditable="plaintext-only"])',
  '[data-app-shell-active-page="true"] :is(form, [data-testid*="composer"]) [contenteditable="true"][role="textbox"]',
  'rich-textarea [contenteditable="true"]',
  '.input-area textarea',
] as const;

const CUSTOM_SITE_SELECTORS = [
  'div[contenteditable="true"][role="textbox"]',
  'textarea[placeholder*="Ask"]',
  'textarea',
] as const;

function isVisibleElement(element: Element): element is HTMLElement {
  return element instanceof HTMLElement && element.getBoundingClientRect().height > 0;
}

interface FindChatInputOptions {
  requireVisible?: boolean;
}

function isRangeInsideInput(range: Range, input: HTMLElement): boolean {
  return input.contains(range.commonAncestorContainer);
}

function createCollapsedRangeAtEnd(input: HTMLElement): Range {
  const range = document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  return range;
}

function placeSelection(input: HTMLElement, range: Range): Selection | null {
  const selection = window.getSelection();
  if (!selection) return null;

  input.focus();
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function execInsertText(text: string): boolean {
  try {
    return document.execCommand('insertText', false, text);
  } catch {
    return false;
  }
}

// ChatGPT's Quill editor silently drops "\n" passed via insertText, so multi-line
// prompts must be inserted segment-by-segment with insertParagraph between them.
function uninsertedMultilineSuffix(text: string): string {
  const segments = text.split('\n');
  for (let i = 0; i < segments.length; i++) {
    if (i > 0) {
      let paragraphInserted = false;
      try {
        paragraphInserted = document.execCommand('insertParagraph', false);
      } catch {
        paragraphInserted = false;
      }
      if (!paragraphInserted) return '\n' + segments.slice(i).join('\n');
    }
    const segment = segments[i];
    if (segment.length > 0 && !execInsertText(segment)) {
      return segments.slice(i).join('\n');
    }
  }
  return '';
}

function insertTextViaDomFallback(
  input: HTMLElement,
  activeSelection: Selection,
  text: string,
): void {
  input.classList.remove('ql-blank');

  const fallbackRange =
    activeSelection.rangeCount > 0
      ? activeSelection.getRangeAt(0)
      : createCollapsedRangeAtEnd(input);

  fallbackRange.deleteContents();

  const fragment = document.createDocumentFragment();
  const lines = text.split('\n');
  let lastNode: Node | null = null;
  lines.forEach((line, index) => {
    if (index > 0) {
      const br = document.createElement('br');
      fragment.appendChild(br);
      lastNode = br;
    }
    if (line.length > 0) {
      const textNode = document.createTextNode(line);
      fragment.appendChild(textNode);
      lastNode = textNode;
    }
  });

  fallbackRange.insertNode(fragment);

  if (lastNode) {
    const caretRange = document.createRange();
    caretRange.setStartAfter(lastNode);
    caretRange.collapse(true);
    activeSelection.removeAllRanges();
    activeSelection.addRange(caretRange);
  }
}

function insertTextIntoContentEditable(input: HTMLElement, text: string): boolean {
  const selection = window.getSelection();
  const currentRange =
    selection && selection.rangeCount > 0 && isRangeInsideInput(selection.getRangeAt(0), input)
      ? selection.getRangeAt(0).cloneRange()
      : createCollapsedRangeAtEnd(input);

  const activeSelection = placeSelection(input, currentRange);
  if (!activeSelection) return false;

  const remaining = text.includes('\n') ? uninsertedMultilineSuffix(text) : execInsertText(text) ? '' : text;
  if (remaining) insertTextViaDomFallback(input, activeSelection, remaining);

  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

function insertTextIntoTextarea(input: HTMLTextAreaElement, text: string): boolean {
  input.focus();

  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;

  if (typeof input.setRangeText === 'function') {
    input.setRangeText(text, start, end, 'end');
  } else {
    input.value = `${input.value.slice(0, start)}${text}${input.value.slice(end)}`;
    const caret = start + text.length;
    input.selectionStart = caret;
    input.selectionEnd = caret;
  }

  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

export function findChatInput(options: FindChatInputOptions = {}): HTMLElement | null {
  const requireVisible = options.requireVisible ?? true;
  let fallback: HTMLElement | null = null;

  const chatGpt = location.hostname === 'chatgpt.com' || location.hostname === 'chat.openai.com';
  const scope = findActivePageScope();
  if (!scope) return null;
  const selectors = chatGpt ? CHAT_INPUT_SELECTORS : [...CHAT_INPUT_SELECTORS, ...CUSTOM_SITE_SELECTORS];
  for (const selector of selectors) {
    const elements = scope.querySelectorAll(selector);
    for (const element of Array.from(elements)) {
      if (element.closest('#gv-pm-panel, .gv-pm-favorites-popover, .gv-pm-support-popover')) continue;
      if ((scope !== document || chatGpt) && element.closest('[role="dialog"], [data-turn-key], [data-message-author-role]')) continue;
      if (element instanceof HTMLElement && !fallback) {
        fallback = element;
      }

      if (isVisibleElement(element)) {
        return element;
      }
    }
  }

  return requireVisible ? null : fallback;
}

export function insertTextIntoChatInput(text: string, input = findChatInput()): boolean {
  if (!input || text.length === 0) return false;

  if (input instanceof HTMLTextAreaElement) {
    return insertTextIntoTextarea(input, text);
  }

  return insertTextIntoContentEditable(input, text);
}
