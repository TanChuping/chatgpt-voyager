/**
 * Where to inject an icon button into ChatGPT's conversation header.
 *
 * ChatGPT's 2026-07 header does NOT lay its right-side actions out as one flat
 * row. Verified live inside `#conversation-header-actions`:
 *
 *   div#conversation-header-actions        (flex row, gap-2)
 *     ├ div.-me-2                          36×36 — nested plain DIVs wrapping a
 *     │   └ div > div > span[data-state]         Radix tooltip <span>, which is
 *     │        └ button[share-chat-button]       `display: inline`
 *     └ div.flex.items-center              the genuinely horizontal group:
 *          ├ span > button (read aloud)
 *          └ div.relative > button[conversation-options-button]   ("…")
 *
 * The Share button's wrapper `<span>` is `display: inline`, so a second
 * block-level button placed beside it does NOT sit next to it — it stacks
 * underneath, and both then overflow the 52px header (one clipped above, one
 * below). That is what made the announcement and export buttons render on their
 * own lines after the redesign.
 *
 * So: anchor on `[data-testid="conversation-options-button"]`, whose parent IS
 * a real horizontal flex row, and insert before its wrapper. Everything falls
 * back to the older anchors for layouts that don't have it.
 */

export interface HeaderActionSlot {
  /** Our own horizontal group; callers use stable Voyager button styling. */
  owned?: boolean;
  /** Element to `insertBefore` into. */
  parent: HTMLElement;
  /** Reference node; our button goes immediately before it (i.e. to its left). */
  before: Element | null;
  /** Native button to clone styling from — always a real button, never a wrapper. */
  styleSource: HTMLElement;
}

function isUsablePageHeader(header: HTMLElement): boolean {
  if (!header.isConnected) return false;
  for (let current: HTMLElement | null = header; current; current = current.parentElement) {
    if (
      current.hidden ||
      current.hasAttribute('inert') ||
      current.getAttribute('aria-hidden') === 'true'
    ) {
      return false;
    }
    const style = getComputedStyle(current);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
  }
  return true;
}

/**
 * Conversation header roots: `header#page-header` before the 2026-09 redesign,
 * the Codex app-shell title bar (`header[data-app-shell-titlebar]`) after it.
 */
export const PAGE_HEADER_SELECTOR = 'header#page-header, header[data-app-shell-titlebar]';
/**
 * The right-hand action group: `#conversation-header-actions` (2026-07) or the
 * app-shell title bar's right slot (2026-09), which holds Share and "…".
 */
const HEADER_ACTIONS_SELECTOR = '#conversation-header-actions, [data-app-shell-header-obstacle]';

/**
 * The element whose subtree holds the header's right-hand actions, for
 * MutationObserver filters: `#conversation-header-actions` (2026-07) or the
 * whole app-shell title bar (2026-09 — its right slot is re-rendered, not
 * patched, when the conversation changes).
 */
function currentHeaderCandidates(selector: string): HTMLElement[] {
  const elements = Array.from(document.querySelectorAll<HTMLElement>(selector));
  const inside = elements.filter(el => el.closest('[data-app-shell-active-page]')?.getAttribute('data-app-shell-active-page') === 'true');
  // Some releases place a single shared title bar outside all retained pages.
  return inside.length ? inside : elements.filter(el => !el.closest('[data-app-shell-active-page]'));
}

export function findHeaderActionsRoot(): HTMLElement | null {
  return currentHeaderCandidates('#conversation-header-actions, header[data-app-shell-titlebar], header#page-header')[0] ?? null;
}

export function findActivePageHeader(): HTMLElement | null {
  const candidates = currentHeaderCandidates(PAGE_HEADER_SELECTOR).filter(isUsablePageHeader);
  return (
    candidates
      .map((header, index) => {
        const rect = header.getBoundingClientRect();
        const visible =
          rect.width > 24 &&
          rect.height > 24 &&
          rect.right > 0 &&
          rect.bottom > 0 &&
          rect.left < window.innerWidth &&
          rect.top < window.innerHeight;
        const hasOptions = Boolean(
          header.querySelector('[data-testid="conversation-options-button"]'),
        );
        return { header, index, score: (visible ? 100 : 0) + (hasOptions ? 10 : 0) };
      })
      .sort((left, right) => right.score - left.score || right.index - left.index)[0]?.header ??
    null
  );
}

/**
 * The horizontal action row that holds the "…" conversation-options button.
 * Returns null outside a conversation (or on layouts without that button).
 */
