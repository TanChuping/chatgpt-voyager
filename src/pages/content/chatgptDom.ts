import { findActivePageScope } from './shared/activePage';
import { findNativeAssistantActions } from './shared/nativeAssistantActions';
import { CONVERSATION_ROW_SELECTOR, conversationTitleFromRow } from './shared/domCompat';

const CONVERSATION_LINK_SELECTOR = 'a[href*="/c/"]';

/** ChatGPT keeps cached pages mounted. Only the active page owns live turns. */
export function findActiveConversationRoot(): HTMLElement | null {
  const active = document.querySelector<HTMLElement>('[data-app-shell-active-page="true"]');
  if (active) return active.querySelector<HTMLElement>('main') ?? active;
  if (document.querySelector('[data-app-shell-active-page]')) return null;
  // Pre-app-shell layouts: hidden/inert mains are never candidates.
  for (const main of document.querySelectorAll<HTMLElement>('main')) {
    let visible = true;
    for (let node: HTMLElement | null = main; node; node = node.parentElement) {
      if (
        node.hidden ||
        node.hasAttribute('inert') ||
        node.getAttribute('aria-hidden') === 'true' ||
        getComputedStyle(node).display === 'none'
      ) {
        visible = false;
        break;
      }
    }
    if (visible) return main;
  }
  return document.querySelector('main') ? null : document.body;
}

/** Scroll only the current conversation; cached app-shell pages remain mounted. */
export function findActiveConversationScrollContainer(): HTMLElement | null {
  const root = findActiveConversationRoot();
  if (!root) return null;
  // The native thread can briefly have no overflow while history is mounting.
  const thread = root.matches('.thread-scroll-container')
    ? root
    : root.querySelector<HTMLElement>('.thread-scroll-container');
  if (thread) return thread;

  const isScrollable = (element: HTMLElement) =>
    element.scrollHeight > element.clientHeight &&
    /^(auto|scroll|overlay)$/.test(getComputedStyle(element).overflowY);
  const message = root.querySelector<HTMLElement>('[data-message-id][data-message-author-role]');
  for (
    let parent = message?.parentElement;
    parent && root.contains(parent);
    parent = parent.parentElement
  ) {
    if (isScrollable(parent)) return parent;
  }
  if (isScrollable(root)) return root;
  const candidate = Array.from(
    root.querySelectorAll<HTMLElement>(
      '[data-testid="conversation-turns"], [class*="scroll"], [class*="overflow-y-auto"]',
    ),
  ).find(isScrollable);
  if (candidate) return candidate;
  // In the old layout the thread may scroll in an ancestor of main/the document.
  // An app-shell page without a thread is still loading, never a sidebar fallback.
  if (document.querySelector('[data-app-shell-active-page]')) return null;
  for (
    let parent = root.parentElement;
    parent && parent !== document.body;
    parent = parent.parentElement
  ) {
    if (isScrollable(parent)) return parent;
  }
  return document.scrollingElement as HTMLElement | null;
}

/** Current ChatGPT primitives. Legacy Angular selectors live only in the
 * compatibility branches of the features that still need to parse them. */
export const CHATGPT_MENU_SELECTOR =
  '[role="menu"][data-radix-menu-content], [role="menu"][data-state="open"]';

const CHATGPT_CONVERSATION_OPTIONS_SELECTOR = [
  '[data-testid="conversation-options-button"]',
  '[data-testid^="history-item-"][data-testid$="-options"]',
  '[data-conversation-options-trigger]',
].join(', ');

const CHATGPT_TURN_SELECTOR = [
  'section[data-testid^="conversation-turn-"]',
  '[data-testid^="conversation-turn-"]',
  'article[data-testid^="conversation-turn-"]',
].join(', ');

const SIDEBAR_SELECTORS = [
  '#stage-slideover-sidebar',
  '[id="sidebar"]',
  '[id*="sidebar" i]',
  '[data-testid*="sidebar" i]',
  'aside',
  'nav[aria-label]',
  '[aria-label*="History" i]',
  '[aria-label*="chat" i]',
  '[aria-label*="历史"]',
  '[aria-label*="聊天"]',
];

