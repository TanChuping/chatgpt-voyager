import { layoutWidthEnabled, layoutWidthPercent } from '@/core/utils/layoutWidth';

export function watchLayoutWidth(
  widthKey: string,
  flagKey: string,
  fallback: number,
  apply: (percent: number, enabled: boolean) => void,
): () => void {
  let active = true;
  let initialized = false;
  let stored: Record<string, unknown> = {};
  const render = () => apply(
    layoutWidthPercent(stored[widthKey], fallback),
    layoutWidthEnabled(stored[widthKey], stored[flagKey], fallback),
  );
  const changes = (entries: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (!active || area !== 'sync' || (!entries[widthKey] && !entries[flagKey])) return;
    if (entries[widthKey]) stored[widthKey] = entries[widthKey].newValue;
    if (entries[flagKey]) stored[flagKey] = entries[flagKey].newValue;
    if (initialized || (widthKey in stored && flagKey in stored)) render();
  };
  try {
    chrome.storage?.onChanged?.addListener(changes);
  } catch {
    // Extension shutdown can invalidate a previously accessible API.
  }
  try {
    chrome.storage?.sync?.get([widthKey, flagKey], result => {
      if (!active) return;
      // Preserve newer sync notifications, including deletion of either key.
      initialized = true;
      stored = { ...result, ...stored };
      render();
    });
  } catch {
    // A later settings notification can still supply the current values.
  }
  return () => {
    active = false;
    try {
      chrome.storage?.onChanged?.removeListener(changes);
    } catch {
      // The context may already be gone.
    }
  };
}
