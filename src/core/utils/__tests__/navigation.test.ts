import { describe, expect, it, vi } from "vitest";
import { buildConversationIdFromUrl, buildLegacyConversationIdFromUrl, buildRouteConversationIdFromUrl, extractConversationIdFromUrl, isSameConversationRoute, normalizeConversationUrl } from "../conversationIdentity";
import { buildStarredMessageUrl } from "../starredNavigation";
import { addPageExitListener } from "../pageLifecycle";

describe('conversationIdentity', () => {
  it('ignores query parameters when building stable conversation ids', () => {
    const baseUrl = 'https://chatgpt.com/c/abc123?hl=en';
    const changedQueryUrl = 'https://chatgpt.com/c/abc123?hl=zh-CN&utm_source=feed';

    expect(buildConversationIdFromUrl(baseUrl)).toBe(buildConversationIdFromUrl(changedQueryUrl));
    expect(buildConversationIdFromUrl(baseUrl)).toBe('gpt:conv:abc123');
    expect(buildRouteConversationIdFromUrl(baseUrl)).toBe(
      buildRouteConversationIdFromUrl(changedQueryUrl),
    );
    expect(buildLegacyConversationIdFromUrl(baseUrl)).not.toBe(
      buildLegacyConversationIdFromUrl(changedQueryUrl),
    );
  });

  it('normalizes conversation routes by stripping query and hash', () => {
    const firstUrl = 'https://chatgpt.com/fr/c/abc123?hl=en#gv-turn-u-1';
    const secondUrl = 'https://chatgpt.com/fr/c/abc123?utm_source=sidebar';

    expect(normalizeConversationUrl(firstUrl)).toBe('https://chatgpt.com/c/abc123');
    expect(isSameConversationRoute(firstUrl, secondUrl)).toBe(true);
  });

  it('extracts the same native conversation id with or without ChatGPT locale prefixes', () => {
    expect(extractConversationIdFromUrl('https://chatgpt.com/fr/c/620969b23c467077')).toBe(
      '620969b23c467077',
    );
    expect(extractConversationIdFromUrl('https://chatgpt.com/c/620969b23c467077')).toBe(
      '620969b23c467077',
    );
    expect(
      buildConversationIdFromUrl(
        'https://chatgpt.com/fr/c/620969b23c467077?hl=zh&pageId=none',
      ),
    ).toBe('gpt:conv:620969b23c467077');
  });
});

const messageId = '12345678-1234-1234-1234-123456789abc';

describe('starred message navigation', () => {
  it('loads an old favorite through ChatGPT before positioning the timeline', () => {
    const url = new URL(
      buildStarredMessageUrl('https://chatgpt.com/c/conversation', `u-${messageId}`),
    );
    expect(url.searchParams.get('messageId')).toBe(messageId);
    expect(url.hash).toBe(`#gv-turn-u-${messageId}`);
    expect(url.pathname).toBe('/c/conversation');
  });

  it('preserves project routes and unrelated parameters, replacing stale targets', () => {
    const url = new URL(
      buildStarredMessageUrl(
        'https://chatgpt.com/g/g-project/c/conversation?model=auto&messageId=old#old',
        `u-${messageId}`,
      ),
    );
    expect(url.pathname).toBe('/g/g-project/c/conversation');
    expect(url.searchParams.get('model')).toBe('auto');
    expect(url.searchParams.getAll('messageId')).toEqual([messageId]);
    expect(url.hash).toBe(`#gv-turn-u-${messageId}`);
  });

  it('supports legacy ChatGPT host and raw message UUIDs', () => {
    const url = new URL(buildStarredMessageUrl('https://chat.openai.com/c/conv', messageId));
    expect(url.hostname).toBe('chat.openai.com');
    expect(url.searchParams.get('messageId')).toBe(messageId);
  });

  it('keeps synthetic old turn IDs on the existing fragment path', () => {
    const url = new URL(
      buildStarredMessageUrl('https://chatgpt.com/c/conv?messageId=old', 'u-3-text-hash'),
    );
    expect(url.searchParams.has('messageId')).toBe(false);
    expect(url.hash).toBe('#gv-turn-u-3-text-hash');
  });

  it('does not apply the private-chat loader parameter to shared links or other sites', () => {
    for (const base of ['https://chatgpt.com/share/shared', 'https://example.com/c/conv']) {
      const url = new URL(buildStarredMessageUrl(base, `u-${messageId}`));
      expect(url.searchParams.has('messageId')).toBe(false);
      expect(url.hash).toBe(`#gv-turn-u-${messageId}`);
    }
  });
});

function dispatchPageHide(persisted: boolean): void {
  const event = new Event('pagehide') as PageTransitionEvent;
  Object.defineProperty(event, 'persisted', { value: persisted });
  window.dispatchEvent(event);
}

describe('addPageExitListener', () => {
  it('ignores beforeunload because a download navigation can leave the page alive', () => {
    const cleanup = vi.fn();
    const remove = addPageExitListener(cleanup);

    window.dispatchEvent(new Event('beforeunload'));

    expect(cleanup).not.toHaveBeenCalled();
    remove();
  });

  it('cleans up once when the document is really discarded', () => {
    const cleanup = vi.fn();
    addPageExitListener(cleanup);

    dispatchPageHide(false);
    dispatchPageHide(false);

    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('keeps features alive while the document is stored in the back-forward cache', () => {
    const cleanup = vi.fn();
    const remove = addPageExitListener(cleanup);

    dispatchPageHide(true);

    expect(cleanup).not.toHaveBeenCalled();
    remove();
  });
});