const HISTORY_CONTAINER_SELECTORS = [
  '[aria-label*="History" i]',
  '[aria-label*="历史"]',
  '[data-testid*="history" i]',
  'nav',
  'section',
  'ol',
  'ul',
];

const SIDEBAR_HISTORY_LABEL_SELECTOR = ['[aria-label*="History" i]', '[aria-label*="历史"]'].join(
  ', ',
);

export function normalizeChatGptConversationId(value: string | null | undefined): string | null {
  const normalized = String(value || '')
    .trim()
    .replace(/^c_/i, '');
  return normalized || null;
}

export function extractChatGptConversationIdFromUrl(
  href: string | null | undefined,
): string | null {
  if (!href) return null;

  try {
    const parsed = new URL(href, window.location.origin);
    const match = parsed.pathname.match(/(?:^|\/)c\/([^/?#]+)/i);
    return normalizeChatGptConversationId(match?.[1]);
  } catch {
    const match = href.match(/(?:^|\/)c\/([^/?#]+)/i);
    return normalizeChatGptConversationId(match?.[1]);
  }
}

export function getChatGptConversationLink(root: ParentNode): HTMLAnchorElement | null {
  if (root instanceof HTMLAnchorElement && root.matches(CONVERSATION_LINK_SELECTOR)) {
    return root;
  }
  return root.querySelector<HTMLAnchorElement>(CONVERSATION_LINK_SELECTOR);
}

export function getChatGptConversationElement(element: HTMLElement): HTMLElement {
  // 2026-09 layout: the row itself (its options button sits beside the
  // DOM-compat shim link, not inside a link as before).
  const appShellRow = element.closest<HTMLElement>(CONVERSATION_ROW_SELECTOR);
  if (appShellRow) return appShellRow;
  const candidate = element.closest<HTMLElement>(
    '[data-testid*="history" i], [data-testid="conversation"], [data-test-id="conversation"], li, [role="listitem"], [role="treeitem"]',
  );
  if (candidate && getChatGptConversationLink(candidate)) {
    return candidate;
  }
  return element;
}

export function getChatGptConversationTitle(element: HTMLElement): string | null {
  const row = element.closest(CONVERSATION_ROW_SELECTOR);
  if (row) {
    const title = conversationTitleFromRow(row);
    if (title) return title;
  }
  const link = getChatGptConversationLink(element);
  const raw =
    link?.getAttribute('aria-label') ||
    link?.getAttribute('title') ||
    element.getAttribute('aria-label') ||
    element.getAttribute('title') ||
    link?.innerText ||
    link?.textContent ||
    element.innerText ||
    element.textContent ||
    '';

  const title = raw
    .split('\n')
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => !/^(chatgpt|history|today|yesterday|previous 7 days|new chat)$/i.test(part))
    .find((part) => part.length > 1);

  return title || null;
}

export function getChatGptConversationUrl(element: HTMLElement): string | null {
  const link = getChatGptConversationLink(element);
  return link?.href || link?.getAttribute('href') || null;
}

export function getChatGptConversationId(element: HTMLElement): string | null {
  const href = getChatGptConversationUrl(element);
  return extractChatGptConversationIdFromUrl(href);
}

function isUsableHostElement(element: HTMLElement): boolean {
  if (!element.isConnected) return false;

  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    if (
      current.hidden ||
      current.hasAttribute('inert') ||
      current.getAttribute('aria-hidden') === 'true'
    ) {
      return false;
    }
  }

  return true;
}

function isEligibleSidebarCandidate(element: HTMLElement): boolean {
  if (!isUsableHostElement(element)) return false;
  // Broad compatibility selectors such as [data-testid*="sidebar"] also
  // match toggle/action controls. A control can never own the folder panel.
  if (element.matches('button, a, input, select, textarea, [role="button"]')) return false;
  const hasExactSidebarMarker = element.matches(
    '#stage-slideover-sidebar, [id="sidebar"], [data-testid="sidebar"], [data-testid="history-sidebar"], [data-testid="conversation-sidebar"]',
  );
  if (hasExactSidebarMarker) return true;
  const markerText = [
    element.id,
    element.getAttribute('data-testid'),
    element.getAttribute('aria-label'),
  ]
    .filter(Boolean)
    .join(' ');
  if (/\b(?:canvas|artifacts?|tools?|inspector)\b/i.test(markerText)) return false;
  if (
    element.matches(
      'immersive-editor, [data-canvas-id], [data-artifact-id], [data-testid*="canvas" i], [data-testid*="artifact" i]',
    ) ||
    element.querySelector(
      'immersive-editor, [data-canvas-id], [data-artifact-id], [data-testid*="canvas" i], [data-testid*="artifact" i]',
    )
  ) {
    return false;
  }
  const hasSidebarContainerShape = element.matches(
    'nav, aside, [id*="sidebar" i], [data-testid*="sidebar" i]',
  );
  const hasHistorySemantics =
    element.matches('[data-testid*="history" i]') ||
    (element.matches('nav, aside') && element.matches(SIDEBAR_HISTORY_LABEL_SELECTOR)) ||
    (hasSidebarContainerShape && Boolean(element.querySelector(CONVERSATION_LINK_SELECTOR)));
  // A plain aside/nav without sidebar or history evidence may be Canvas, a
  // tool inspector, or another auxiliary panel. Never mount folders into it.
  // Wildcard "sidebar" ids are also ambiguous (for example a Canvas tools
  // sidebar), so they require independent history evidence.
  if (!hasHistorySemantics) return false;
  return true;
}

function getHostVisibilityScore(element: HTMLElement): number {
  let score = 0;
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    const style = window.getComputedStyle(current);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return -1;
    }
  }

  const rect = element.getBoundingClientRect();
  if (
    rect.width > 24 &&
    rect.height > 24 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.top < window.innerHeight
  ) {
    score += 100;
  }
  if (
    element.matches(
      '#stage-slideover-sidebar, [id="sidebar"], [id*="sidebar" i], [data-testid*="sidebar" i]',
    )
  ) {
    score += 30;
  } else if (element.matches('aside')) {
    // Plain asides are weak evidence: ChatGPT can render unrelated utility
    // panels alongside the real history navigation.
    score += 5;
  }
  if (
    element.matches('[data-testid*="history" i]') ||
    (element.matches('nav, aside') && element.matches(SIDEBAR_HISTORY_LABEL_SELECTOR))
  ) {
    score += 50;
  }
  if (element.querySelector(CONVERSATION_LINK_SELECTOR)) score += 20;
  return score;
}

/**
 * ChatGPT 2026-09 (Codex app shell) sidebar: `#app-shell-sidebar` holds an icon
 * rail plus a panel whose `nav[role="navigation"]` has a pinned header (title,
 * search, 新聊天) and the scrolling history area. The panel nav is the sidebar
 * our features work in; the outer shell (with the rail) is not.
 */
const APP_SHELL_SIDEBAR_SCROLL_SELECTOR = '#app-shell-sidebar [data-app-action-sidebar-scroll]';

export function findAppShellSidebarScroll(root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    root === document ? APP_SHELL_SIDEBAR_SCROLL_SELECTOR : '[data-app-action-sidebar-scroll]',
  );
}

/** The pinned header and the scroll area are siblings at the panel nav level.
 * The scrollport itself can be nested inside a flex wrapper. */
export function findAppShellSidebarHeader(sidebar: HTMLElement): HTMLElement | null {
  const scroll = findAppShellSidebarScroll(sidebar);
  const nav = scroll?.closest('nav');
  if (!scroll || !nav || !sidebar.contains(nav)) return null;
  let area = scroll;
  while (area.parentElement && area.parentElement !== nav) area = area.parentElement;
  const header = area.previousElementSibling;
  return header instanceof HTMLElement ? header : null;
}

/**
 * The resizable left panel (rail + sidebar). ChatGPT owns its width: a drag
 * handle (rendered only while expanded), collapse to the rail, the open/close
 * animation. Never override that width with CSS — it pins the panel, and a rule
 * that also matches the handle stretches it over the sidebar and eats clicks.
 */
export const APP_SHELL_LEFT_PANEL_SELECTOR = 'aside.app-shell-left-panel';
export const APP_SHELL_PANEL_RESIZER_SELECTOR = `${APP_SHELL_LEFT_PANEL_SELECTOR} > div > [role='separator']`;
/** The icon rail (home, history, library, …, help, avatar) left of the sidebar panel. */
export const APP_SHELL_NAVIGATION_RAIL_SELECTOR = 'nav[data-app-navigation-rail]';

/** Quota UI: reason/model control in the main composer, and rail avatar footer. */
export const QUOTA_COMPOSER_ANCHOR_SELECTOR =
  '[data-chatgpt-composer] [data-composer-navigation-target="reasoning"], form[data-type="unified-composer"] [data-composer-navigation-target="reasoning"]';
export const QUOTA_RAIL_AVATAR_SELECTOR = `${APP_SHELL_NAVIGATION_RAIL_SELECTOR} button[aria-haspopup="menu"]`;

/** Keep injected controls in the toolbar row, outside the model's animation box. */
export function findQuotaComposerInsertionAnchor(anchor: HTMLElement): HTMLElement | null {
  const form = anchor.closest('form');
  let insertion = anchor;
  while (insertion.parentElement && insertion.parentElement !== form) {
    const parent = insertion.parentElement;
    const style = getComputedStyle(parent);
    // Mount only in a proven horizontal row. Model/tooltip/animation wrappers
    // can be inline, block, contents, or column flex and can change at runtime.
    if (
      (style.display === 'flex' || style.display === 'inline-flex') &&
      (!style.flexDirection ||
        style.flexDirection === 'row' ||
        style.flexDirection === 'row-reverse') &&
      (!style.flexWrap || style.flexWrap === 'nowrap')
    )
      return insertion;
    insertion = parent;
  }
  // An unknown layout must not gain an extra line from our control.
  return null;
}

export function isChatQuotaComposer(form: HTMLElement): boolean {
  // Work composers expose project/plugin controls; Chat composers do not.
  return !form.querySelector(
    '[data-composer-navigation-target="workspace-project"], [data-composer-navigation-target="plugins"]',
  );
}
/**
 * The rounded card behind the sidebar panel and the thread (an empty,
 * aria-hidden layer). It starts right of the rail, at the rail's width.
 */
export const APP_SHELL_PAGE_SURFACE_SELECTOR =
  '[data-app-shell-workspace-row] > [aria-hidden="true"][class*="PageSurface-"]';
/**
 * ChatGPT's own "hide sidebar" button in the expanded panel's header — a
 * language-neutral anchor for the header's button row (search, activity, this
 * button). Collapsed, the rail's top "show sidebar" button carries the same
 * `aria-controls` with `aria-expanded="false"`; that one is not a header.
 */
export const APP_SHELL_SIDEBAR_TOGGLE_SELECTOR =
  '#app-shell-sidebar button[aria-controls="app-shell-sidebar"][aria-expanded="true"]';

/**
 * The two hosts that define the thread column width for everything below
 * them — the transcript and the composer — as
 * `--thread-content-max-width: var(--thread-content-responsive-max-width, inherit)`.
 */
export const THREAD_WIDTH_HOST_SELECTOR =
  '[class*="[--thread-content-max-width:var(--thread-content-responsive-max-width"]';
export const TRANSCRIPT_WIDTH_HOST_SELECTOR = `${THREAD_WIDTH_HOST_SELECTOR}:is([data-thread-user-message-navigation-content], [class*="transcriptContent-"])`;
export const COMPOSER_WIDTH_HOST_SELECTOR = `${THREAD_WIDTH_HOST_SELECTOR}:is([data-thread-composer-backdrop], :has(form[data-type="unified-composer"]))`;

/**
 * Width of the thread scroller's gutters (`scrollbar-gutter: stable
 * both-edges`): the transcript's query container sits inside them, the
 * composer's does not. Null until a thread is open.
 */
export function measureThreadGutter(): number | null {
  const scroller = findActivePageScope()?.querySelector<HTMLElement>('.thread-scroll-container');
  if (!scroller) return null;
  const width = scroller.offsetWidth;
  return width > 0 ? width - scroller.clientWidth : null;
}

function findAppShellSidebarPanel(): HTMLElement | null {
  const scroll = findAppShellSidebarScroll();
  const panel = scroll?.closest<HTMLElement>('nav') ?? scroll?.parentElement ?? null;
  return panel && isUsableHostElement(panel) && getHostVisibilityScore(panel) >= 0 ? panel : null;
}

export function findChatGptSidebar(): HTMLElement | null {
  const appShellPanel = findAppShellSidebarPanel();
  if (appShellPanel) return appShellPanel;

  const candidates: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  for (const selector of SIDEBAR_SELECTORS) {
    for (const candidate of document.querySelectorAll<HTMLElement>(selector)) {
      if (seen.has(candidate) || !isEligibleSidebarCandidate(candidate)) continue;
      seen.add(candidate);
      candidates.push(candidate);
    }
  }

  const rankedCandidates = candidates
    .map((candidate, index) => ({ candidate, index, score: getHostVisibilityScore(candidate) }))
    .filter(({ score }) => score >= 0)
    .sort((left, right) => right.score - left.score || left.index - right.index);
  // Rank visibility first and use sidebar/history semantics only as tie-break
  // weights. A stale offscreen sidebar with old history links must not beat a
  // visible replacement that is still hydrating its conversation list.
  if (rankedCandidates[0]) return rankedCandidates[0].candidate;

  const firstLink = document.querySelector<HTMLAnchorElement>(CONVERSATION_LINK_SELECTOR);
  const fallback = firstLink?.closest<HTMLElement>('[id*="sidebar" i], aside, nav') || null;
  return fallback && isEligibleSidebarCandidate(fallback) && getHostVisibilityScore(fallback) >= 0
    ? fallback
    : null;
}

export function findChatGptHistoryContainer(sidebar: HTMLElement): HTMLElement | null {
  const firstLink = sidebar.querySelector<HTMLAnchorElement>(CONVERSATION_LINK_SELECTOR);
  // 2026-09 layout: rows (with their DOM-compat shim link) sit in a
  // `[role="list"]`; climbing further would escape into the whole panel.
  const appShellList = firstLink?.closest<HTMLElement>('[role="list"]');
  if (appShellList && findAppShellSidebarScroll(sidebar)?.contains(appShellList)) {
    return appShellList;
  }
  if (!firstLink) {
    for (const selector of HISTORY_CONTAINER_SELECTORS) {
      const container = sidebar.querySelector<HTMLElement>(selector);
      if (container) return container;
    }
    return sidebar;
  }

  let node: HTMLElement | null = firstLink;
  let best: HTMLElement = firstLink;
  while (node && node !== sidebar) {
    const count = node.querySelectorAll(CONVERSATION_LINK_SELECTOR).length;
    if (count > 1 || HISTORY_CONTAINER_SELECTORS.some((selector) => node?.matches(selector))) {
      best = node;
    }
    node = node.parentElement;
  }
  return best;
}

export function getChatGptConversationElements(root: ParentNode = document): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  const result: HTMLElement[] = [];

  root.querySelectorAll<HTMLAnchorElement>(CONVERSATION_LINK_SELECTOR).forEach((link) => {
    const row = getChatGptConversationElement(link);
    if (!seen.has(row)) {
      seen.add(row);
      result.push(row);
    }
  });

  return result;
}

