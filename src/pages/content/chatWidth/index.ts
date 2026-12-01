/**
 * Adjusts the chat area width: a percentage of the pane the thread sits in.
 *
 * 2026-09 app shell: two hosts define the column width for everything below
 * them — the transcript and the composer — as
 * `--thread-content-max-width: var(--thread-content-responsive-max-width, inherit)`.
 * Setting that responsive variable there moves the messages, their action
 * bars and the composer together. The value is container-relative (`cqi`), so
 * it follows the pane through window resizes and sidebar folds without JS and
 * without a style recalc. The transcript's query container sits inside the
 * scroller's gutter (`scrollbar-gutter: stable both-edges`), the composer's
 * does not, so the composer subtracts the measured gutter to stay aligned.
 * The "composer width" setting (editInputWidth) overrides the composer host
 * with a more specific selector while it is on.
 *
 * The 2026-07 layout rule is kept; the pixel caps written for Gemini-era and
 * older ChatGPT markup are gone — `[data-message-author-role]` now also marks
 * the new message blocks (domCompat), where those caps squeezed the column.
 */
import { watchLayoutWidth } from '../shared/watchLayoutWidth';
import { addPageExitListener } from '@/core/utils/pageLifecycle';

import {
  THREAD_WIDTH_HOST_SELECTOR,
  TRANSCRIPT_WIDTH_HOST_SELECTOR,
  measureThreadGutter,
} from '../chatgptDom';

const STYLE_ID = 'gpt-voyager-chat-width';
const DEFAULT_PERCENT = 70;
let threadGutterPx: number | null = null;

function buildStyle(percent: number): string {
  const fraction = percent / 100;
  const gutter = threadGutterPx ?? 0;
  return `
    /* 2026-09 app shell */
    ${THREAD_WIDTH_HOST_SELECTOR} {
      --thread-content-responsive-max-width: calc((100cqi - ${gutter}px) * ${fraction});
    }
    ${TRANSCRIPT_WIDTH_HOST_SELECTOR} {
      --thread-content-responsive-max-width: calc(100cqi * ${fraction});
    }

    /* 2026-07 layout */
    [class*="group/turn-messages"],
    #thread-bottom [class*="--thread-content-max-width"]:has(form[data-type="unified-composer"]) {
      --thread-content-max-width: ${percent}% !important;
    }
  `;
}

function applyWidth(widthPercent: number) {
  threadGutterPx = measureThreadGutter() ?? threadGutterPx;
  const css = buildStyle(widthPercent);

  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  // Rewriting a stylesheet re-matches every rule on the page; skip no-ops.
  if (style.textContent !== css) style.textContent = css;
}

function removeStyles() {
  const style = document.getElementById(STYLE_ID);
  if (style) {
    style.remove();
  }
}

const ENABLED_KEY = 'gvChatWidthEnabled';

let started = false;
let lifecycleGeneration = 0;
let currentWidthPercent = DEFAULT_PERCENT;
let enabled = false;
let stopWatchingWidth: (() => void) | null = null;
let widthObserver: MutationObserver | null = null;
let debounceTimer: number | null = null;
let removePageExitListener: (() => void) | null = null;

function isActiveGeneration(generation: number): boolean {
  return started && generation === lifecycleGeneration;
}

export function stopChatWidthAdjuster(): void {
  started = false;
  lifecycleGeneration += 1;
  enabled = false;

  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  widthObserver?.disconnect();
  widthObserver = null;
  stopWatchingWidth?.();
  stopWatchingWidth = null;
  if (removePageExitListener) {
    removePageExitListener();
    removePageExitListener = null;
  }
  removeStyles();
}

export function startChatWidthAdjuster(): () => void {
  if (started) return stopChatWidthAdjuster;
  started = true;
  const generation = ++lifecycleGeneration;
  currentWidthPercent = DEFAULT_PERCENT;
  enabled = false;

  stopWatchingWidth = watchLayoutWidth('gptChatWidth', ENABLED_KEY, DEFAULT_PERCENT, (percent, active) => {
    currentWidthPercent = percent;
    enabled = active;
    if (enabled) applyWidth(percent);
    else removeStyles();
  });

  // CSS covers new content by itself; the only thing to learn from the DOM is
  // the thread scroller's gutter, once a thread is open. Stop watching then.
  widthObserver = new MutationObserver(() => {
    if (!isActiveGeneration(generation) || debounceTimer !== null) return;
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      if (!isActiveGeneration(generation)) return;
      const gutter = measureThreadGutter();
      if (gutter === null) return;
      widthObserver?.disconnect();
      widthObserver = null;
      if (gutter !== threadGutterPx) {
        threadGutterPx = gutter;
        if (enabled) applyWidth(currentWidthPercent);
      }
    }, 300);
  });
  widthObserver.observe(document.body, { childList: true, subtree: true, attributeFilter: ['data-app-shell-active-page'] });

  removePageExitListener = addPageExitListener(stopChatWidthAdjuster);
  return stopChatWidthAdjuster;
}
