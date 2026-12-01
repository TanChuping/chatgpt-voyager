import { describe, expect, it } from 'vitest';

import {
  isReservedExtensionApiDomain,
  normalizeCustomWebsiteDomain,
  normalizeCustomWebsiteRegistrationDomains,
} from '../customWebsiteDomains';

describe('customWebsiteDomains', () => {
  it('identifies Google API, OAuth, and Chromium redirect domains as reserved', () => {
    expect(isReservedExtensionApiDomain('googleapis.com')).toBe(true);
    expect(isReservedExtensionApiDomain('https://www.googleapis.com/drive/v3/files')).toBe(true);
    expect(isReservedExtensionApiDomain('oauth2.googleapis.com')).toBe(true);
    expect(isReservedExtensionApiDomain('accounts.google.com')).toBe(true);
    expect(isReservedExtensionApiDomain('sub.googleusercontent.com')).toBe(true);
    expect(isReservedExtensionApiDomain('ofhnmgjaffpdldimjdenjoneocicolfi.chromiumapp.org')).toBe(
      true,
    );
  });

  it('preserves legitimate user custom websites including non-OAuth Google products', () => {
    expect(isReservedExtensionApiDomain('claude.ai')).toBe(false);
    expect(isReservedExtensionApiDomain('gemini.google.com')).toBe(false);
    expect(isReservedExtensionApiDomain('aistudio.google.com')).toBe(false);
    expect(normalizeCustomWebsiteDomain('https://www.Claude.ai/chats')).toBe('claude.ai');
  });

  it('filters reserved API domains and manifest defaults from content-script registration', () => {
    const manifestDefaults = new Set(['chatgpt.com', 'chat.openai.com']);
    const result = normalizeCustomWebsiteRegistrationDomains(
      [
        'https://www.googleapis.com/*',
        'accounts.google.com',
        'chatgpt.com',
        'https://claude.ai/new',
        'gemini.google.com',
        'claude.ai',
        '',
        null,
      ],
      manifestDefaults,
    );

    expect(result).toEqual(['claude.ai', 'gemini.google.com']);
  });
});