function queryIncludingRoot(root: ParentNode, selector: string): HTMLElement[] {
  const result: HTMLElement[] = [];
  if (root instanceof HTMLElement && root.matches(selector)) result.push(root);
  result.push(...Array.from(root.querySelectorAll<HTMLElement>(selector)));
  return result;
}

export function findConversationOptionsButton(root: ParentNode = document): HTMLElement | null {
  return queryIncludingRoot(root, CHATGPT_CONVERSATION_OPTIONS_SELECTOR)[0] || null;
}

export function findConversationHeaderActions(root: ParentNode = document): HTMLElement | null {
  const explicit = root.querySelector<HTMLElement>('#conversation-header-actions');
  if (explicit) return explicit;
  const options = findConversationOptionsButton(root);
  return (
    options?.closest<HTMLElement>('header, [role="banner"], [data-testid*="header" i]') || null
  );
}

export function findChatGptMenus(root: ParentNode = document): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  return queryIncludingRoot(root, CHATGPT_MENU_SELECTOR).filter((menu) => {
    if (seen.has(menu) || menu.getAttribute('aria-hidden') === 'true') return false;
    seen.add(menu);
    return true;
  });
}

function controlledIds(element: HTMLElement): string[] {
  return `${element.getAttribute('aria-controls') || ''} ${element.getAttribute('aria-owns') || ''}`
    .split(/\s+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

const menuTriggerBindings = new WeakMap<HTMLElement, HTMLElement>();

function normalizeMenuTriggerCandidate(trigger: HTMLElement): HTMLElement {
  if (trigger.matches('[aria-haspopup="menu"]')) return trigger;
  return trigger.closest<HTMLElement>('[aria-haspopup="menu"]') || trigger;
}

function isOpenMenuTrigger(trigger: HTMLElement): boolean {
  return (
    trigger.getAttribute('aria-expanded') === 'true' ||
    trigger.getAttribute('data-state') === 'open'
  );
}

/** Bind a recently interacted trigger only when the rendered menu explicitly
 * names it through aria-controls/aria-owns. This lets the event capture path
 * bridge Radix hydration without ever guessing from "the last open menu". */
export function bindChatGptMenuTrigger(menu: HTMLElement, trigger: HTMLElement): boolean {
  if (!menu.id) return false;
  const candidate = normalizeMenuTriggerCandidate(trigger);
  if (!isOpenMenuTrigger(candidate) || !controlledIds(candidate).includes(menu.id)) return false;
  menuTriggerBindings.set(menu, candidate);
  return true;
}

/** Resolve the live Radix trigger associated with a portalled menu. The
 * expanded state lives on a wrapper for the top-bar menu and on the button for
 * sidebar/turn menus, so callers must not assume a particular tag. */
export function resolveChatGptMenuTrigger(menu: HTMLElement): HTMLElement | null {
  const bound = menuTriggerBindings.get(menu);
  if (bound) {
    if (
      bound.isConnected &&
      isOpenMenuTrigger(bound) &&
      menu.id &&
      controlledIds(bound).includes(menu.id)
    ) {
      return bound;
    }
    menuTriggerBindings.delete(menu);
  }

  const expanded = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[aria-haspopup="menu"][aria-expanded="true"], [aria-haspopup="menu"][data-state="open"]',
    ),
  );
  if (menu.id) {
    const linked = expanded.find((trigger) => controlledIds(trigger).includes(menu.id));
    if (linked) {
      menuTriggerBindings.set(menu, linked);
      return linked;
    }
  }
  return null;
}

