import { afterEach, describe, expect, it, vi } from 'vitest';

import { PDFPrintService } from '../PDFPrintService';

describe('PDFPrintService', () => {
  afterEach(() => {
    try {
      window.dispatchEvent(new Event('afterprint'));
    } catch {
      /* ignore */
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    document.title = 'ChatGPT';
    try {
      window.history.pushState({}, '', '/');
    } catch {
      /* ignore */
    }
  });

  it('triggers print and cleans up container on afterprint', async () => {
    vi.useFakeTimers();
    window.print = vi.fn();

    const exportPromise = PDFPrintService.export([{ user: 'u', assistant: 'a', starred: false }], {
      url: 'https://gemini.google.com/app/x',
      exportedAt: new Date().toISOString(),
      count: 1,
      title: 'My Chat',
    });

    await vi.advanceTimersByTimeAsync(100);
    await exportPromise;

    const css = document.getElementById('gv-pdf-print-styles')?.textContent;
    expect(css).toContain('body.gv-pdf-printing > *:not(#gv-pdf-print-container)');
    expect(css).toContain('.katex .vlist-t');
    expect(window.print).toHaveBeenCalledOnce();
    expect(document.getElementById('gv-pdf-print-container')).toBeTruthy();

    window.dispatchEvent(new Event('afterprint'));
    expect(document.getElementById('gv-pdf-print-container')).toBeNull();
  });

  it('prints on Safari even when a remote image never finishes loading', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Version/17.0 Safari/605.1.15');
    vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.');
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    window.print = vi.fn();
    const assistantElement = document.createElement('div');
    assistantElement.innerHTML = '<img src="https://example.com/image.png" alt="image">';
    await PDFPrintService.export([{ user: 'question', assistant: 'answer', assistantElement, starred: false }], {
      url: 'https://chatgpt.com/c/test', exportedAt: new Date().toISOString(), count: 1,
    });
    expect(window.print).toHaveBeenCalledOnce();
  });

  it('falls back to captured text when rich user HTML extraction is empty', async () => {
    window.print = vi.fn();
    const userElement = document.createElement('div');

    await PDFPrintService.export(
      [
        {
          user: 'Fallback user message',
          assistant: 'Answer',
          starred: false,
          userElement,
        },
      ],
      {
        url: 'https://chatgpt.com/c/abc',
        exportedAt: new Date().toISOString(),
        count: 1,
        title: 'Fallback content',
      },
    );

    expect(document.querySelector('.gv-print-turn-user .gv-print-turn-text')?.textContent).toBe(
      'Fallback user message',
    );
  });

  it('reuses conversation print markup for document PDF content', async () => {
    document.title = 'Original Title';
    window.print = vi.fn();

    await PDFPrintService.exportDocument({
      title: 'Deep Research Report',
      url: 'https://gemini.google.com/app/x',
      exportedAt: new Date().toISOString(),
      markdown: '# Markdown heading',
      html: '<div class="markdown-main-panel"><h2>HTML heading</h2><p>HTML body</p></div>',
    });

    const turn = document.querySelector('.gv-print-turn');
    const reportContainer = document.querySelector('.gv-print-report-content');
    const coverTitle = document.querySelector('.gv-print-cover-title');
    const turnText = document.querySelector('.gv-print-turn-text');
    expect(turn).toBeTruthy();
    expect(reportContainer).toBeNull();
    expect(coverTitle?.textContent).toContain('Deep Research Report');
    expect(turnText?.textContent).toContain('HTML heading');
    expect(turnText?.textContent).not.toContain('Markdown heading');
  });

  it('normalizes metadata title suffix when page title is generic', async () => {
    document.title = 'ChatGPT';
    window.print = vi.fn();

    await PDFPrintService.export([{ user: 'u', assistant: 'a', starred: false }], {
      url: 'https://chatgpt.com/c/x',
      exportedAt: new Date().toISOString(),
      count: 1,
      title: 'Mortgage repayment comparison - ChatGPT',
    });

    const coverTitle = document.querySelector('.gv-print-cover-title');
    expect(coverTitle?.textContent).toBe('Mortgage repayment comparison');
  });

  it('extracts title from native sidebar by conversation id and restores page title after print', async () => {
    vi.useFakeTimers();
    document.title = 'ChatGPT';
    window.print = vi.fn();

    window.history.pushState({}, '', '/c/abc12345');
    const nativeConversation = document.createElement('li');
    nativeConversation.setAttribute('data-testid', 'history-item-abc12345');
    const link = document.createElement('a');
    link.setAttribute('href', '/c/abc12345');
    const text = document.createElement('span');
    text.textContent = 'Mortgage repayment comparison';
    link.appendChild(text);
    nativeConversation.appendChild(link);
    document.body.appendChild(nativeConversation);

    const exportPromise = PDFPrintService.export([{ user: 'u', assistant: 'a', starred: false }], {
      url: 'https://chatgpt.com/c/abc12345',
      exportedAt: new Date().toISOString(),
      count: 1,
      title: 'Untitled Conversation',
    });

    await vi.advanceTimersByTimeAsync(100);
    await exportPromise;

    const coverTitle = document.querySelector('.gv-print-cover-title');
    expect(coverTitle?.textContent).toBe('Mortgage repayment comparison');
    expect(document.title).toBe('Mortgage repayment comparison - ChatGPT');

    window.dispatchEvent(new Event('afterprint'));
    expect(document.title).toBe('ChatGPT');
  });

  it('keeps omitEmptySections behavior for selected exports', async () => {
    document.title = 'Original Title';
    window.print = vi.fn();

    await PDFPrintService.export(
      [
        {
          user: '',
          assistant: 'Assistant only message',
          starred: false,
          omitEmptySections: true,
        },
      ],
      {
        url: 'https://gemini.google.com/app/x',
        exportedAt: new Date().toISOString(),
        count: 1,
        title: 'Selection Export',
      },
    );

    const userSection = document.querySelector('.gv-print-turn-user');
    const assistantSection = document.querySelector('.gv-print-turn-assistant');
    expect(userSection).toBeNull();
    expect(assistantSection?.textContent).toContain('Assistant only message');
  });

  it('still calls window.print when bridge element exists but has no listener', async () => {
    window.print = vi.fn();
    const bridge = document.createElement('div');
    bridge.id = 'gv-print-bridge';
    document.body.appendChild(bridge);

    await PDFPrintService.export([{ user: 'u', assistant: 'a', starred: false }], {
      url: 'https://gemini.google.com/app/x',
      exportedAt: new Date().toISOString(),
      count: 1,
      title: 'Bridge Fallback',
    });

    expect(window.print).toHaveBeenCalledOnce();
  });

  it('escapes quotes in header link href attribute', async () => {
    window.print = vi.fn();

    await PDFPrintService.export([{ user: 'u', assistant: 'a', starred: false }], {
      url: 'https://gemini.google.com/app/x" onclick="alert(1)',
      exportedAt: new Date().toISOString(),
      count: 1,
      title: 'Attribute Escape',
    });

    const link = document.querySelector('.gv-print-meta a');
    expect(link).toBeTruthy();
    expect(link?.getAttribute('onclick')).toBeNull();
    expect(link?.getAttribute('href')).toContain('" onclick="');
  });

  it('handles encoded characters in ChatGPT conversation ids', () => {
    const conversationId = 'ab%22%5D%5Ccd';
    const nativeConversation = document.createElement('li');
    nativeConversation.setAttribute('data-testid', 'history-item-encoded');

    const link = document.createElement('a');
    link.setAttribute('href', `/c/${conversationId}`);
    const text = document.createElement('span');
    text.textContent = 'Encoded conversation title';
    link.appendChild(text);
    nativeConversation.appendChild(link);
    document.body.appendChild(nativeConversation);

    let title: string | null = null;
    expect(() => {
      title = (
        PDFPrintService as unknown as {
          extractTitleFromNativeSidebarByConversationId: (id: unknown) => string | null;
        }
      ).extractTitleFromNativeSidebarByConversationId(conversationId);
    }).not.toThrow();
    expect(title).toBe('Encoded conversation title');
  });
});

it('restores the document immediately if afterprint is delivered inside window.print', async () => {
  vi.useFakeTimers();
  try {
    document.title = 'Original title';
    window.print = vi.fn(() => window.dispatchEvent(new Event('afterprint')));
    const operation = PDFPrintService.export([{user:'question',assistant:'answer',starred:false}], {
      title:'Transcript',url:location.href,count:1,exportedAt:new Date().toISOString()
    });
    await vi.advanceTimersByTimeAsync(100);
    await operation;
    expect(document.getElementById('gv-pdf-print-container')).toBeNull();
    expect(document.title).toBe('Original title');
  } finally { window.dispatchEvent(new Event('afterprint')); vi.useRealTimers(); }
});
