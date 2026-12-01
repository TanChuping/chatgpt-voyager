import { beforeEach, describe, expect, it, vi } from 'vitest';

import mermaid from 'mermaid';

import {
  _resetMermaidLoader,
  isGenericLanguageLabel,
  isMermaidCode,
  isParseableMermaid,
  normalizeWhitespace,
  startMermaid,
  stopMermaid,
} from '../index';

// Mock the dynamic import of 'mermaid'. `parse` is included so the parse-gate
// (isParseableMermaid) can be exercised; the real mermaid exposes it too.
vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(),
    parse: vi.fn(),
  },
}));

describe('Mermaid dynamic loading', () => {
  beforeEach(() => {
    _resetMermaidLoader();
    vi.clearAllMocks();
  });

  it('keeps unrelated host controls and diagnostic text after a diagram parse fails', async () => {
    document.body.innerHTML = '<section id="details-pane">Syntax error notes</section><div><button class="copy-button">Copy another block</button><pre><code class="language-mermaid">graph TD broken</code></pre></div>';
    const other = document.querySelector('.copy-button')!;
    const originalParent = other.parentElement;
    vi.mocked(chrome.storage.sync.get).mockImplementation(((_keys: unknown, cb: (v: object) => void) => cb({ gvMermaidEnabled: true })) as typeof chrome.storage.sync.get);
    vi.mocked(mermaid.render).mockRejectedValueOnce(new Error('Expected <node>'));
    startMermaid();
    try {
      await vi.waitFor(() => expect(document.querySelector('.gv-mermaid-diagram')).not.toBeNull());
      expect(document.querySelector('#details-pane')?.textContent).toBe('Syntax error notes');
      expect(document.querySelector('.gv-mermaid-diagram')?.textContent).toContain('Expected <node>');
      expect(other.parentElement).toBe(originalParent);
    } finally { stopMermaid(); }
    expect(other.isConnected).toBe(true);
  });

  it('releases document drag listeners when the fullscreen viewer closes', async () => {
    document.body.innerHTML = '<pre><code class="language-mermaid">graph TD\nA --> B</code></pre>';
    vi.mocked(chrome.storage.sync.get).mockImplementation(((_keys: unknown, cb: (v: object) => void) => cb({ gvMermaidEnabled: true })) as typeof chrome.storage.sync.get);
    vi.mocked(mermaid.render).mockResolvedValueOnce({ svg: '<svg></svg>' } as never);
    startMermaid();
    try {
      await vi.waitFor(() => expect(document.querySelector('.gv-mermaid-diagram svg')).not.toBeNull());
      document.querySelector<HTMLElement>('.gv-mermaid-diagram')!.click();
      const content = document.querySelector<HTMLElement>('.gv-mermaid-modal-content')!;
      stopMermaid();
      content.dispatchEvent(new MouseEvent('mousedown'));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 123 }));
      expect(content.style.transform).not.toContain('123px');
    } finally { stopMermaid(); document.body.replaceChildren(); }
  });

  describe('isMermaidCode', () => {
    it('should detect flowchart syntax', () => {
      const code = `flowchart TD
        A[Start] --> B{Is it working?}
        B -- Yes --> C[Great!]
        B -- No --> D[Fix it]
        D --> B`;
      expect(isMermaidCode(code)).toBe(true);
    });

    it('should detect mermaid comment prefix (%%)', () => {
      const code = `%% This is a mermaid diagram
        graph TD
        A --> B
        B --> C`;
      expect(isMermaidCode(code)).toBe(true);
    });

    // C4 diagrams
    it('should detect xychart-beta syntax', () => {
      const code = `xychart-beta
        title "Sales Revenue"
        x-axis [jan, feb, mar, apr]
        y-axis "Revenue (in $)" 4000 --> 11000
        bar [5000, 6000, 7500, 8200]`;
      expect(isMermaidCode(code)).toBe(true);
    });

    it('should detect short but complete graph syntax', () => {
      expect(isMermaidCode('graph TD\n  A --> B')).toBe(true);
    });

    it('should detect two-line complete flowchart syntax', () => {
      const code = `flowchart TD
        A[Start] --> B[End]`;
      expect(isMermaidCode(code)).toBe(true);
    });

    it('should reject code with incomplete endings', () => {
      const code = `flowchart TD
        A[Start] --> B{Decision}
        B -- Yes --> C[Process]
        C -->`;
      expect(isMermaidCode(code)).toBe(false);
    });

    it('should reject non-mermaid code', () => {
      const code = `function hello() {
        console.log("Hello World");
        return true;
        // some more code here to pass length check
      }`;
      expect(isMermaidCode(code)).toBe(false);
    });

    it('should be case-insensitive for keywords', () => {
      const code = `FLOWCHART TD
        A[Start] --> B[Process]
        B --> C[End]
        C --> D[Done]`;
      expect(isMermaidCode(code)).toBe(true);
    });

    // Word-boundary guard: a keyword glued to more letters/digits is a
    // different word, not a diagram declaration.
    it('should reject "graphql" (keyword glued to more letters)', () => {
      const code = `graphql query language reference
        type Query { user(id: ID!): User }`;
      expect(isMermaidCode(code)).toBe(false);
    });

    it('should still detect block-beta after the boundary tightening', () => {
      const code = `block-beta
        columns 3
        a["A"] b["B"] c["C"]`;
      expect(isMermaidCode(code)).toBe(true);
    });
  });

  describe('normalizeWhitespace', () => {
    it('should remove BOM character', () => {
      const input = '\uFEFFgraph TD';
      expect(normalizeWhitespace(input)).toBe('graph TD');
    });

    it('should handle mixed special whitespace', () => {
      const input = 'graph\u00A0TD\u200B\u2003A\u2009-->\u3000B';
      expect(normalizeWhitespace(input)).toBe('graph TD A --> B');
    });

    it('should leave standard whitespace unchanged', () => {
      const input = 'graph TD\n  A --> B\n  B --> C';
      expect(normalizeWhitespace(input)).toBe('graph TD\n  A --> B\n  B --> C');
    });
  });

  describe('isGenericLanguageLabel', () => {
    it('should return true for null (no label)', () => {
      expect(isGenericLanguageLabel(null)).toBe(true);
    });

    it('should return true for generic English labels', () => {
      expect(isGenericLanguageLabel('code')).toBe(true);
      expect(isGenericLanguageLabel('text')).toBe(true);
      expect(isGenericLanguageLabel('plaintext')).toBe(true);
      expect(isGenericLanguageLabel('snippet')).toBe(true);
      expect(isGenericLanguageLabel('example')).toBe(true);
    });

    it('should return true for generic Chinese labels', () => {
      expect(isGenericLanguageLabel('代码块')).toBe(true);
      expect(isGenericLanguageLabel('代码')).toBe(true);
      expect(isGenericLanguageLabel('示例')).toBe(true);
    });

    it('should return false for specific programming languages', () => {
      expect(isGenericLanguageLabel('python')).toBe(false);
      expect(isGenericLanguageLabel('javascript')).toBe(false);
      expect(isGenericLanguageLabel('typescript')).toBe(false);
      expect(isGenericLanguageLabel('rust')).toBe(false);
      expect(isGenericLanguageLabel('matlab')).toBe(false);
    });

    it('should be case-insensitive', () => {
      expect(isGenericLanguageLabel('Code')).toBe(true);
      expect(isGenericLanguageLabel('TEXT')).toBe(true);
      expect(isGenericLanguageLabel('Plaintext')).toBe(true);
    });
  });

  describe('isParseableMermaid (parse gate)', () => {
    beforeEach(() => {
      _resetMermaidLoader();
      vi.clearAllMocks();
    });

    it('returns true and uses suppressErrors when mermaid.parse accepts the code', async () => {
      vi.mocked(mermaid.parse).mockResolvedValue(true as never);
      await expect(isParseableMermaid('graph TD\n  A --> B')).resolves.toBe(true);
      expect(mermaid.parse).toHaveBeenCalledWith('graph TD\n  A --> B', { suppressErrors: true });
    });

    it('returns false when mermaid.parse resolves false (suppressErrors soft-fail)', async () => {
      vi.mocked(mermaid.parse).mockResolvedValue(false as never);
      await expect(isParseableMermaid('not a diagram')).resolves.toBe(false);
    });

    it('falls back to true when the loaded mermaid has no parse() (legacy v9 build)', async () => {
      const realParse = (mermaid as { parse?: unknown }).parse;
      (mermaid as { parse?: unknown }).parse = undefined;
      try {
        await expect(isParseableMermaid('graph TD\n  A --> B')).resolves.toBe(true);
      } finally {
        (mermaid as { parse?: unknown }).parse = realParse;
      }
    });

    // The two gates compose: the cheap keyword pre-filter lets "<keyword> <prose>"
    // slip through, but the parse gate authoritatively rejects it so prose that
    // merely starts with "graph"/"block"/etc. is never wrapped or rendered.
    it('rejects keyword-prefixed prose that slips past the isMermaidCode pre-filter', async () => {
      const prose = 'graph theory is a branch of mathematics\nthat studies pairwise relations';
      expect(isMermaidCode(prose)).toBe(true); // cheap filter: a false positive
      vi.mocked(mermaid.parse).mockRejectedValue(new Error('Parse error'));
      await expect(isParseableMermaid(prose)).resolves.toBe(false); // authoritative reject
    });
  });
});
