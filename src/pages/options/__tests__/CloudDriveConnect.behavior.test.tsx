import React, { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import CloudSyncWorkbench from '../CloudSyncWorkbench';
import { OFFICIAL_CWS_EXTENSION_ID, PRODUCTION_GOOGLE_OAUTH_CLIENT_ID } from '../cloudDriveClient';

vi.mock('@/contexts/LanguageContext', async () => {
  const { default: en } = await import('@/locales/en/messages.json');
  const t = (key: keyof typeof en) => en[key].message;
  return { useLanguage: () => ({ t }) };
});

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it.each([false, true])('starts OAuth on a fresh button click (access already granted = %s)', async (alreadyGranted) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let granted = alreadyGranted;
  let inClick = false;
  const request = vi.fn(async () => { granted = true; return true; });
  const token = vi.fn((_options: unknown, cb: (token?: string) => void) => {
    // This models a host requiring a new click. It does not assert Chrome always requires one.
    if (!inClick) throw new Error('test: OAuth started outside the click');
    cb('mock-token');
  });
  const chromeMock = {
    extension: { inIncognitoContext: false },
    runtime: { id: OFFICIAL_CWS_EXTENSION_ID, getManifest: () => ({
      oauth2: { client_id: PRODUCTION_GOOGLE_OAUTH_CLIENT_ID },
    }) },
    tabs: { query: async () => [], onUpdated: { addListener: vi.fn(), removeListener: vi.fn() } },
    permissions: { request, contains: async () => granted },
    get identity() { return granted ? { getAuthToken: token } : undefined; },
  };
  vi.stubGlobal('chrome', chromeMock);
  const remote = vi.fn(async () => Response.json({
    user: { permissionId: 'owner-1', displayName: 'Sample Owner' },
  }));
  vi.stubGlobal('fetch', remote);

  const host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<CloudSyncWorkbench />);
  });
  const connect = () => [...host.querySelectorAll('button')]
    .find((button) => /^connect google drive$/i.test(button.textContent ?? ''))!;
  const click = async () => act(async () => {
    inClick = true;
    try { connect().click(); } finally { inClick = false; }
  });
  if (!alreadyGranted) {
    await click();
    expect(request).toHaveBeenCalledOnce();
    expect(token).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Extension access is enabled');
  }
  await click();
  expect(token).toHaveBeenCalledOnce();
  expect(remote).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('Sample Owner');
  expect(request).toHaveBeenCalledTimes(alreadyGranted ? 0 : 1);
});