export function findOptionsButtonRow(): HeaderActionSlot | null {
  const pageHeader = findActivePageHeader();
  const titlebar = pageHeader?.querySelector<HTMLElement>('[data-app-shell-main-titlebar]');
  if (titlebar) return findOwnedHeaderActionsSlot(titlebar);
  const options = pageHeader?.querySelector<HTMLElement>(
    '[data-testid="conversation-options-button"]',
  );
  const header = options?.closest<HTMLElement>(HEADER_ACTIONS_SELECTOR) ?? null;
  if (!pageHeader || !header || !options) return null;

  const horizontal = findHorizontalRowAncestor(options, 7);
  if (horizontal) {
    return { parent: horizontal.parent, before: horizontal.before, styleSource: options };
  }

  // JSDOM and occasionally an early hydration frame do not expose computed
  // layout yet. Bound the structural fallback to the semantic header root so
  // we cannot drift into the full page header/model picker.
  if (!header.contains(options)) return null;
  let child: HTMLElement = options;
  let parent = options.parentElement;
  while (parent && parent !== header) {
    if (
      parent.querySelectorAll('button').length > 1 ||
      /(?:^|\s)flex(?:\s|$)/.test(parent.className)
    ) {
      return { parent, before: child, styleSource: options };
    }
    child = parent;
    parent = parent.parentElement;
  }
  return { parent: header, before: child, styleSource: options };
}

/** Keep action placement independent of the native menu/share buttons and their classes. */
function findOwnedHeaderActionsSlot(titlebar: HTMLElement): HeaderActionSlot | null {
  if (wouldStackVertically(titlebar)) {
    titlebar.querySelector('[data-gv-header-actions]')?.remove();
    return null;
  }
  const nativeRight = titlebar.querySelector<HTMLElement>(
    ':scope > [data-app-shell-header-obstacle]',
  );
  const parent = nativeRight && !wouldStackVertically(nativeRight) ? nativeRight : titlebar;
  let group = titlebar.querySelector<HTMLElement>('[data-gv-header-actions]');
  if (!group) {
    group = document.createElement('div');
    group.setAttribute('data-gv-header-actions', '');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'GPT-Voyager');
    group.className = 'gv-header-actions';
    Object.assign(group.style, {
      display: 'inline-flex',
      flexDirection: 'row',
      flexWrap: 'nowrap',
      alignItems: 'center',
      gap: '4px',
      flex: '0 0 auto',
      pointerEvents: 'auto',
    });
  }
  if (group.parentElement !== parent) {
    if (parent === nativeRight) parent.prepend(group);
    else parent.appendChild(group);
  }
  const margin = parent === titlebar ? 'auto' : '0px';
  if (group.style.marginInlineStart !== margin) group.style.marginInlineStart = margin;
  // Left-side optional shortcuts still need a real native icon-button template.
  const styleSource =
    Array.from((nativeRight ?? titlebar).querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => !button.closest('[data-gv-header-actions]'),
    ) ?? document.createElement('button');
  return { parent: group, before: null, styleSource, owned: true };
}

/**
 * True when block-level children of `el` would stack vertically rather than
 * flow in a row. Our injected buttons are `display: flex` (block-level), so any
 * container that isn't a confirmed horizontal row will stack them.
 */
export function wouldStackVertically(el: HTMLElement): boolean {
  const cs = getComputedStyle(el);
  if (cs.display === 'flex' || cs.display === 'inline-flex') {
    return cs.flexDirection === 'column' || cs.flexDirection === 'column-reverse';
  }
  // Grid placement is unpredictable; inline wrappers (ChatGPT's Radix tooltip
  // spans) put block-level children into stacked anonymous blocks.
  return true;
}

/**
 * Walk up from `start` to the nearest ancestor that lays children out
 * horizontally, returning that ancestor plus the child on the path back to
 * `start` — so `insertBefore(btn, child)` lands to the LEFT of the cluster.
 *
 * Bounded by depth and by width (≤ half the viewport) so we never drift up into
 * the full-width page header and land beside the model picker.
 */
export function findHorizontalRowAncestor(
  start: HTMLElement,
  maxDepth = 5,
): { parent: HTMLElement; before: HTMLElement } | null {
  const widthLimit = Math.max(window.innerWidth * 0.5, 320);
  let child: HTMLElement = start;
  let parent: HTMLElement | null = start.parentElement;
  let depth = 0;
  while (parent && parent !== document.body && depth < maxDepth) {
    if (parent.getBoundingClientRect().width > widthLimit) break;
    if (!wouldStackVertically(parent)) return { parent, before: child };
    child = parent;
    parent = parent.parentElement;
    depth++;
  }
  return null;
}

