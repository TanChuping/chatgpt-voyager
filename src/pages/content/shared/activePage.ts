/** The app shell retains old pages and briefly has no active page during a swap. */
export function findActivePageScope(): Document | HTMLElement | null {
  const active = document.querySelector<HTMLElement>('[data-app-shell-active-page="true"]');
  return active ?? (document.querySelector('[data-app-shell-active-page]') ? null : document);
}

/** With several mounted shells the marker and the URL can change in either order. */
export function canConfirmPageRoute(
  previous: Document | HTMLElement | null,
  scope: Document | HTMLElement,
  routeChanged: boolean,
): boolean {
  if (!(previous instanceof HTMLElement) || !previous.isConnected || !(scope instanceof HTMLElement)) return true;
  if ((previous !== scope) === routeChanged) return true;
  return document.querySelectorAll('[data-app-shell-active-page]').length <= 1;
}
