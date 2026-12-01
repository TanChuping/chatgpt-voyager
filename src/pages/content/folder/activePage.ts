export function currentFolderPage(): Document | HTMLElement {
  return document.querySelector<HTMLElement>('[data-app-shell-active-page="true"]') ?? document;
}

export function visibleOnFolderPage(element: HTMLElement): boolean {
  if (!element.isConnected || !currentFolderPage().contains(element)) return false;
  if (element.closest('[hidden], [inert], [aria-hidden="true"], [data-app-shell-active-page="false"]')) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  }
  return true;
}