export function isConversationOptionsTrigger(trigger: HTMLElement | null): boolean {
  if (!trigger) return false;
  return Boolean(
    trigger.matches(CHATGPT_CONVERSATION_OPTIONS_SELECTOR) ||
    trigger.querySelector(CHATGPT_CONVERSATION_OPTIONS_SELECTOR) ||
    trigger.closest(CHATGPT_CONVERSATION_OPTIONS_SELECTOR),
  );
}

export function isSidebarConversationOptionsTrigger(trigger: HTMLElement | null): boolean {
  if (!trigger) return false;
  const actionable =
    (trigger.matches(CHATGPT_CONVERSATION_OPTIONS_SELECTOR) ? trigger : null) ||
    trigger.querySelector<HTMLElement>(CHATGPT_CONVERSATION_OPTIONS_SELECTOR) ||
    trigger.closest<HTMLElement>(CHATGPT_CONVERSATION_OPTIONS_SELECTOR);
  if (!actionable) return false;
  if (actionable.hasAttribute('data-conversation-options-trigger')) return true;
  if (actionable.matches('[data-testid^="history-item-"][data-testid$="-options"]')) return true;
  return Boolean(
    actionable
      .closest('li, [role="listitem"], [role="treeitem"]')
      ?.querySelector(CONVERSATION_LINK_SELECTOR),
  );
}

