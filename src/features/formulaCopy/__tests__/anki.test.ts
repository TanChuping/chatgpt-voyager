import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StorageKeys } from '@/core/types/common';
import { installClipboardLatexFix } from '@/pages/pageWorld/clipboardLatexFix';

import { startFormulaCopy, stopFormulaCopy } from '../index';
import sample from './fixtures/anki-sample.html?raw';

const storage = vi.hoisted(() => ({
  get: vi.fn(),
  addListener: vi.fn(),
  removeListener: vi.fn(),
}));
vi.mock('webextension-polyfill', () => ({
  default: { storage: { sync: { get: storage.get }, onChanged: storage } },
}));
vi.mock('@/utils/i18n', () => ({ getTranslationSync: (key: string) => key }));
vi.mock('@/core', () => ({
  logger: { createChild: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
}));

const FORMAT = StorageKeys.FORMULA_COPY_FORMAT;
const INLINE = StorageKeys.FORMULA_COPY_ANKI_INLINE;
const first = '光栅公式：分辨本领 \\(R=kN\\)，其中 \\(k\\) 为级次。';
const fraction = 'R=\\frac{\\lambda}{\\Delta\\lambda}';
const last = '例子：\\(x^2+y^2=z^2\\)。';

class Item {
  readonly types: string[];
  constructor(readonly data: Record<string, Blob | Promise<Blob>>) {
    this.types = Object.keys(data);
  }
  async getType(type: string) {
    return this.data[type];
  }
}

const write = vi.fn(async (_items: Item[]) => {});
const writeText = vi.fn(async (_text: string) => {});
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
let release: (() => void) | undefined;

function select(node: Node = document.body) {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range;
}

function copy(range: Range, target: EventTarget = document.body) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const data: Record<string, string> = {};
  const event = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { setData: (type: string, value: string) => { data[type] = value; } },
  });
  target.dispatchEvent(event);
  return { data, cancelled: event.defaultPrevented };
}

async function boot(values: Record<string, unknown> = { [FORMAT]: 'anki' }) {
  storage.get.mockResolvedValueOnce(values);
  startFormulaCopy();
  await Promise.resolve();
}

function change(key: string, value?: unknown, area = 'sync') {
  storage.addListener.mock.calls.at(-1)![0]({ [key]: { newValue: value } }, area);
}

async function click(selector: string) {
  document.querySelector<HTMLElement>(selector)!.click();
  const [item] = write.mock.calls.at(-1)![0];
  return Object.fromEntries(await Promise.all(item.types.map(async (type) => [
    type, await (await item.getType(type)).text(),
  ])));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('ClipboardItem', Item);
  Object.defineProperty(navigator, 'clipboard', {
    value: { write, writeText }, configurable: true,
  });
  document.body.innerHTML = sample;
});

afterEach(() => {
  release?.();
  release = undefined;
  stopFormulaCopy();
  window.getSelection()!.removeAllRanges();
  document.body.innerHTML = '';
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
  else Reflect.deleteProperty(document, 'execCommand');
  vi.unstubAllGlobals();
});

