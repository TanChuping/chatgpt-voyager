import temml from 'temml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FormulaCopyService } from './FormulaCopyService';

// Mock dependencies
vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      sync: {
        get: vi.fn().mockResolvedValue({}),
      },
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    i18n: {
      getMessage: vi.fn((key) => key),
    },
  },
}));

vi.mock('temml', () => ({
  default: {
    renderToString: vi.fn(),
  },
}));

describe('FormulaCopyService', () => {
  let service: FormulaCopyService;

  // Mock clipboard API
  const writeMock = vi.fn();
  const writeTextMock = vi.fn();

  const originalBlob = globalThis.Blob;

  class TestBlob {
    private readonly parts: string[];

    constructor(parts: BlobPart[], _options?: BlobPropertyBag) {
      this.parts = parts.map((part) => (typeof part === 'string' ? part : String(part)));
    }

    public async text(): Promise<string> {
      return this.parts.join('');
    }
  }

  class TestClipboardItem {
    public readonly dataByType: Record<string, Blob>;

    constructor(dataByType: Record<string, Blob>) {
      this.dataByType = dataByType;
    }
  }

  function resetSingleton(): void {
    (FormulaCopyService as unknown as { instance: FormulaCopyService | null }).instance = null;
  }

  beforeEach(() => {
    // Reset mocks
    vi.clearAllMocks();

    // Mock navigator.clipboard
    Object.assign(navigator, {
      clipboard: {
        write: writeMock,
        writeText: writeTextMock,
      },
    });

    // Mock ClipboardItem
    (globalThis as unknown as { ClipboardItem: typeof TestClipboardItem }).ClipboardItem =
      TestClipboardItem;
    (globalThis as unknown as { Blob: typeof TestBlob }).Blob = TestBlob;

    resetSingleton();
    service = FormulaCopyService.getInstance();
  });

  afterEach(() => {
    if (service) {
      service.destroy();
    }
    document.body.innerHTML = '';
    (globalThis as unknown as { Blob: typeof originalBlob }).Blob = originalBlob;
    vi.clearAllMocks();
  });

  it('should initialize correctly', () => {
    service.initialize();
    expect(service.isServiceInitialized()).toBe(true);
  });

  it('should generate MathML when format is unicodemath (now mapped to MathML)', async () => {
    // Setup
    vi.mocked(temml.renderToString).mockReturnValue(
      '<math xmlns="http://www.w3.org/1998/Math/MathML" class="tml-display" style="display:block math;"><semantics><mrow><mtext class="tml-text">Result</mtext></mrow><annotation encoding="application/x-tex">x^2</annotation></semantics></math>',
    );

    // Reset instance first
    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'unicodemath' });

    // Create a mock event and element
    const mathElement = document.createElement('span');
    mathElement.setAttribute('data-math', 'x^2');
    mathElement.classList.add('math-inline');
    document.body.appendChild(mathElement);

    const clickEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: 100,
      clientY: 100,
    });

    // Dispatch click on the element
    service.initialize();
    mathElement.dispatchEvent(clickEvent);
    await Promise.resolve();

    // Assertions
    expect(temml.renderToString).toHaveBeenCalledWith(
      'x^2',
      expect.objectContaining({
        annotate: false,
        colorIsTextColor: true,
        displayMode: false,
        throwOnError: true,
        trust: false,
        xml: true,
      }),
    );

    // Verify clipboard write was called with rich content
    expect(writeMock).toHaveBeenCalled();
    const writtenItemsUnknown = writeMock.mock.calls[0]?.[0] as unknown;
    expect(Array.isArray(writtenItemsUnknown)).toBe(true);
    const writtenItems = writtenItemsUnknown as TestClipboardItem[];
    expect(writtenItems.length).toBeGreaterThan(0);

    const clipboardItem = writtenItems[0];

    expect(clipboardItem.dataByType['text/html']).toBeDefined();
    expect(clipboardItem.dataByType['text/plain']).toBeDefined();
    expect(clipboardItem.dataByType['application/mathml+xml']).toBeDefined();

    const htmlContent = await clipboardItem.dataByType['text/html'].text();
    const textContent = await clipboardItem.dataByType['text/plain'].text();
    const mathmlContent = await clipboardItem.dataByType['application/mathml+xml'].text();

    // Word-friendly MathML should be prefixed and must not include KaTeX <annotation> TeX payloads.
    expect(htmlContent).toContain('xmlns:mml="http://www.w3.org/1998/Math/MathML"');
    expect(htmlContent).toContain('<!--StartFragment-->');
    expect(htmlContent).toContain('<mml:math');
    expect(htmlContent).not.toContain('<annotation');
    expect(htmlContent).not.toContain('class=');
    expect(htmlContent).not.toContain('style=');
    expect(textContent).toContain('<mml:math');
    expect(mathmlContent).toContain('<mml:math');

    // Cleanup
    document.body.removeChild(mathElement);
  });

  it('should fall back to legacy copy when MathML MIME is rejected', async () => {
    vi.mocked(temml.renderToString).mockReturnValue(
      '<math xmlns="http://www.w3.org/1998/Math/MathML"><mrow><mtext>Result</mtext></mrow></math>',
    );

    const originalExecCommand = document.execCommand;
    Object.assign(document, {
      execCommand: vi.fn().mockReturnValue(true),
    });

    const unsupportedError =
      typeof DOMException === 'function'
        ? new DOMException('Type application/mathml+xml not supported on write.', 'NotAllowedError')
        : Object.assign(new Error('Type application/mathml+xml not supported on write.'), {
            name: 'NotAllowedError',
          });

    writeMock.mockRejectedValueOnce(unsupportedError).mockResolvedValueOnce(undefined);

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'unicodemath' });

    const mathElement = document.createElement('span');
    mathElement.setAttribute('data-math', 'x^2');
    mathElement.classList.add('math-inline');
    document.body.appendChild(mathElement);

    service.initialize();
    mathElement.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeMock).toHaveBeenCalledTimes(1);

    const firstItemsUnknown = writeMock.mock.calls[0]?.[0] as unknown;
    const firstItems = firstItemsUnknown as TestClipboardItem[];
    const firstClipboardItem = firstItems[0];
    expect(firstClipboardItem.dataByType['application/mathml+xml']).toBeDefined();
    expect(
      (document.execCommand as unknown as { mock?: { calls: unknown[] } }).mock?.calls.length,
    ).toBeGreaterThan(0);

    document.body.removeChild(mathElement);
    Object.assign(document, {
      execCommand: originalExecCommand,
    });
  });

  it('should fall back to writeText if write is not available', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    const mathElement = document.createElement('span');
    mathElement.setAttribute('data-math', 'x^2');
    document.body.appendChild(mathElement);

    service.initialize();
    mathElement.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenCalledWith('$x^2$');

    document.body.removeChild(mathElement);
  });

  it('should find data-math inside math container subtree', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    const container = document.createElement('span');
    container.classList.add('math-inline');

    const inner = document.createElement('span');
    inner.setAttribute('data-math', 'x^2');
    inner.textContent = 'x²';
    container.appendChild(inner);
    document.body.appendChild(container);

    service.initialize();
    container.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenCalledWith('$x^2$');

    document.body.removeChild(container);
  });

  it('should copy when clicking deep descendant inside math container', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    const container = document.createElement('span');
    container.classList.add('math-inline');

    const dataMathEl = document.createElement('span');
    dataMathEl.setAttribute('data-math', 'x^2');
    container.appendChild(dataMathEl);

    let deepest: HTMLElement = dataMathEl;
    for (let i = 0; i < 25; i += 1) {
      const next = document.createElement('span');
      next.textContent = `d${i}`;
      deepest.appendChild(next);
      deepest = next;
    }

    document.body.appendChild(container);

    service.initialize();
    deepest.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenCalledWith('$x^2$');

    document.body.removeChild(container);
  });

  it('should copy formula from AI Studio ms-katex container with annotation', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    // Create AI Studio ms-katex structure based on the real DOM
    const msKatex = document.createElement('ms-katex');
    msKatex.classList.add('inline', 'ng-star-inserted');

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.classList.add('rendered');

    const katexSpan = document.createElement('span');
    katexSpan.classList.add('katex');

    // Create the katex-mathml part with annotation
    const katexMathml = document.createElement('span');
    katexMathml.classList.add('katex-mathml');

    const math = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'math');
    const semantics = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'semantics');

    const mrow = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'mrow');
    const msub = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'msub');
    const mi1 = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'mi');
    mi1.textContent = 'π';
    const mi2 = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'mi');
    mi2.textContent = 'θ';
    msub.appendChild(mi1);
    msub.appendChild(mi2);
    mrow.appendChild(msub);

    const annotation = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'annotation');
    annotation.setAttribute('encoding', 'application/x-tex');
    annotation.textContent = '\\pi_\\theta';

    semantics.appendChild(mrow);
    semantics.appendChild(annotation);
    math.appendChild(semantics);
    katexMathml.appendChild(math);

    // Create the katex-html part (visual rendering)
    const katexHtml = document.createElement('span');
    katexHtml.classList.add('katex-html');
    katexHtml.setAttribute('aria-hidden', 'true');
    katexHtml.innerHTML = '<span class="base"><span class="mord">π<sub>θ</sub></span></span>';

    katexSpan.appendChild(katexMathml);
    katexSpan.appendChild(katexHtml);
    code.appendChild(katexSpan);
    pre.appendChild(code);
    msKatex.appendChild(pre);
    document.body.appendChild(msKatex);

    service.initialize();

    // Click on the katex-html part (where users typically click)
    katexHtml.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenCalledWith('$\\pi_\\theta$');

    document.body.removeChild(msKatex);
  });

  it('should copy ChatGPT KaTeX display formulas from annotation source', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    const display = document.createElement('span');
    display.classList.add('katex-display');

    const katexSpan = document.createElement('span');
    katexSpan.classList.add('katex');

    const mathml = document.createElement('span');
    mathml.classList.add('katex-mathml');

    const math = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'math');
    const semantics = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'semantics');
    const annotation = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'annotation');
    annotation.setAttribute('encoding', 'application/x-tex');
    annotation.textContent = '\\chi^2=\\sum \\frac{(O-E)^2}{E}';

    semantics.appendChild(annotation);
    math.appendChild(semantics);
    mathml.appendChild(math);

    const html = document.createElement('span');
    html.classList.add('katex-html');

    katexSpan.appendChild(mathml);
    katexSpan.appendChild(html);
    display.appendChild(katexSpan);
    document.body.appendChild(display);

    service.initialize();
    html.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenCalledWith('$$\\chi^2=\\sum \\frac{(O-E)^2}{E}$$');

    document.body.removeChild(display);
  });

  it('should detect display mode for AI Studio block formulas', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    // Create AI Studio ms-katex structure with display="block"
    const msKatex = document.createElement('ms-katex');
    msKatex.classList.add('block');

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.classList.add('rendered');

    const katexSpan = document.createElement('span');
    katexSpan.classList.add('katex');

    const katexMathml = document.createElement('span');
    katexMathml.classList.add('katex-mathml');

    // Math element with display="block" attribute
    const math = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'math');
    math.setAttribute('display', 'block');

    const semantics = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'semantics');
    const mrow = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'mrow');
    const mi = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'mi');
    mi.textContent = 'E';
    mrow.appendChild(mi);

    const annotation = document.createElementNS('http://www.w3.org/1998/Math/MathML', 'annotation');
    annotation.setAttribute('encoding', 'application/x-tex');
    annotation.textContent = 'E = mc^2';

    semantics.appendChild(mrow);
    semantics.appendChild(annotation);
    math.appendChild(semantics);
    katexMathml.appendChild(math);

    katexSpan.appendChild(katexMathml);
    code.appendChild(katexSpan);
    pre.appendChild(code);
    msKatex.appendChild(pre);
    document.body.appendChild(msKatex);

    service.initialize();
    msKatex.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    // Display mode should use $$ delimiters
    expect(writeTextMock).toHaveBeenCalledWith('$$E = mc^2$$');

    document.body.removeChild(msKatex);
  });

  it('should wrap both inline and display formulas with double dollar signs in notion format', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'notion' });

    const inlineMath = document.createElement('span');
    inlineMath.setAttribute('data-math', 'x^2');
    inlineMath.classList.add('math-inline');

    const displayMath = document.createElement('span');
    displayMath.setAttribute('data-math', 'E = mc^2');
    displayMath.classList.add('math-block');

    document.body.appendChild(inlineMath);
    document.body.appendChild(displayMath);

    service.initialize();

    inlineMath.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    displayMath.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenNthCalledWith(1, '$$x^2$$');
    expect(writeTextMock).toHaveBeenNthCalledWith(2, '$$E = mc^2$$');

    document.body.removeChild(inlineMath);
    document.body.removeChild(displayMath);
  });

  // ChatGPT's client-side KaTeX layout (captured live 2026-08) ships NO MathML:
  // no `.katex-mathml`, no `<annotation>`, no `<math>`. The raw TeX moved onto a
  // `role="math"` wrapper that *contains* `.katex-display` / `.katex`, so it can
  // only be reached with `closest`, never `querySelector`.
  function currentChatGptKatex(latex: string, display: boolean): HTMLElement {
    const wrapper = document.createElement('span');
    wrapper.setAttribute('role', 'math');
    wrapper.setAttribute('aria-label', latex);
    wrapper.setAttribute('data-math-source', latex);
    wrapper.setAttribute('data-client-katex-layout', '');

    const katex = document.createElement('span');
    katex.className = 'katex';
    const html = document.createElement('span');
    html.className = 'katex-html';
    html.setAttribute('aria-hidden', 'true');
    html.textContent = 'rendered glyphs';
    katex.appendChild(html);

    if (display) {
      wrapper.style.display = 'block';
      const katexDisplay = document.createElement('span');
      katexDisplay.className = 'katex-display';
      katexDisplay.appendChild(katex);
      wrapper.appendChild(katexDisplay);
    } else {
      wrapper.appendChild(katex);
    }

    return wrapper;
  }

  it('copies current ChatGPT inline KaTeX from data-math-source as $…$', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    const inline = currentChatGptKatex("f'(x)", false);
    document.body.appendChild(inline);

    service.initialize();
    inline.querySelector('.katex-html')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenCalledWith("$f'(x)$");

    document.body.removeChild(inline);
  });

  it('copies current ChatGPT block KaTeX from data-math-source as $$…$$', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    const block = currentChatGptKatex('C = B\\log_2\\left(1+\\frac{S}{N}\\right)', true);
    document.body.appendChild(block);

    service.initialize();
    block.querySelector('.katex-html')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenCalledWith('$$C = B\\log_2\\left(1+\\frac{S}{N}\\right)$$');

    document.body.removeChild(block);
  });

  // Robustness net: if ChatGPT renames both `.katex*` and `data-math-source`,
  // clicking should still copy via the ARIA role + TeX-shaped attribute value.
  it('still copies when only role="math" and a renamed source attribute survive', async () => {
    const clipboard = navigator.clipboard as unknown as { write?: unknown };
    clipboard.write = undefined;

    resetSingleton();
    service = FormulaCopyService.getInstance({ format: 'latex' });

    const wrapper = document.createElement('span');
    wrapper.setAttribute('role', 'math');
    wrapper.setAttribute('data-tex-src', '\\frac{a}{b}');
    const glyphs = document.createElement('span');
    glyphs.className = 'gpt-math-glyphs';
    glyphs.textContent = 'ab';
    wrapper.appendChild(glyphs);
    document.body.appendChild(wrapper);

    service.initialize();
    glyphs.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await Promise.resolve();

    expect(writeTextMock).toHaveBeenCalledWith('$\\frac{a}{b}$');

    document.body.removeChild(wrapper);
  });

  describe('selection copy (copy event)', () => {
    const INLINE_KATEX = `<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>e</mi></mrow><annotation encoding="application/x-tex">e^{i\\pi}+1=0</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">e iπ +1=0</span></span>`;
    const GPT_INLINE = `<span role="math" aria-label="f'(x)" data-math-source="f'(x)" data-client-katex-layout=""><span class="katex"><span class="katex-html" aria-hidden="true">f′(x)</span></span></span>`;
    const GPT_DISPLAY = `<span role="math" aria-label="E = mc^2" data-math-source="E = mc^2" data-client-katex-layout="" style="display: block;"><span class="katex-display"><span class="katex"><span class="katex-html" aria-hidden="true">E=mc2</span></span></span></span>`;

    function fakeCopyEvent(fragment: DocumentFragment) {
      const setData = vi.fn();
      const preventDefault = vi.fn();
      const stopImmediatePropagation = vi.fn();
      vi.spyOn(window, 'getSelection').mockReturnValue({
        isCollapsed: false,
        rangeCount: 1,
        getRangeAt: () => ({ cloneContents: () => fragment }) as unknown as Range,
      } as unknown as Selection);
      const event = {
        clipboardData: { setData },
        preventDefault,
        stopImmediatePropagation,
      } as unknown as ClipboardEvent;
      return { event, setData, preventDefault, stopImmediatePropagation };
    }

    function fragmentOf(html: string): DocumentFragment {
      const t = document.createElement('template');
      t.innerHTML = html;
      return t.content;
    }

    it('rewrites a math-containing selection to clean $…$ LaTeX', () => {
      service.initialize();
      const { event, setData, preventDefault, stopImmediatePropagation } = fakeCopyEvent(
        fragmentOf(`Euler’s identity is ${INLINE_KATEX}.`),
      );

      (service as unknown as { handleCopy: (e: ClipboardEvent) => void }).handleCopy(event);

      expect(preventDefault).toHaveBeenCalled();
      // Must stop propagation so ChatGPT's own copy listeners can't re-write
      // the clipboard back to glyph soup on a real Ctrl+C.
      expect(stopImmediatePropagation).toHaveBeenCalled();
      const plain = setData.mock.calls.find((c) => c[0] === 'text/plain')?.[1];
      expect(plain).toBe('Euler’s identity is $e^{i\\pi}+1=0$.');
    });

    // 2026-08 regression: drag-selecting ChatGPT math copied the rendered
    // glyphs (`f′(x)`) because the extractor keyed off the now-absent MathML.
    it('rewrites a selection over ChatGPT’s current markup to $…$ / $$…$$', () => {
      service.initialize();
      const { event, setData, preventDefault, stopImmediatePropagation } = fakeCopyEvent(
        fragmentOf(`求 ${GPT_INLINE} 的 series${GPT_DISPLAY}`),
      );

      (service as unknown as { handleCopy: (e: ClipboardEvent) => void }).handleCopy(event);

      expect(preventDefault).toHaveBeenCalled();
      expect(stopImmediatePropagation).toHaveBeenCalled();
      const plain = setData.mock.calls.find((c) => c[0] === 'text/plain')?.[1];
      expect(plain).toContain("$f'(x)$");
      expect(plain).toContain('$$E = mc^2$$');
      // The wrapper must collapse entirely — no leftover rendered glyphs.
      expect(plain).not.toContain('f′(x)');
      expect(plain).not.toContain('E=mc2');
    });

    it('leaves a plain-text selection untouched (no preventDefault / no stop)', () => {
      service.initialize();
      const { event, setData, preventDefault, stopImmediatePropagation } = fakeCopyEvent(
        fragmentOf('just some prose with (a, b) and [1, 2]'),
      );

      const append = vi.spyOn(document.body, 'appendChild');
      (service as unknown as { handleCopy: (e: ClipboardEvent) => void }).handleCopy(event);

      expect(append).not.toHaveBeenCalled();
      append.mockRestore();
      expect(preventDefault).not.toHaveBeenCalled();
      expect(stopImmediatePropagation).not.toHaveBeenCalled();
      expect(setData).not.toHaveBeenCalled();
    });
  });
});
