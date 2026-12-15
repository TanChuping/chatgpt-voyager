import { StorageKeys } from '@/core/types/common';
import { visualWidthPercent } from '@/core/utils/layoutWidth';
import { addPageExitListener } from '@/core/utils/pageLifecycle';

import { TRANSCRIPT_WIDTH_HOST_SELECTOR } from '../chatgptDom';
import { watchStoredWidth } from '../shared/watchLayoutWidth';

const STYLE_ID = 'gpt-voyager-visual-width';

// Match a component through neutral wrappers, but never cross another DIL
// component. A box alone is also a layout primitive: require visual content.
export const VISUAL_ROOT_SELECTOR = `[data-dil-response] div:is(
  [data-d-component="card"],
  [data-d-component="box"]:has(
    [data-d-component="svg"], [data-d-component="image"],
    [data-d-component="grid"], [data-d-component="row"], [data-d-component="card"]
  )
):is(
  [data-message-author-role="assistant"] *, [data-message-author-role="model"] *,
  [data-chatgpt-search-unit-key$=":assistant"] *, [data-markdown-text-style="assistant-message"] *,
  [data-turn="assistant"] *, [data-author="assistant"] *
):not(
  [data-dil-response] [data-d-component] *,
  [data-message-author-role="user"] *, [data-chatgpt-search-unit-key$=":user"] *,
  [data-turn="user"] *, [data-author="user"] *, [data-user-message-bubble] *,
  pre *, code *, table *, form *, [contenteditable="true"] *, [data-thread-composer-backdrop] *
)`;

function buildStyle(percent: number): string {
  // Resolve cqi at the transcript, before a nested query container can
  // rebase it on the message column. Without that host use local cqi.
  // Never set width: narrower components keep their own sizing.
  return `
    @property --gv-visual-pane-limit {
      syntax: "<length>";
      inherits: true;
      initial-value: 0px;
    }
    ${TRANSCRIPT_WIDTH_HOST_SELECTOR} {
      --gv-visual-pane-limit: ${percent}cqi;
      --gv-visual-limit: var(--gv-visual-pane-limit);
    }
    ${VISUAL_ROOT_SELECTOR} {
      box-sizing: border-box;
      max-width: min(100%, var(--gv-visual-limit, ${percent}cqi));
      margin-inline: auto !important;
    }
  `;
}

let stopWatching: (() => void) | null = null;
let removePageExitListener: (() => void) | null = null;

function removeStyle(): void {
  document.getElementById(STYLE_ID)?.remove();
}

export function stopVisualWidthAdjuster(): void {
  stopWatching?.();
  stopWatching = null;
  removePageExitListener?.();
  removePageExitListener = null;
  removeStyle();
}

export function startVisualWidthAdjuster(): () => void {
  if (stopWatching) return stopVisualWidthAdjuster;
  // CSS also matches streamed responses and newly mounted conversations.
  stopWatching = watchStoredWidth(
    StorageKeys.VISUAL_WIDTH,
    StorageKeys.VISUAL_WIDTH_ENABLED,
    (value, enabled) => {
      if (enabled !== true) return removeStyle();
      const css = buildStyle(visualWidthPercent(value));
      let style = document.getElementById(STYLE_ID);
      if (!style) {
        style = document.createElement('style');
        style.id = STYLE_ID;
        document.head.appendChild(style);
      }
      if (style.textContent !== css) style.textContent = css;
    },
  );
  removePageExitListener = addPageExitListener(stopVisualWidthAdjuster);
  return stopVisualWidthAdjuster;
}