/**
 * Slot at the LEFT end of the conversation header, mirroring `findOptionsButtonRow`
 * for the other side. Verified live (2026-08):
 *
 *   header#page-header                    (flex, justify-between)
 *     ├ div.absolute.start-1/2 …          the centred Chat/Work switcher
 *     ├ div.flex.flex-1.items-center      ← the left group
 *     │   └ div.translucent-surface…      ChatGPT's own left cluster: empty
 *     │                                   while the sidebar is open, holds the
 *     │                                   sidebar/search buttons when collapsed
 *     └ div[data-testid="thread-header-right-actions-container"]
 *
 * We append AFTER ChatGPT's own cluster so its buttons keep their positions and
 * ours follows them. The centred switcher is `position: absolute`, so it is
 * skipped by the layout check rather than by matching its class names.
 *
 * There is no button on this side to clone styling from while the sidebar is
 * open, so `styleSource` falls back to the "…" options button on the right —
 * same header, same 36×36 icon-button treatment.
 */
export function findHeaderLeftSlot(): HeaderActionSlot | null {
  const header = findActivePageHeader();
  if (!header) return null;

  const appShellTitlebar = header.querySelector<HTMLElement>(APP_SHELL_MAIN_TITLEBAR_SELECTOR);
  if (appShellTitlebar) return findAppShellHeaderLeftSlot(appShellTitlebar);

  const rightActions = header.querySelector<HTMLElement>(
    `[data-testid="thread-header-right-actions-container"], ${HEADER_ACTIONS_SELECTOR}`,
  );

  const leftGroup = Array.from(header.children).find((child): child is HTMLElement => {
    if (!(child instanceof HTMLElement)) return false;
    if (rightActions && (child === rightActions || child.contains(rightActions))) return false;
    // The centred switcher floats above the row; only the in-flow group counts.
    return getComputedStyle(child).position !== 'absolute';
  });
  if (!leftGroup) return null;

  const styleSource =
    findOptionsButtonRow()?.styleSource ?? header.querySelector<HTMLElement>('button') ?? leftGroup;

  const cluster = leftGroup.querySelector<HTMLElement>('.translucent-surface');
  if (cluster) return { parent: cluster, before: null, styleSource };
  return { parent: leftGroup, before: null, styleSource };
}

/**
 * 2026-09 app shell: `header[data-app-shell-titlebar]` is `pointer-events: none`
 * — only ChatGPT's own `pointer-events-auto` wrappers take clicks — and the
 * main title bar (`[data-app-shell-main-titlebar]`, the part above the thread)
 * keeps its buttons in an `ms-auto` group on the right. Its first
 * `[data-app-shell-header-obstacle]` is the start slot above the sidebar, so the
 * generic lookup mistook that for the right-hand actions and appended our
 * cluster after the `ms-auto` group: on the right, and unclickable.
 *
 * Our left cluster lives in a wrapper of our own at the start of the main title
 * bar, which re-enables pointer events for whatever we put in it.
 */
const APP_SHELL_MAIN_TITLEBAR_SELECTOR = '[data-app-shell-main-titlebar]';
const LEFT_SLOT_ATTR = 'data-gv-header-left-slot';

function findAppShellHeaderLeftSlot(titlebar: HTMLElement): HeaderActionSlot {
  let wrapper = titlebar.querySelector<HTMLElement>(`:scope > [${LEFT_SLOT_ATTR}]`);
  if (!wrapper) {
    wrapper = document.createElement('div');
    wrapper.setAttribute(LEFT_SLOT_ATTR, '');
    Object.assign(wrapper.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      minWidth: '0',
      flex: '0 1 auto',
      pointerEvents: 'auto',
    });
    titlebar.insertBefore(wrapper, titlebar.firstChild);
  }
  const styleSource =
    findOptionsButtonRow()?.styleSource ?? titlebar.querySelector<HTMLElement>('button') ?? wrapper;
  return { parent: wrapper, before: null, styleSource };
}

/**
 * Best available slot next to ChatGPT's Share button, escaping any wrapper that
 * would stack us underneath it.
 */
export function findShareButtonSlot(): HeaderActionSlot | null {
  const share = currentHeaderCandidates('[data-testid="share-chat-button"]')[0];
  if (!share || !share.parentElement) return null;
  const horizontal = findHorizontalRowAncestor(share);
  if (horizontal) {
    return { parent: horizontal.parent, before: horizontal.before, styleSource: share };
  }
  return { parent: share.parentElement, before: share, styleSource: share };
}