export function findTurnContainer(element: HTMLElement): HTMLElement | null {
  return (
    element.closest<HTMLElement>(CHATGPT_TURN_SELECTOR) ||
    element.closest<HTMLElement>(
      '[data-message-author-role], article[data-author], article[data-turn]',
    )
  );
}

export function getTurnRole(element: HTMLElement): 'user' | 'assistant' | null {
  const container = findTurnContainer(element) || element;
  const roleNode =
    (container.matches('[data-message-author-role]') ? container : null) ||
    container.querySelector<HTMLElement>('[data-message-author-role]');
  const role = roleNode?.getAttribute('data-message-author-role');
  if (role === 'assistant' || role === 'model') return 'assistant';
  if (role === 'user') return 'user';
  const articleRole = container.getAttribute('data-author') || container.getAttribute('data-turn');
  if (articleRole === 'assistant' || articleRole === 'model') return 'assistant';
  if (articleRole === 'user') return 'user';
  return null;
}

export function findAssistantTurnForElement(element: HTMLElement): HTMLElement | null {
  const nativeTurn = element.closest<HTMLElement>('[data-turn-key]');
  if (nativeTurn && !element.closest('[data-chatgpt-search-unit-key]')) {
    const actions = findNativeAssistantActions(nativeTurn).find(({ bar }) => bar.contains(element));
    if (actions) return actions.message;
  }
  const container = findTurnContainer(element);
  if (!container || getTurnRole(container) !== 'assistant') return null;
  return (
    container.querySelector<HTMLElement>('[data-message-author-role="assistant"]') ||
    container.querySelector<HTMLElement>('[data-message-author-role="model"]') ||
    container
  );
}

