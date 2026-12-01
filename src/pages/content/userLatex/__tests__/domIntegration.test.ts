import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseSegments, startUserLatex, stopUserLatex } from '../index';

/**
 * Build a synthetic ChatGPT user-message bubble. We mirror the live DOM as
 * close as we can without dragging in the full ProseMirror / Tailwind stack:
 *
 *   div[data-message-author-role="user"]
 *     └── div.user-message-bubble-color
 *          └── div.whitespace-pre-wrap   ← gets processed
 */
function mountUserBubble(text: string): HTMLElement {
  const container = document.createElement('div');
  container.setAttribute('data-message-author-role', 'user');
  const bubble = document.createElement('div');
  bubble.className = 'user-message-bubble-color';
  const leaf = document.createElement('div');
  leaf.className = 'max-w-full min-w-0 whitespace-pre-wrap';
  leaf.textContent = text;
  bubble.appendChild(leaf);
  container.appendChild(bubble);
  document.body.appendChild(container);
  return leaf;
}

/**
 * Same shape but as an *assistant* bubble. The renderer must skip these —
 * assistant text already comes back as rendered KaTeX from ChatGPT, and
 * running our renderer over it would either double-render or destroy the
 * existing HTML.
 */
function mountAssistantBubble(text: string): HTMLElement {
  const container = document.createElement('div');
  container.setAttribute('data-message-author-role', 'assistant');
  const leaf = document.createElement('div');
  leaf.className = 'whitespace-pre-wrap';
  leaf.textContent = text;
  container.appendChild(leaf);
  document.body.appendChild(container);
  return leaf;
}

describe('startUserLatex DOM integration', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    stopUserLatex();
    document.body.innerHTML = '';
  });

  it('renders each user bubble once with copyable source, keeping other content untouched', () => {
    const source = 'Solve $E=mc^2$ for me.';
    const inline = mountUserBubble(source);
    const display = mountUserBubble('Result: $$x^2$$');
    const plain = mountUserBubble('plain question');
    const assistant = mountAssistantBubble('native answer $a+b$');
    startUserLatex();
    expect(inline.dataset.userLatexOriginal).toBe(source);
    expect(inline.querySelector('.gv-user-latex-inline annotation[encoding="application/x-tex"]')?.textContent).toBe('E=mc^2');
    expect(display.querySelector('.gv-user-latex-display')).not.toBeNull();
    expect(assistant.innerHTML).toBe('native answer $a+b$');
    expect(plain.innerHTML).toBe('plain question');
    const rendered = inline.innerHTML;
    startUserLatex();
    expect(inline.innerHTML).toBe(rendered);
  });

  it('picks up bubbles added later via MutationObserver', async () => {
    vi.useFakeTimers();
    try {
      startUserLatex();
      const leaf = mountUserBubble('later $1+1=2$');
      // The observer is debounced 300 ms. Advance fake timers past that.
      await vi.advanceTimersByTimeAsync(400);
      expect(leaf.querySelector('.katex')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

it('recognizes math beside currency and distinguishes unmatched inline and display boundaries', () => {
  const text = 'Price $3.50$ or $5M or $20 then ';
  expect(parseSegments(text + '$2x+1$ and $$y$$')).toEqual([
    { kind: 'text', value: text },
    { kind: 'math', value: '2x+1', display: false },
    { kind: 'text', value: ' and ' },
    { kind: 'math', value: 'y', display: true },
  ]);
  expect(parseSegments('$x + $$y$$')).toEqual([
    { kind: 'text', value: '$x + ' }, { kind: 'math', value: 'y', display: true },
  ]);
  expect(parseSegments('')).toEqual([]);
  for (const input of ['Costs $100 and $200', 'only $one dollar', 'only $$unclosed']) {
    expect(parseSegments(input)).toEqual([{ kind: 'text', value: input }]);
  }
});
