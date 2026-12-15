import { getTranslationSync } from '@/utils/i18n';
/**
 * Formula Copy Service
 * Handles copying LaTeX/MathJax formulas from chat conversations
 * Uses enterprise patterns: Singleton, Service Layer, Event Delegation
 */
import temml from 'temml';

import { logger } from '@/core';
import type { FormulaCopyFormat, ILogger } from '@/core/types/common';
import { containsMath, recoverMathSource, replaceMathWithLatex } from '@/core/utils/latexFromDom';

import { ankiFormula, ankiMathRoot, ankiSelection } from './anki';
import { toDesmosLatex } from './desmosLatex';
import { watchFormulaCopySettings } from './settings';

export type { FormulaCopyFormat } from '@/core/types/common';

/**
 * Configuration for the formula copy service
 */
export interface FormulaCopyConfig {
  toastDuration?: number;
  toastOffsetY?: number;
  maxTraversalDepth?: number;
  format?: FormulaCopyFormat;
}

/**
 * Service class for handling formula copy functionality
 * Implements Singleton pattern for single instance management
 */
export class FormulaCopyService {
  private static instance: FormulaCopyService | null = null;
  private static readonly MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
  private readonly logger: ILogger;
  private readonly config: Required<Omit<FormulaCopyConfig, 'format'>>;
  private readonly defaultFormat: FormulaCopyFormat;
  private currentFormat: FormulaCopyFormat;
  private ankiInline = false;
  private stopWatching?: () => void;
  private pendingAnkiCopy: { text: string; html: string } | null = null;

  private isInitialized = false;
  private copyToast: HTMLDivElement | null = null;

  private constructor(config: FormulaCopyConfig = {}) {
    this.logger = logger.createChild('FormulaCopy');
    this.config = {
      toastDuration: config.toastDuration ?? 2000,
      toastOffsetY: config.toastOffsetY ?? 40,
      maxTraversalDepth: config.maxTraversalDepth ?? 10,
    };
    this.defaultFormat = config.format ?? 'latex';
    this.currentFormat = this.defaultFormat;
  }

  /**
   * Get singleton instance
   */
  public static getInstance(config?: FormulaCopyConfig): FormulaCopyService {
    if (!FormulaCopyService.instance) {
      FormulaCopyService.instance = new FormulaCopyService(config);
    }
    return FormulaCopyService.instance;
  }

  /**
   * Initialize the formula copy feature
   */
  public initialize(): void {
    if (this.isInitialized) {
      this.logger.warn('Service already initialized');
      return;
    }

    this.currentFormat = this.defaultFormat;
    this.ankiInline = false;
    this.stopWatching = watchFormulaCopySettings(
      (format) => {
        this.currentFormat = format;
      },
      (inline) => {
        this.ankiInline = inline;
      },
      this.defaultFormat,
    );

    document.addEventListener('click', this.handleClick, true);
    // Take Anki selections before any document-level page copy handlers.
    // The other formats keep their existing document listener and priority.
    window.addEventListener('copy', this.handleAnkiCopy, true);
    // Selection-copy fix: a plain Ctrl+C / right-click-Copy over rendered math
    // serialises to mangled glyphs because the browser walks the KaTeX DOM
    // instead of the source annotation. We rewrite the clipboard with clean
    // `$…$` LaTeX whenever the selection contains a formula.
    document.addEventListener('copy', this.handleCopy, true);
    this.isInitialized = true;
    this.logger.info('Formula copy service initialized');
  }

  /**
   * Clean up the service (for extension unloading)
   */
  public destroy(): void {
    try {
      this.stopWatching?.();
    } catch (error) {
      this.logger.warn('Failed to remove storage change listener', { error });
    }
    this.stopWatching = undefined;

    if (!this.isInitialized) {
      this.logger.warn('Service not initialized, cannot destroy');
      return;
    }

    document.removeEventListener('click', this.handleClick, true);
    window.removeEventListener('copy', this.handleAnkiCopy, true);
    document.removeEventListener('copy', this.handleCopy, true);
    this.removeCopyToast();
    this.isInitialized = false;
    this.logger.info('Formula copy service destroyed');
  }