export function findTurnActionBar(turnOrDescendant: HTMLElement): HTMLElement | null {
  const container = findTurnContainer(turnOrDescendant) || turnOrDescendant;
  const copy = container.matches('[data-testid="copy-turn-action-button"]')
    ? container
    : container.querySelector<HTMLElement>('[data-testid="copy-turn-action-button"]');
  if (copy) return copy.closest<HTMLElement>('[role="group"]') || copy.parentElement;

  // Explicit legacy fallback used by old imported Gemini conversations/tests.
  const legacyCopy = container.matches('[data-test-id="copy-button"]')
    ? container
    : container.querySelector<HTMLElement>('[data-test-id="copy-button"]');
  return (
    legacyCopy?.closest<HTMLElement>('message-actions, .message-actions, [role="group"]') || null
  );
}

export type TurnActionKind = 'copy' | 'more' | 'good' | 'bad';

export function findTurnAction(
  turnOrDescendant: HTMLElement,
  kind: TurnActionKind,
): HTMLElement | null {
  const bar = findTurnActionBar(turnOrDescendant);
  if (!bar) return null;
  const selectors: Record<TurnActionKind, string> = {
    copy: '[data-testid="copy-turn-action-button"], [data-test-id="copy-button"]',
    good: '[data-testid="good-response-turn-action-button"], [data-test-id="rate-up-button"]',
    bad: '[data-testid="bad-response-turn-action-button"], [data-test-id="rate-down-button"]',
    more: '[data-testid="more-turn-action-button"], [data-test-id="more-menu-button"], button[aria-label*="More" i], button[aria-label*="更多"]',
  };
  return bar.querySelector<HTMLElement>(selectors[kind]);
}

