import { isDisplayMath, MATH_NODE_SELECTOR, recoverRawMathSource } from '@/core/utils/latexFromDom';

const MATH = MATH_NODE_SELECTOR + ', [data-d-component="math"], ms-katex';
const BLOCK = 'p, div, section, article, h1, h2, h3, h4, h5, h6, li, blockquote, pre, tr, figure';
const BOLD = 'strong, b, [data-d-default-strong]';

type Payload = { text: string; html: string };

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** A renderer can nest several math wrappers. The whole stack is one atom. */
export function ankiMathRoot(node: Node): Element | null {
  let root: Element | null = null;
  let current = node instanceof Element ? node : node.parentElement;
  while (current) {
    if (current.matches(MATH)) root = current;
    current = current.parentElement;
  }
  return root;
}

function unwrap(source: string): string {
  const body = source.trim();
  for (const [open, close] of [['\\(', '\\)'], ['\\[', '\\]'], ['$$', '$$'], ['$', '$']]) {
    if (body.length < open.length + close.length) continue;
    if (body.startsWith(open) && body.endsWith(close)) {
      // Strip only a pre-existing delimiter pair, never spaces in or around it.
      return source.replace(body, () => body.slice(open.length, -close.length));
    }
  }
  return source;
}

export function ankiFormula(
  root: Element,
  allInline: boolean,
): (Payload & { display: boolean }) | null {
  const source = recoverRawMathSource(root);
  if (!source) return null;
  const display =
    isDisplayMath(root) ||
    root.matches('[data-d-component="math"][data-d-block]') ||
    (root.matches('ms-katex') && ['block', 'flex'].includes(getComputedStyle(root).display));
  const body = unwrap(source);
  const text = display && !allInline ? '\\[' + body + '\\]' : '\\(' + body + '\\)';
  return { text, html: escapeText(text), display };
}

/** intersectsNode alone also includes an edge at offset zero inside the next
 * formula. Ignore that empty slice, even if a hidden annotation precedes it. */
function touchesMath(range: Range, root: Element): boolean {
  if (!root.contains(range.startContainer) && !root.contains(range.endContainer)) return true;
  const glyphs = root.querySelector('.katex-html');
  let content = root;
  if (glyphs && (glyphs.contains(range.startContainer) || glyphs.contains(range.endContainer))) {
    content = glyphs;
  }
  const slice = range.cloneRange();
  if (!content.contains(range.startContainer)) slice.setStart(content, 0);
  if (!content.contains(range.endContainer)) slice.setEnd(content, content.childNodes.length);
  // KaTeX puts a zero-width strut after the last visible glyph of a fraction.
  // Only test visibility here; the original source itself is never filtered.
  return /[^\u200b\ufeff]/.test(slice.toString());
}

/**
 * Read the live range: cloneContents() can cut off both the annotation and
 * its wrapper when the mouse lands inside a glyph. Never attach copied DOM
 * to the page. Only text, emphasis, paragraphs and hard breaks are emitted.
 */
export function ankiSelection(selection: Selection, allInline: boolean): Payload | null {
  const paragraphs: Payload[] = [];
  let current: Payload = { text: '', html: '' };
  let foundMath = false;
  const flush = () => {
    if (current.html) paragraphs.push(current);
    current = { text: '', html: '' };
  };
  const append = (text: string, html: string, bold: boolean) => {
    if (!html) return;
    current.text += text;
    current.html += bold ? '<strong>' + html + '</strong>' : html;
  };

  function visit(node: Node, range: Range, bold: boolean): void {
    if (!range.intersectsNode(node)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : undefined;
      const text = (node.nodeValue ?? '').slice(start, end);
      append(text, escapeText(text).replace(/\r\n?|\n/g, '<br>'), bold);
      return;
    }
    if (!(node instanceof Element)) {
      for (const child of node.childNodes) visit(child, range, bold);
      return;
    }
    if (node.matches('script, style, template, noscript, [hidden]')) return;
    bold ||=
      node.matches(BOLD) ||
      (node instanceof HTMLElement && /^(bold|bolder|[6-9]00)$/.test(node.style.fontWeight));

    if (node.matches(MATH)) {
      if (!touchesMath(range, node)) return;
      const formula = ankiFormula(node, allInline);
      if (formula) {
        foundMath = true;
        // Inline-only changes delimiters, not the original paragraph boundary.
        if (formula.display) flush();
        append(formula.text, formula.html, bold);
        if (formula.display) flush();
        return;
      }
      // An unrecognised renderer in a mixed selection: keep its visible text
      // once, never concatenate the hidden MathML with rendered glyphs.
      const glyphs = node.querySelector('.katex-html');
      if (glyphs) {
        const text = glyphs.textContent ?? '';
        append(text, escapeText(text), bold);
        return;
      }
    }
    if (node.matches('br')) {
      append('\n', '<br>', false);
      return;
    }
    const block = node.matches(BLOCK);
    if (block) flush();
    const loneBreak = node.childNodes.length === 1 && node.firstElementChild?.matches('br');
    if (block && (!node.firstChild || loneBreak)) {
      if (!node.firstChild || range.intersectsNode(node.firstChild)) {
        paragraphs.push({ text: '', html: '<br>' });
      }
    } else {
      for (const child of node.childNodes) visit(child, range, bold);
    }
    if (block) flush();
  }

  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    if (range.collapsed) continue;
    const root = ankiMathRoot(range.commonAncestorContainer) ?? range.commonAncestorContainer;
    visit(root, range, !!root.parentElement?.closest(BOLD));
  }
  flush();
  if (!foundMath) return null;
  return {
    text: paragraphs.map((p) => p.text).join('\n'),
    html:
      paragraphs.length === 1
        ? paragraphs[0].html
        : paragraphs.map((p) => '<p>' + p.html + '</p>').join(''),
  };
}