describe('Anki MathJax through the extension copy entry points', () => {
  it('copies the real three-paragraph answer once, ahead of page copy handlers', async () => {
    const pageCopy = vi.fn();
    document.addEventListener('copy', pageCopy, true);
    try {
      await boot();
      const before = document.body.innerHTML;
      const result = copy(select());
      expect(result.cancelled).toBe(true);
      expect(pageCopy).not.toHaveBeenCalled();
      expect(result.data).toEqual({
        'text/plain': [first, '\\[' + fraction + '\\]', last].join('\n'),
        'text/html': '<p>' + first.replace('光栅公式', '<strong>光栅公式</strong>') +
          '</p><p>\\[' + fraction + '\\]</p><p>' + last + '</p>',
      });
      expect(document.body.innerHTML).toBe(before);
    } finally {
      document.removeEventListener('copy', pageCopy, true);
    }
  });

  it('changes only the delimiters on startup and during sync updates', async () => {
    await boot({ [FORMAT]: 'anki', [INLINE]: true });
    const expected = [first, '\\(' + fraction + '\\)', last].join('\n');
    expect(copy(select()).data['text/plain']).toBe(expected);
    expect(copy(select()).data['text/html']).toContain('</p><p>\\(' + fraction + '\\)</p><p>');
    change(INLINE, false, 'local');
    expect(copy(select()).data['text/plain']).toBe(expected);
    change(INLINE);
    expect(copy(select()).data['text/plain']).toBe([first, '\\[' + fraction + '\\]', last].join('\n'));
  });

  it('clicks nested glyphs, with the native whole-message repair installed', async () => {
    release = installClipboardLatexFix();
    await boot();
    expect(await click('.katex-html .mord')).toEqual({
      'text/plain': '\\(R=kN\\)', 'text/html': '\\(R=kN\\)',
    });
    const display = '\\[' + fraction + '\\]';
    expect(await click('.mfrac')).toEqual({ 'text/plain': display, 'text/html': display });
    change(INLINE, true);
    const inline = '\\(' + fraction + '\\)';
    expect(await click('.mfrac')).toEqual({ 'text/plain': inline, 'text/html': inline });
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('does not take ownership of ChatGPT’s separate whole-message button', async () => {
    document.body.innerHTML = '<div data-message-author-role="assistant">' + sample +
      '<button data-testid="copy-turn-action-button">Copy</button></div>';
    release = installClipboardLatexFix();
    await boot();
    document.querySelector('button')!.click();
    await navigator.clipboard.writeText('(R=kN)');
    expect(writeText).toHaveBeenCalledWith('$R=kN$');
    expect(await click('.katex-html')).toEqual({
      'text/plain': '\\(R=kN\\)', 'text/html': '\\(R=kN\\)',
    });
  });

  it.each([true, false])(
    'expires an unused message-copy intent before a formula click (service first: %s)',
    async (serviceFirst) => {
      document.body.innerHTML = '<div data-message-author-role="assistant">' + sample +
        '<button data-testid="copy-turn-action-button">Copy</button></div>';
      if (!serviceFirst) release = installClipboardLatexFix();
      await boot();
      if (serviceFirst) release = installClipboardLatexFix();
      document.querySelector('button')!.click(); // No native clipboard write follows.
      expect(await click('.katex-html')).toEqual({
        'text/plain': '\\(R=kN\\)', 'text/html': '\\(R=kN\\)',
      });
    },
  );

  it('preserves exact source and spaces, escapes text once, and emits no link or style', async () => {
    const tex = '  \\begin{aligned}\na  &< b \\\\ c &> \\text{a  b}\n\\end{aligned}  ';
    document.body.innerHTML = '<p><b class="word">A &amp; B</b>  <em>&lt;x&gt;</em><br>' +
      '<a href="#test"><span role="math"><span class="katex-html">glyph</span></span></a> !</p>';
    document.querySelector('[role="math"]')!.setAttribute('data-math-source', tex);
    await boot();
    const plain = '\\(' + tex + '\\)';
    const html = plain.replace('&<', '&amp;&lt;').replace('&>', '&amp;&gt;');
    expect(copy(select()).data).toEqual({
      'text/plain': 'A & B  <x>\n' + plain + ' !',
      'text/html': '<strong>A &amp; B</strong>  &lt;x&gt;<br>' + html + ' !',
    });
    expect(await click('.katex-html')).toEqual({ 'text/plain': plain, 'text/html': html });
  });

  it('clips surrounding text and expands a partial glyph selection to its live formula', async () => {
    await boot();
    const range = select();
    range.setStart(document.querySelector('strong')!.firstChild!, 2);
    range.setEnd(document.querySelector('.mfrac .mord .mord')!.firstChild!, 1);
    const data = copy(range).data;
    expect(data['text/plain']).toBe(first.slice(2) + '\n\\[' + fraction + '\\]');
    expect(data['text/html']).toContain('<strong>公式</strong>');
    const glyph = document.querySelector('.mfrac .mord .mord')!.firstChild!;
    expect(copy(select(glyph)).data['text/plain']).toBe('\\[' + fraction + '\\]');
    const tail = select();
    tail.setStart(document.querySelector('.katex-html .mord')!.firstChild!, 0);
    tail.setEnd(document.querySelector('p')!.lastChild!.firstChild!, 2);
    expect(copy(tail).data['text/plain']).toBe('\\(R=kN\\)，其中 \\(k\\) 为');
  });

  it('does not include a neighbour when the mouse stops at its first or last glyph edge', async () => {
    await boot();
    const glyphs = document.querySelectorAll('.katex-html');
    const start = glyphs[0].querySelectorAll('.mord')[2].firstChild!;
    const end = glyphs[1].querySelector('.mord')!.firstChild!;
    const range = select();
    range.setStart(start, 1);
    range.setEnd(end, 0);
    expect(copy(range)).toEqual({ data: {}, cancelled: false });
    range.setEnd(end, 1);
    expect(copy(range).data['text/plain']).toBe('，其中 \\(k\\)');
  });

  it('does not drag in the preceding fraction just for its zero-width KaTeX strut', async () => {
    await boot();
    const lastGlyph = document.querySelectorAll('.mfrac .mord .mord');
    const range = select();
    range.setStart(lastGlyph[lastGlyph.length - 1].firstChild!, 1);
    range.setEnd(document.querySelectorAll('p')[1], 3);
    expect(copy(range).data).toEqual({ 'text/plain': last, 'text/html': last });
  });

  it('retains annotated TeX whitespace while legacy formats keep normalising it', async () => {
    const source = '  x  +\n  \\text{a  b}  ';
    document.querySelector('annotation')!.textContent = source;
    await boot();
    const expected = '\\(' + source + '\\)';
    expect(await click('.katex-html')).toEqual({ 'text/plain': expected, 'text/html': expected });
    change(FORMAT, 'latex');
    expect(await click('.katex-html')).toEqual({ 'text/plain': '$x + \\text{a b}$' });
  });

  it('falls back to writeText when neither rich API is available', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: undefined });
    await boot();
    document.querySelector<HTMLElement>('.mfrac')!.click();
    expect(writeText).toHaveBeenCalledWith('\\[' + fraction + '\\]');
    await Promise.resolve();
    await Promise.resolve();
  });

  it('keeps hard breaks, adjacent display paragraphs and already-wrapped input', async () => {
    document.body.innerHTML = '<p>left<br><br>right</p><div data-d-component="math" data-d-block ' +
      'data-math-source="\\[a+b\\]"></div><span class="math-block" data-math="$$x$$">X</span>' +
      '<p><br></p><p>end</p>';
    await boot({ [FORMAT]: 'anki', [INLINE]: true });
    expect(copy(select()).data).toEqual({
      'text/plain': 'left\n\nright\n\\(a+b\\)\n\\(x\\)\n\nend',
      'text/html': '<p>left<br><br>right</p><p>\\(a+b\\)</p><p>\\(x\\)</p><p><br></p><p>end</p>',
    });
  });

  it('leaves plain text, empty selection, form controls and missing sources to the page', async () => {
    await boot();
    const plain = select(document.querySelector('strong')!);
    expect(copy(plain)).toEqual({ data: {}, cancelled: false });
    plain.collapse(true);
    expect(copy(plain)).toEqual({ data: {}, cancelled: false });
    const input = document.body.appendChild(document.createElement('textarea'));
    expect(copy(select(), input)).toEqual({ data: {}, cancelled: false });
    document.body.innerHTML = '<p>literal \\(x\\) and <span role="math">unknown</span></p>';
    expect(copy(select())).toEqual({ data: {}, cancelled: false });
  });

  it('supplies both types in a synchronous fallback copy without trapping later text', async () => {
    await boot();
    const native = vi.fn();
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => {
        native(copy(select(document.querySelector('strong')!), document.querySelector('textarea')!));
        return true;
      },
    });
    write.mockRejectedValueOnce(new Error('MIME write unavailable'));
    document.querySelector<HTMLElement>('.katex-html')!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(native).toHaveBeenCalledWith({
      data: { 'text/plain': '\\(R=kN\\)', 'text/html': '\\(R=kN\\)' }, cancelled: true,
    });
    expect(document.querySelector('textarea')).toBeNull();
    expect(copy(select(document.querySelector('strong')!)).cancelled).toBe(false);
  });

  it('ignores a stale startup read, resets deleted settings and detaches on stop', async () => {
    let resolve!: (values: Record<string, unknown>) => void;
    storage.get.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    startFormulaCopy();
    change(FORMAT, 'anki');
    resolve({ [FORMAT]: 'notion', [INLINE]: true });
    await Promise.resolve();
    expect((await click('.mfrac'))['text/plain']).toBe('\\(' + fraction + '\\)');
    change(FORMAT);
    expect((await click('.mfrac'))['text/plain']).toBe('$$' + fraction + '$$');
    stopFormulaCopy();
    expect(storage.removeListener).toHaveBeenCalledWith(storage.addListener.mock.calls.at(-1)![0]);
    expect(copy(select()).cancelled).toBe(false);
    await boot();
    expect((await click('.mfrac'))['text/plain']).toBe('\\[' + fraction + '\\]');
  });

  it.each([
    ['latex', '$x^2$', '$$x^2$$'],
    ['unicodemath', '$x^2$', '$$x^2$$'],
    ['no-dollar', 'x^2', 'x^2'],
    ['notion', '$$x^2$$', '$$x^2$$'],
    ['desmos', 'x^2', 'x^2'],
  ])('keeps %s selections unchanged even with the hidden toggle on', async (format, inline, block) => {
    await boot({ [FORMAT]: 'anki', [INLINE]: true });
    change(FORMAT, format);
    document.body.innerHTML = '<span data-math="x^2">glyph</span>';
    expect(copy(select()).data['text/plain']).toBe(inline);
    document.body.innerHTML = '<span class="math-block" data-math="x^2">glyph</span>';
    expect(copy(select()).data['text/plain']).toBe(block);
  });
});
