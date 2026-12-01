import { findActivePageScope } from './activePage';

const UNIT = '[data-chatgpt-search-unit-key]';
const ASSISTANT_UNIT = '[data-chatgpt-search-unit-key$=":assistant"]';
const FEEDBACK = 'button:has(use[href*="#codex-icon-thumb-up-thumb-down-"])';

export interface NativeAssistantActions {
  bar: HTMLElement;
  copy: HTMLButtonElement;
  message: HTMLElement;
}

/** The feedback control is outside both message units. Its preceding native
 * button is the whole-answer copy control; cards have their own copy buttons. */
export function findNativeAssistantActions(root: ParentNode): NativeAssistantActions[] {
  const scope = findActivePageScope();
  if (!scope) return [];
  const feedbackButtons = Array.from(root.querySelectorAll<HTMLButtonElement>(FEEDBACK));
  if (root instanceof HTMLButtonElement && root.matches(FEEDBACK)) feedbackButtons.unshift(root);
  const results: NativeAssistantActions[] = [];
  for (const feedback of feedbackButtons) {
    if (!scope.contains(feedback) || feedback.closest(UNIT)) continue;
    const turn = feedback.closest<HTMLElement>('[data-turn-key]');
    if (!turn) continue;
    const message = turn.querySelector<HTMLElement>(ASSISTANT_UNIT + ' [data-markdown-text-style="assistant-message"]');
    if (!message || message.closest('[data-turn-key]') !== turn) continue;
    for (let bar = feedback.parentElement; bar && bar !== turn; bar = bar.parentElement) {
      // Crossing either content root would merge user controls and the toolbar.
      if (bar.querySelector(UNIT)) break;
      const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>('button:not([data-gv-copy-image-button])'));
      const before = buttons[buttons.indexOf(feedback) - 1];
      if (!before) continue;
      if (before.hasAttribute('aria-label') && before.querySelector('svg') && !before.querySelector('use') && !before.closest(UNIT)) {
        results.push({ bar, copy: before, message });
      }
      break;
    }
  }
  return results;
}