const CANVAS_SURFACE_SELECTORS = [
  '[data-testid="canvas-panel"]',
  '[data-testid="canvas"]',
  '[data-testid*="canvas" i][role="dialog"]',
  '[aria-label*="canvas" i][role="dialog"]',
  '[data-testid*="artifact" i][role="dialog"]',
  'immersive-editor',
  '[data-canvas-id]',
  '[data-artifact-id]',
  '[data-testid="canvas-surface"]',
  '[data-testid="artifact-surface"]',
  '[data-testid="canvas-editor"]',
  '[data-testid="artifact-editor"]',
];

const CANVAS_EDITOR_SELECTOR =
  '.ProseMirror[contenteditable="true"], [contenteditable="true"][role="textbox"]';

const NON_CANVAS_EDITOR_OWNER_SELECTOR = [
  'form',
  '[data-testid^="conversation-turn-"]',
  '[data-message-author-role]',
  '[data-testid*="composer" i]',
  '[data-testid*="message-edit" i]',
  '[data-testid*="edit-message" i]',
].join(', ');

const CANVAS_OWNERSHIP_SIGNAL_SELECTOR = [
  '[data-testid*="canvas" i]',
  '[aria-label*="canvas" i]',
  '[data-testid*="artifact" i]',
  '[aria-label*="artifact" i]',
].join(', ');