  /**
   * Handle click events using event delegation
   */
  private handleClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    if (this.currentFormat === 'anki') {
      const root = ankiMathRoot(target);
      if (!root) return;
      const formula = ankiFormula(root, this.ankiInline);
      if (!formula) return;
      void this.copyFormula(formula.text, formula.html, event.clientX, event.clientY);
      event.stopPropagation();
      return;
    }
    const mathElement = this.findMathElement(target);

    if (!mathElement) {
      return;
    }

    // Try to extract LaTeX: first from data-math, then from annotation markup.
    const latexSource = this.extractLatexSource(mathElement);
    if (!latexSource) {
      this.logger.warn('Math element found but no LaTeX source available');
      return;
    }

    // Wrap formula with delimiters based on display type
    const isDisplayMode = this.isDisplayMode(mathElement);
    const { text, html } = this.wrapFormula(latexSource, isDisplayMode);

    this.copyFormula(text, html, event.clientX, event.clientY);
    event.stopPropagation();
  };

  private handleAnkiCopy = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return;
    let payload = this.pendingAnkiCopy;
    if (!payload) {
      if (this.currentFormat !== 'anki') return;
      if (event.target instanceof Element && event.target.closest('textarea, input')) return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return;
      payload = ankiSelection(selection, this.ankiInline);
    }
    if (!payload) return;

    event.clipboardData.setData('text/plain', payload.text);
    event.clipboardData.setData('text/html', payload.html);
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  /**
   * Rewrite a selection copy so rendered math comes out as clean LaTeX.
   *
   * Fires for Ctrl+C, ⌘C and the right-click "Copy" menu (all dispatch a
   * `copy` event). We only intervene when the selection actually contains a
   * formula — otherwise we leave the event untouched so ordinary text copies
   * exactly as before. (ChatGPT's own message-copy button bypasses the `copy`
   * event entirely; that path is handled separately in the page world.)
   */
  private handleCopy = (event: ClipboardEvent): void => {
    if (this.currentFormat === 'anki' || !event.clipboardData) return;

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const ranges = Array.from({ length: selection.rangeCount }, (_, index) => {
      const fragment = selection.getRangeAt(index).cloneContents();
      return { fragment, hasMath: containsMath(fragment) };
    });
    if (!ranges.some(range => range.hasMath)) return;

    let plain = '';
    let html = '';
    for (const { fragment, hasMath } of ranges) {
      if (hasMath) {
        replaceMathWithLatex(fragment, (latex, display) => this.wrapForSelection(latex, display));
      }
      const rendered = this.renderFragment(fragment);
      plain += rendered.text;
      html += rendered.html;
    }

    event.preventDefault();
    // ChatGPT registers its own `copy` listeners and re-writes clipboardData
    // after us — on a *real* Ctrl+C (not a synthetic dispatch) it would
    // clobber our clean `$…$` text back to rendered-glyph soup. Stop the event
    // here so ours is the final word. Scoped to math selections only (we
    // already returned above when the selection has no formula), so ordinary
    // text copies still flow through ChatGPT's handlers untouched.
    event.stopImmediatePropagation();
    event.clipboardData.setData('text/plain', plain);
    event.clipboardData.setData('text/html', html);
  };

  /**
   * Delimiter style for math embedded in a larger text selection. Word-only
   * MathML (`unicodemath`) makes no sense inline, so it degrades to LaTeX;
   * the other formats map straight through.
   */
  private wrapForSelection(latex: string, isDisplayMode: boolean): string {
    if (this.currentFormat === 'desmos') return toDesmosLatex(latex);
    if (this.currentFormat === 'no-dollar') return latex;
    if (this.currentFormat === 'notion') return `$$${latex}$$`;
    return isDisplayMode ? `$$${latex}$$` : `$${latex}$`;
  }

  /**
   * Serialise a (math-substituted) fragment to plain text + html. innerText
   * needs layout, so we briefly attach an off-screen host; textContent is the
   * fallback for non-rendering environments (tests).
   */
  private renderFragment(fragment: DocumentFragment): { text: string; html: string } {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none;';
    host.appendChild(fragment);
    const html = host.innerHTML;
    let text: string;
    if (document.body) {
      document.body.appendChild(host);
      text = host.innerText || host.textContent || '';
      host.remove();
    } else {
      text = host.textContent || '';
    }
    return { text, html };
  }

  /**
   * Extract LaTeX source from a math element.
   *
   * Shares the recovery ladder with the selection-copy path (`recoverMathSource`):
   * known source attributes (`data-math-source` for ChatGPT's current layout,
   * `data-math` for the legacy containers) on the node, its wrapper or its
   * subtree, then KaTeX x-tex annotations, then a shape-based heuristic for
   * markup we have not seen yet. One ladder means a future ChatGPT change can
   * only ever break click-copy and drag-copy together — never one silently.
   */
  private extractLatexSource(element: HTMLElement): string | null {
    return recoverMathSource(element);
  }

  /**
   * Copy formula to clipboard and show notification
   */
  private async copyFormula(
    text: string,
    html: string | undefined,
    x: number,
    y: number,
  ): Promise<void> {
    try {
      const success = await this.copyToClipboard(text, html);

      if (success) {
        this.showToast(getTranslationSync('formula_copied'), x, y, true);
        this.logger.debug('Formula copied successfully', { length: text.length, hasHtml: !!html });
      } else {
        this.showToast(getTranslationSync('formula_copy_failed'), x, y, false);
        this.logger.error('Failed to copy formula');
      }
    } catch (error) {
      this.showToast(getTranslationSync('formula_copy_failed'), x, y, false);
      this.logger.error('Error copying formula', { error });
    }
  }

  /**
   * Copy text to clipboard using modern API with fallback
   */
  private async copyToClipboard(text: string, html?: string): Promise<boolean> {
    const ankiHtml = this.currentFormat === 'anki' ? html : undefined;
    // Try modern Clipboard API first (supports MIME types)
    if (navigator.clipboard?.write) {
      const items: Record<string, Blob> = {
        'text/plain': new Blob([text], { type: 'text/plain' }),
      };

      if (html) {
        items['text/html'] = new Blob([html], { type: 'text/html' });
        if (this.currentFormat === 'unicodemath') {
          items['application/mathml+xml'] = new Blob([text], { type: 'application/mathml+xml' });
        }
      }

      try {
        await navigator.clipboard.write([new ClipboardItem(items)]);
        return true;
      } catch (error) {
        if (ankiHtml) return this.copyAnkiFallback(text, ankiHtml);
        if (this.isMathMLClipboardUnsupported(error)) {
          return this.copyToClipboardLegacy(text);
        }

        this.logger.error('Clipboard API failed, trying fallback', { error });
        return this.copyToClipboardLegacy(text);
      }
    }

    if (ankiHtml) return this.copyAnkiFallback(text, ankiHtml);

    // Fallback: If only writeText is available (no MIME support)
    if (navigator.clipboard?.writeText && !html) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (error) {
        this.logger.error('Clipboard API failed, trying fallback', { error });
        return this.copyToClipboardLegacy(text);
      }
    }

    // Fallback to execCommand for older browsers (text only)
    return this.copyToClipboardLegacy(text);
  }

  private async copyAnkiFallback(text: string, html: string): Promise<boolean> {
    // execCommand dispatches a synchronous copy event. Supply both MIME
    // types there, rather than re-reading the textarea as a page selection.
    if (typeof document.execCommand === 'function') {
      this.pendingAnkiCopy = { text, html };
      try {
        if (this.copyToClipboardLegacy(text)) return true;
      } finally {
        this.pendingAnkiCopy = null;
      }
    }
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  }

  /**
   * Legacy clipboard copy method using execCommand
   */
  private copyToClipboardLegacy(text: string): boolean {
    const textarea = document.createElement('textarea');
    try {
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';

      document.body.appendChild(textarea);
      textarea.select();

      return document.execCommand('copy');
    } catch (error) {
      this.logger.error('Legacy clipboard copy failed', { error });
      return false;
    } finally {
      textarea.remove();
    }
  }

  private isMathMLClipboardUnsupported(error: unknown): boolean {
    const name = this.getErrorName(error);
    const nameMatches = name === 'notallowederror' || name === 'notsupportederror';
    if (!nameMatches) {
      return false;
    }

    const message = this.getErrorMessage(error);
    if (!message) {
      return true;
    }

    const lowerMessage = message.toLowerCase();
    return lowerMessage.includes('mathml') || lowerMessage.includes('application/mathml+xml');
  }

  private getErrorMessage(error: unknown): string | null {
    if (error instanceof Error) {
      return error.message;
    }

    return typeof error === 'string' ? error : null;
  }

  private getErrorName(error: unknown): string | null {
    if (error instanceof DOMException) {
      return error.name.toLowerCase();
    }

    if (error instanceof Error) {
      return error.name.toLowerCase();
    }

    return null;
  }

  /**
   * Find the nearest math element in the DOM tree
   * Supports data-math containers and rendered KaTeX markup.
   */
  private findMathElement(target: HTMLElement): HTMLElement | null {
    // 1. Try data-math attribute (direct)
    const direct = target.closest('[data-math]');
    if (direct instanceof HTMLElement) {
      return direct;
    }

    // 2. Try legacy .math-inline, .math-block containers
    const dataMathContainer = target.closest('.math-inline, .math-block');
    if (dataMathContainer instanceof HTMLElement) {
      return this.findDataMathInSubtree(dataMathContainer);
    }

    // 3. Try custom ms-katex container
    const customKatexContainer = target.closest('ms-katex');
    if (customKatexContainer instanceof HTMLElement) {
      return customKatexContainer;
    }

    // 4. Try ChatGPT/KaTeX: clicked inside rendered KaTeX markup
    const chatGptKatexDisplay = target.closest('.katex-display');
    if (chatGptKatexDisplay instanceof HTMLElement) {
      return chatGptKatexDisplay;
    }

    const chatGptKatexElement = target.closest('.katex');
    if (chatGptKatexElement instanceof HTMLElement) {
      return chatGptKatexElement;
    }

    // 5. Try custom-element fallback: clicked inside .katex element
    const katexElement = target.closest('.katex');
    if (katexElement instanceof HTMLElement) {
      // Find the parent ms-katex container
      const parentMsKatex = katexElement.closest('ms-katex');
      if (parentMsKatex instanceof HTMLElement) {
        return parentMsKatex;
      }
    }

    // 6. Renderer-agnostic last resort: the ARIA math role. Every KaTeX-class
    // name above is ChatGPT's private markup and has already changed once;
    // `role="math"` is the standard container and survives a re-skin.
    const semanticMath = target.closest('[role="math"]');
    if (semanticMath instanceof HTMLElement) {
      return semanticMath;
    }

    return null;
  }

  /**
   * Check if element is a math container
   */
  private isMathContainer(element: HTMLElement): boolean {
    return element.classList.contains('math-inline') || element.classList.contains('math-block');
  }

  /**
   * Check if formula is in display mode (block formula)
   * Supports .math-block class and math display="block" attributes.
   */
  private isDisplayMode(element: HTMLElement): boolean {
    // 1. Check for .math-block container
    if (element.closest('.math-block') !== null) {
      return true;
    }

    // ChatGPT/KaTeX display formulas are wrapped in .katex-display. Checked in
    // both directions: the clicked node is normally inside the wrapper, but
    // ChatGPT's `[data-math-source]` element sits *above* it.
    if (element.closest('.katex-display') !== null) {
      return true;
    }
    if (element.querySelector('.katex-display') !== null) {
      return true;
    }

    // 2. Check for math element with display="block" attribute
    const mathElement = element.querySelector('math[display="block"]');
    if (mathElement) {
      return true;
    }

    // 3. Check if ms-katex container has block-like styling
    if (element.tagName.toLowerCase() === 'ms-katex') {
      const style = window.getComputedStyle(element);
      if (style.display === 'block' || style.display === 'flex') {
        return true;
      }
    }

    return false;
  }

  /**
   * Wrap formula with appropriate delimiters based on format
   * @param formula - Raw LaTeX formula
   * @param isDisplayMode - Whether formula is in display mode
   * @returns Object containing text and optional html
   */
  private wrapFormula(formula: string, isDisplayMode: boolean): { text: string; html?: string } {
    if (this.currentFormat === 'unicodemath') {
      // Convert to Word-friendly MathML (replaces previous UnicodeMath)
      try {
        const strippedFormula = this.stripMathDelimiters(formula);
        const rawMathML = temml.renderToString(strippedFormula, {
          displayMode: isDisplayMode,
          xml: true,
          annotate: false,
          throwOnError: true,
          colorIsTextColor: true,
          trust: false,
        });
        const sanitizedMathML = this.stripMathMLAnnotations(rawMathML);
        const namespacedMathML = this.ensureMathMLNamespace(sanitizedMathML);
        const wordMathML = this.toWordMathML(namespacedMathML);
        const htmlWrapped = this.wrapMathMLForWordHtml(wordMathML);

        return { text: wordMathML, html: htmlWrapped };
      } catch (error) {
        this.logger.error('MathML conversion failed', { error });
        return { text: formula };
      }
    }

    if (this.currentFormat === 'desmos') {
      // Bare LaTeX with the typesetting-only commands removed — a calculator
      // input drops the whole paste when it meets one it doesn't know.
      return { text: toDesmosLatex(formula) };
    }

    if (this.currentFormat === 'no-dollar') {
      return { text: formula };
    }

    if (this.currentFormat === 'notion') {
      // Notion format: always use $$ for both inline and display formulas
      const wrapped = `$$${formula}$$`;
      return { text: wrapped };
    }

    // Default: LaTeX format with delimiters
    const wrapped = isDisplayMode ? `$$${formula}$$` : `$${formula}$`;
    return { text: wrapped };
  }

  private ensureMathMLNamespace(mathML: string): string {
    if (mathML.includes('xmlns=')) {
      return mathML;
    }

    return mathML.replace('<math', `<math xmlns="${FormulaCopyService.MATHML_NS}"`);
  }

  private toWordMathML(mathML: string): string {
    const parsed = new DOMParser().parseFromString(mathML, 'application/xml');
    if (parsed.getElementsByTagName('parsererror').length > 0) {
      return this.stripMathMLAnnotations(mathML);
    }

    const root = parsed.documentElement;
    if (root.localName !== 'math') {
      return this.stripMathMLAnnotations(mathML);
    }

    // Remove annotations (<annotation> and <annotation-xml>)
    for (const annotation of Array.from(root.getElementsByTagName('annotation'))) {
      annotation.parentNode?.removeChild(annotation);
    }
    for (const annotationXml of Array.from(root.getElementsByTagName('annotation-xml'))) {
      annotationXml.parentNode?.removeChild(annotationXml);
    }

    // Unwrap <semantics> if present at root
    const semantics = Array.from(root.getElementsByTagName('semantics')).find(
      (node) => node.parentElement === root,
    );
    if (semantics) {
      const presentation = semantics.firstElementChild;
      if (presentation) {
        while (root.firstChild) {
          root.removeChild(root.firstChild);
        }
        root.appendChild(presentation);
      }
    }

    this.stripPresentationAttributes(root);

    const output = document.implementation.createDocument(
      FormulaCopyService.MATHML_NS,
      'mml:math',
      null,
    );
    const outputRoot = output.documentElement;

    // Copy root attributes (display, etc.), excluding namespace declarations
    for (const attr of Array.from(root.attributes)) {
      if (attr.name.startsWith('xmlns')) {
        continue;
      }
      outputRoot.setAttribute(attr.name, attr.value);
    }

    for (const child of Array.from(root.childNodes)) {
      outputRoot.appendChild(this.cloneNodeWithMathMLPrefix(output, child));
    }

    return new XMLSerializer().serializeToString(outputRoot);
  }

  private cloneNodeWithMathMLPrefix(targetDocument: Document, sourceNode: Node): Node {
    if (sourceNode.nodeType === Node.TEXT_NODE) {
      return targetDocument.createTextNode(sourceNode.nodeValue ?? '');
    }

    if (sourceNode.nodeType !== Node.ELEMENT_NODE) {
      return targetDocument.importNode(sourceNode, true);
    }

    const sourceElement = sourceNode as Element;
    const namespaceUri = sourceElement.namespaceURI;
    const localName = sourceElement.localName;

    const isMathMl = namespaceUri === FormulaCopyService.MATHML_NS || namespaceUri === null;
    const qualifiedName = isMathMl ? `mml:${localName}` : sourceElement.tagName;
    const element = isMathMl
      ? targetDocument.createElementNS(FormulaCopyService.MATHML_NS, qualifiedName)
      : targetDocument.createElement(qualifiedName);

    for (const attr of Array.from(sourceElement.attributes)) {
      if (attr.name.startsWith('xmlns')) {
        continue;
      }
      element.setAttribute(attr.name, attr.value);
    }

    for (const child of Array.from(sourceElement.childNodes)) {
      element.appendChild(this.cloneNodeWithMathMLPrefix(targetDocument, child));
    }

    return element;
  }

  private wrapMathMLForWordHtml(mathML: string): string {
    // Word's HTML importer is sensitive to fragments; include Start/End markers.
    return [
      `<html xmlns:mml="${FormulaCopyService.MATHML_NS}">`,
      '<head><meta charset="utf-8"></head>',
      '<body><!--StartFragment-->',
      mathML,
      '<!--EndFragment--></body></html>',
    ].join('');
  }

  private stripMathMLAnnotations(mathML: string): string {
    return mathML
      .replace(/<annotation(?:-xml)?[\s\S]*?<\/annotation(?:-xml)?>/g, '')
      .replace(/<semantics>\s*([\s\S]*?)\s*<\/semantics>/g, '$1');
  }

  private stripPresentationAttributes(root: Element): void {
    if (root.hasAttribute('class')) {
      root.removeAttribute('class');
    }
    if (root.hasAttribute('style')) {
      root.removeAttribute('style');
    }

    for (const element of Array.from(root.getElementsByTagName('*'))) {
      if (element.hasAttribute('class')) {
        element.removeAttribute('class');
      }
      if (element.hasAttribute('style')) {
        element.removeAttribute('style');
      }
    }
  }

  private stripMathDelimiters(formula: string): string {
    const trimmed = formula.trim();

    if (trimmed.startsWith('$$') && trimmed.endsWith('$$')) {
      return trimmed.slice(2, -2);
    }

    if (trimmed.startsWith('\\[') && trimmed.endsWith('\\]')) {
      return trimmed.slice(2, -2);
    }

    if (trimmed.startsWith('\\(') && trimmed.endsWith('\\)')) {
      return trimmed.slice(2, -2);
    }

    if (trimmed.startsWith('$') && trimmed.endsWith('$')) {
      return trimmed.slice(1, -1);
    }

    return formula;
  }

  /**
   * Search for data-math attribute in element subtree
   */
  private findDataMathInSubtree(root: HTMLElement): HTMLElement | null {
    const direct = root.querySelector('[data-math]');
    return direct instanceof HTMLElement ? direct : null;
  }

  /**
   * Show toast notification
   */
  private showToast(message: string, x: number, y: number, isSuccess: boolean): void {
    if (!this.copyToast) {
      this.copyToast = this.createCopyToast();
    }

    this.copyToast.textContent = message;
    this.copyToast.style.left = `${x}px`;
    this.copyToast.style.top = `${y - this.config.toastOffsetY}px`;

    // Update toast style based on success/failure
    if (isSuccess) {
      this.copyToast.classList.remove('gv-copy-toast-error');
      this.copyToast.classList.add('gv-copy-toast-success');
    } else {
      this.copyToast.classList.remove('gv-copy-toast-success');
      this.copyToast.classList.add('gv-copy-toast-error');
    }

    this.copyToast.classList.add('gv-copy-toast-show');

    setTimeout(() => {
      this.copyToast?.classList.remove('gv-copy-toast-show');
    }, this.config.toastDuration);
  }

  /**
   * Create toast element
   */
  private createCopyToast(): HTMLDivElement {
    const toast = document.createElement('div');
    toast.className = 'gv-copy-toast';
    document.body.appendChild(toast);
    return toast;
  }

  /**
   * Remove toast element from DOM
   */
  private removeCopyToast(): void {
    if (this.copyToast?.parentElement) {
      this.copyToast.parentElement.removeChild(this.copyToast);
      this.copyToast = null;
    }
  }

  /**
   * Check if service is initialized
   */
  public isServiceInitialized(): boolean {
    return this.isInitialized;
  }
}

// Export singleton instance getter
export const getFormulaCopyService = (config?: FormulaCopyConfig) =>
  FormulaCopyService.getInstance(config);
