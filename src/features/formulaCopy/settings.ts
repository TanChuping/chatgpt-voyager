import browser from 'webextension-polyfill';

import { type FormulaCopyFormat, isFormulaCopyFormat, StorageKeys } from '@/core/types/common';

const FORMAT = StorageKeys.FORMULA_COPY_FORMAT;
const INLINE = StorageKeys.FORMULA_COPY_ANKI_INLINE;

/** Shared by the popup and already-open tabs. Observe before reading so a
 * restore or quick toggle cannot be overwritten by a stale startup snapshot. */
export function watchFormulaCopySettings(
  setFormat: (format: FormulaCopyFormat) => void,
  setInline: (inline: boolean) => void,
  fallback: FormulaCopyFormat = 'latex',
): () => void {
  let active = true;
  let formatChanged = false;
  let inlineChanged = false;
  const applyFormat = (value: unknown) => setFormat(isFormulaCopyFormat(value) ? value : fallback);
  const changed: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (!active || area !== 'sync') return;
    if (changes[FORMAT]) {
      formatChanged = true;
      applyFormat(changes[FORMAT].newValue);
    }
    if (changes[INLINE]) {
      inlineChanged = true;
      setInline(changes[INLINE].newValue === true);
    }
  };

  browser.storage.onChanged.addListener(changed);
  void browser.storage.sync
    .get([FORMAT, INLINE])
    .then((values) => {
      if (!active) return;
      if (!formatChanged) applyFormat(values[FORMAT]);
      if (!inlineChanged) setInline(values[INLINE] === true);
    })
    .catch((error) => {
      console.warn('[GPT-Voyager] Could not load formula copy settings', error);
    });

  return () => {
    active = false;
    browser.storage.onChanged.removeListener(changed);
  };
}