const CANVAS_CAPABILITY_SIGNAL_SELECTOR = [
  '[data-testid*="canvas-actions" i]',
  '[data-testid*="canvas-share" i]',
  '[data-testid*="share-canvas" i]',
  '[aria-label*="share canvas" i]',
  '[aria-label*="canvas" i][aria-haspopup="menu"]',
  '[data-testid*="artifact" i][aria-haspopup="menu"]',
].join(', ');

const CANVAS_INTERACTION_SELECTOR = [
  '[data-testid*="canvas" i]',
  '[data-testid*="artifact" i]',
  'button[aria-label*="canvas" i]',
  'button[aria-label*="artifact" i]',
  '[role="menuitem"][aria-label*="canvas" i]',
  '[role="menuitem"][aria-label*="artifact" i]',
].join(', ');

function matchesOrContains(element: HTMLElement, selector: string): boolean {
  return element.matches(selector) || Boolean(element.querySelector(selector));
}

function findGenericCanvasSurface(editor: HTMLElement): HTMLElement | null {
  if (editor.closest(NON_CANVAS_EDITOR_OWNER_SELECTOR)) return null;

  // Generic ProseMirror instances are also used for editing messages and for
  // composer variants. Only accept a nearby side-panel/dialog/section that
  // independently proves both Canvas ownership and a Canvas capability.
  const surface = editor.closest<HTMLElement>('aside, [role="dialog"], section');
  if (!surface || surface.closest(NON_CANVAS_EDITOR_OWNER_SELECTOR)) return null;
  if (!matchesOrContains(surface, CANVAS_OWNERSHIP_SIGNAL_SELECTOR)) return null;
  if (!matchesOrContains(surface, CANVAS_CAPABILITY_SIGNAL_SELECTOR)) return null;
  return surface;
}

export function findCanvasSurface(root: ParentNode = document): HTMLElement | null {
  for (const selector of CANVAS_SURFACE_SELECTORS) {
    const match = queryIncludingRoot(root, selector).find(isUsableHostElement);
    if (match) return match;
  }

  const editors = queryIncludingRoot(root, CANVAS_EDITOR_SELECTOR);
  for (const editor of editors) {
    if (editor.id === 'prompt-textarea') continue;
    const surface = findGenericCanvasSurface(editor);
    if (surface && isUsableHostElement(surface)) return surface;
  }
  return null;
}

export function isCanvasInteractionTarget(target: Element | null): boolean {
  return Boolean(target?.closest(CANVAS_INTERACTION_SELECTOR));
}

export function findCanvasEditableRoot(root: ParentNode = document): HTMLElement | null {
  const surface = findCanvasSurface(root);
  if (!surface) return null;
  return (
    surface.querySelector<HTMLElement>('.ProseMirror[contenteditable="true"], .ProseMirror') ||
    surface.querySelector<HTMLElement>('[contenteditable="true"][role="textbox"]') ||
    null
  );
}

export function findCanvasActions(root: ParentNode = document): HTMLElement | null {
  const surface = findCanvasSurface(root);
  if (!surface) return null;
  return (
    surface.querySelector<HTMLElement>('[data-testid*="canvas-actions" i], [role="toolbar"]') ||
    surface.querySelector<HTMLElement>('header') ||
    null
  );
}
