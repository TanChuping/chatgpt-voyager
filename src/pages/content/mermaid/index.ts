import { getTranslationSync, getTranslationSyncUnsafe } from '@/utils/i18n';
/**
 * Lazily loaded Mermaid instance.
 * Mermaid is dynamically imported to reduce initial content script bundle size.
 * The library (~1 MB) is only loaded when a Mermaid code block is actually detected.
 */
let mermaidInstance: Awaited<typeof import('mermaid')>['default'] | null = null;
let mermaidLoadFailed = false;
let mermaidConfigured = false;

/**
 * Reset internal loader state. Only for testing.
 * @internal
 */
export const _resetMermaidLoader = () => {
  mermaidInstance = null;
  mermaidLoadFailed = false;
  mermaidConfigured = false;
};

/**
 * Dynamically load the Mermaid library.
 * Returns the mermaid default export, or null if loading fails.
 * Once loaded (or failed), the result is cached.
 */
/**
 * @internal Exported for testing
 */
export const loadMermaid = async (): Promise<typeof mermaidInstance> => {
  if (mermaidInstance) return mermaidInstance;
  if (mermaidLoadFailed) return null;

  try {
    const mod = await import('mermaid');
    mermaidInstance = mod.default;
    return mermaidInstance;
  } catch (error) {
    mermaidLoadFailed = true;
    console.error('[GPT-Voyager] Failed to load Mermaid library:', error);
    return null;
  }
};

/**
 * Load Mermaid (if not already) and apply our configuration exactly once.
 *
 * This replaces the old eager init: the library is now pulled — and configured
 * — only when a real diagram is about to render, so pages with no mermaid code
 * never download or parse the ~426 kB bundle. Reading the theme here (at first
 * render) rather than at page-init is also strictly more accurate.
 *
 * Returns the configured instance, or null if the library failed to load.
 */
const ensureMermaidReady = async (): Promise<typeof mermaidInstance> => {
  const mermaid = await loadMermaid();
  if (!mermaid) return null;

  if (!mermaidConfigured) {
    const isDarkMode =
      document.body.classList.contains('dark-theme') ||
      document.body.getAttribute('data-theme') === 'dark' ||
      document.documentElement.classList.contains('dark') ||
      window.matchMedia('(prefers-color-scheme: dark)').matches;

    mermaid.initialize({
      startOnLoad: false,
      theme: isDarkMode ? 'dark' : 'default',
      securityLevel: 'loose',
      fontFamily: 'Google Sans, Roboto, sans-serif',
      logLevel: 5, // 5 = fatal, only log fatal errors (v9.x uses numbers)
    });
    mermaidConfigured = true;
  }

  return mermaid;
};

/**
 * Authoritatively validate that `code` is genuinely parseable Mermaid, using
 * mermaid's own grammar — WITHOUT rendering (parse() injects no DOM, unlike
 * render() which appends transient measuring nodes at the document root).
 *
 * This is the second gate after the cheap keyword pre-filter (`isMermaidCode`):
 * keyword matching alone is just a prefix heuristic and can't tell a real
 * diagram from prose that merely starts with "graph"/"architecture"/etc. Only
 * code that actually parses gets wrapped/rendered, so false positives never
 * produce a wrapper or a "Syntax error" box.
 *
 * Returns true on a clean parse, false otherwise. If parse() is unavailable
 * (e.g. the legacy v9 build), we assume valid and let render() be the judge.
 * @internal Exported for testing
 */
export const isParseableMermaid = async (code: string): Promise<boolean> => {
  const mermaid = await loadMermaid();
  const parse = (
    mermaid as { parse?: (t: string, o?: { suppressErrors?: boolean }) => unknown } | null
  )?.parse;
  if (typeof parse !== 'function') return true;
  try {
    const result = await parse(code, { suppressErrors: true });
    return result !== false && result != null;
  } catch {
    return false;
  }
};

/**
 * Check if a code block contains Mermaid syntax and appears complete enough to render
 * @internal Exported for testing
 */
export const isMermaidCode = (code: string): boolean => {
  const codeTrimmed = code.trim();

  // Avoid parsing tiny/incomplete snippets while still allowing small useful diagrams.
  if (codeTrimmed.length < 12) return false;

  // Keywords aligned with mermaid's own detector regexes.
  // Order matters: longer/more-specific prefixes should come before shorter ones
  // so that e.g. "flowchart-elk" isn't matched by "flowchart" and missed.
  const keywords = [
    // Core diagram types (v9+)
    'graph',
    'flowchart',
    'sequenceDiagram',
    'classDiagram',
    'stateDiagram',
    'erDiagram',
    'gantt',
    'pie',
    'gitGraph',
    'journey',
    'mindmap',
    'timeline',
    'zenuml',
    'quadrantChart',
    'requirementDiagram',
    'requirement', // v11: requirement(Diagram)? 鈥?shorter form
    'sankey-beta',
    'sankey', // v11: sankey(-beta)?
    // C4 diagrams (v9+, often overlooked)
    'C4Context',
    'C4Container',
    'C4Component',
    'C4Dynamic',
    'C4Deployment',
    // New diagram types (v10+/v11+, Chrome/Safari)
    'xychart-beta',
    'xychart', // v11: xychart(-beta)?
    'block-beta',
    'block', // v11: block(-beta)?
    'packet-beta',
    'packet', // v11: packet(-beta)?
    'architecture-beta',
    'architecture', // v11: architecture(-beta)?
    'kanban',
    'radar-beta', // v11
    'treemap', // v11
  ];

  // A keyword only counts when it sits at a word boundary. Without this, prose
  // like "graphql", "blockchain", "requirements:" gets mistaken for a diagram
  // purely because it shares a prefix. (Prose that genuinely reads
  // "<keyword> <more words>" — e.g. "graph theory is…" — still slips past this
  // cheap check, but is caught authoritatively by the mermaid.parse() gate in
  // renderMermaid before anything is rendered or wrapped.)
  const lower = codeTrimmed.toLowerCase();
  const startsWithKeyword =
    codeTrimmed.startsWith('%%') ||
    keywords.some((keyword) => {
      const kw = keyword.toLowerCase();
      if (!lower.startsWith(kw)) return false;
      const nextChar = lower.charAt(kw.length); // '' when keyword is the whole string
      return nextChar === '' || !/[a-z0-9]/.test(nextChar);
    });

  if (!startsWithKeyword) return false;

  // Check if code looks complete enough to render.
  const lines = codeTrimmed.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2 && !codeTrimmed.includes(';')) return false;

  // Check last line doesn't look incomplete (ending with operators or open brackets)
  const lastLine = lines[lines.length - 1].trim();
  const incompleteEndings = ['-->', '---', '-.', '==>', ':::', '[', '(', '{', '|', '&', ','];
  if (incompleteEndings.some((ending) => lastLine.endsWith(ending))) return false;

  return true;
};

/**
 * Create styles for mermaid components and fullscreen viewer
 */
const createStyles = () => {
  if (document.getElementById('gv-mermaid-styles')) return;

  const style = document.createElement('style');
  style.id = 'gv-mermaid-styles';
  style.textContent = `
    .gv-mermaid-wrapper {
      position: relative;
    }
    
    .gv-mermaid-toggle {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 10;
      display: flex;
      align-items: center; /* Center items vertically */
      gap: 4px;
      background: var(--gpt-surface-container, rgba(0,0,0,0.05));
      border-radius: 8px;
      padding: 2px;
      border: 1px solid var(--gpt-outline-variant, rgba(0,0,0,0.1));
    }
    
    .gv-mermaid-toggle button {
      padding: 4px 10px;
      border: none;
      border-radius: 6px;
      cursor: pointer;
      font-size: 12px;
      font-family: 'Google Sans', sans-serif;
      transition: all 0.2s ease;
      background: transparent;
      color: var(--gpt-on-surface-variant, #666);
    }
    
    .gv-mermaid-toggle button:hover {
      background: var(--gpt-surface-container-high, rgba(0,0,0,0.08));
    }
    
    .gv-mermaid-toggle button.active {
      background: var(--gpt-primary, #1a73e8);
      color: white;
    }
    
    .gv-mermaid-diagram {
      padding: 16px;
      text-align: center;
      overflow-x: auto;
      min-height: 100px;
      cursor: zoom-in;
    }
    
    .gv-mermaid-diagram svg {
      max-width: 100%;
      height: auto;
    }
    
    /* Fullscreen Modal */
    .gv-mermaid-modal {
      position: fixed;
      top: 0;
      left: 0;
      width: 100vw;
      height: 100vh;
      background: rgba(0, 0, 0, 0.9);
      z-index: 999999;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0;
      transition: opacity 0.3s ease;
    }
    
    .gv-mermaid-modal.visible {
      opacity: 1;
    }
    
    .gv-mermaid-modal-toolbar {
      position: fixed;
      top: 16px;
      right: 16px;
      display: flex;
      gap: 8px;
      z-index: 1000000;
    }
    
    .gv-mermaid-modal-toolbar button {
      width: 40px;
      height: 40px;
      border-radius: 50%;
      border: none;
      background: rgba(255, 255, 255, 0.2);
      color: white;
      font-size: 18px;
      cursor: pointer;
      transition: all 0.2s ease;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    
    .gv-mermaid-toggle > :is(.buttons, .copy-button) {
      position: static !important;
      margin-top: 0 !important;
    }

    .gv-mermaid-modal-toolbar button:hover {
      background: rgba(255, 255, 255, 0.3);
      transform: scale(1.1);
    }
    
    .gv-mermaid-modal-content {
      position: relative;
      cursor: grab;
      user-select: none;
    }
    
    .gv-mermaid-modal-content.dragging {
      cursor: grabbing;
    }
    
    .gv-mermaid-modal-content svg {
      max-width: none;
      max-height: none;
    }
    
    .gv-mermaid-modal-hint {
      position: fixed;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      color: rgba(255, 255, 255, 0.6);
      font-size: 14px;
      font-family: 'Google Sans', sans-serif;
      pointer-events: none;
    }
  `;
  document.head.appendChild(style);
};

/**
 * Fullscreen viewer state
 */
let currentModal: HTMLElement | null = null;
let disposeCurrentModal: (() => void) | null = null;
const nativeToolbarMarkers = new WeakMap<HTMLElement, { node: Element; marker: Comment }>();

/**
 * Open fullscreen viewer for SVG
 */
const openFullscreen = (svgHtml: string) => {
  if (currentModal) return;

  // Reset state
  let scale = 1;
  let translateX = 0;
  let translateY = 0;
  let isDragging = false;
  let startX = 0;
  let startY = 0;
  const controller = new AbortController();
  const { signal } = controller;

  // Create modal
  const modal = document.createElement('div');
  modal.className = 'gv-mermaid-modal';

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.className = 'gv-mermaid-modal-toolbar';

  const zoomInBtn = document.createElement('button');
  zoomInBtn.innerHTML = '+';
  zoomInBtn.title = getTranslationSync('mermaidZoomIn');
  zoomInBtn.dataset.gvLocaleTitle = 'mermaidZoomIn';

  const zoomOutBtn = document.createElement('button');
  zoomOutBtn.innerHTML = '-';
  zoomOutBtn.title = getTranslationSync('mermaidZoomOut');
  zoomOutBtn.dataset.gvLocaleTitle = 'mermaidZoomOut';

  const resetBtn = document.createElement('button');
  resetBtn.textContent = getTranslationSync('mermaidReset');
  resetBtn.title = getTranslationSync('mermaidReset');
  resetBtn.dataset.gvLocaleTitle = 'mermaidReset';

  const closeBtn = document.createElement('button');
  closeBtn.innerHTML = 'x';
  closeBtn.title = getTranslationSync('mermaidClose');
  closeBtn.dataset.gvLocaleTitle = 'mermaidClose';

  toolbar.appendChild(zoomInBtn);
  toolbar.appendChild(zoomOutBtn);
  toolbar.appendChild(resetBtn);
  toolbar.appendChild(closeBtn);

  // Content container
  const content = document.createElement('div');
  content.className = 'gv-mermaid-modal-content';
  content.innerHTML = svgHtml;

  // Hint
  const hint = document.createElement('div');
  hint.className = 'gv-mermaid-modal-hint';
  hint.textContent = getTranslationSync('mermaidHint');
  hint.dataset.gvLocaleText = 'mermaidHint';

  modal.appendChild(toolbar);
  modal.appendChild(content);
  modal.appendChild(hint);
  document.body.appendChild(modal);
  currentModal = modal;

  // Initial fit scale (updated after auto-fit calculation)
  let initialScale = 1;

  // Apply transform
  const applyTransform = () => {
    content.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
  };

  // Zoom functions
  const zoomIn = () => {
    scale = Math.min(scale * 1.2, 10);
    applyTransform();
  };

  const zoomOut = () => {
    scale = Math.max(scale / 1.2, 0.1);
    applyTransform();
  };

  const resetView = () => {
    scale = initialScale;
    translateX = 0;
    translateY = 0;
    applyTransform();
  };

  let closeTimer: number | undefined;
  const dispose = () => {
    controller.abort();
    window.clearTimeout(closeTimer);
    modal.remove();
    currentModal = null;
    disposeCurrentModal = null;
  };
  disposeCurrentModal = dispose;
  const closeModal = () => {
    if (signal.aborted) return;
    controller.abort();
    modal.classList.remove('visible');
    closeTimer = window.setTimeout(dispose, 300);
  };

  // Event listeners
  zoomInBtn.addEventListener('click', zoomIn);
  zoomOutBtn.addEventListener('click', zoomOut);
  resetBtn.addEventListener('click', resetView);
  closeBtn.addEventListener('click', closeModal);

  // Click backdrop to close
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  // ESC to close
  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      closeModal();
    }
  };
  document.addEventListener('keydown', handleKeyDown, { signal });

  // Mouse wheel zoom
  modal.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (e.deltaY < 0) {
        scale = Math.min(scale * 1.1, 10);
      } else {
        scale = Math.max(scale / 1.1, 0.1);
      }
      applyTransform();
    },
    { passive: false },
  );

  // Drag to pan
  content.addEventListener('mousedown', (e) => {
    isDragging = true;
    startX = e.clientX - translateX;
    startY = e.clientY - translateY;
    content.classList.add('dragging');
  });

  document.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    translateX = e.clientX - startX;
    translateY = e.clientY - startY;
    applyTransform();
  }, { signal });

  document.addEventListener('mouseup', () => {
    isDragging = false;
    content.classList.remove('dragging');
  }, { signal });

  // Auto-fit SVG to viewport
  const svgElement = content.querySelector('svg');
  if (svgElement) {
    const padding = 80; // px padding from viewport edges
    const viewportWidth = window.innerWidth - padding * 2;
    const viewportHeight = window.innerHeight - padding * 2;
    const svgWidth = svgElement.scrollWidth || svgElement.clientWidth;
    const svgHeight = svgElement.scrollHeight || svgElement.clientHeight;

    if (svgWidth > 0 && svgHeight > 0) {
      const fitScale = Math.min(viewportWidth / svgWidth, viewportHeight / svgHeight);
      // Scale to fit viewport: scale down if too large, scale up if too small
      scale = Math.min(Math.max(fitScale, 0.1), 10);
      initialScale = scale;
      applyTransform();
    }
  }

  // Show modal with animation
  requestAnimationFrame(() => {
    if (!signal.aborted) modal.classList.add('visible');
  });
};

/**
 * Normalize whitespace characters in Mermaid code
 * Replaces non-breaking spaces (NBSP \u00A0) and other special whitespace
 * with standard spaces to prevent Mermaid parsing errors.
 *
 * Common problematic characters:
 * - \u00A0 (NBSP): From web pages, Word, Notion, WeChat, etc.
 * - \u2003 (Em Space)
 * - \u2002 (En Space)
 * - \u2009 (Thin Space)
 * - \u200B (Zero-width Space)
 * - \u3000 (Ideographic Space - CJK full-width space)
 */
/**
 * @internal Exported for testing
 */
export const normalizeWhitespace = (code: string): string => {
  return (
    code
      // Replace various special space characters with standard space
      .replace(/[\u00A0\u2002\u2003\u2009\u3000]/g, ' ')
      // Remove zero-width characters that can cause issues
      .replace(/[\u200B\u200C\u200D\uFEFF]/g, '')
  );
};

/**
 * Render Mermaid diagram for a code block
 */
const renderMermaid = async (
  codeBlock: HTMLElement,
  code: string,
  options: { validate?: boolean; generation?: number } = {},
) => {
  const generation = options.generation ?? lifecycleGeneration;
  if (!isActiveGeneration(generation) || !mermaidEnabled) return;
  // Normalize whitespace before processing
  const normalizedCode = normalizeWhitespace(code);
  if (codeBlock.dataset.mermaidCode === normalizedCode) return;
  if (codeBlock.dataset.mermaidProcessing === 'true') return;
  // Loop guard: skip if we just rendered this exact source moments ago (the
  // code element may have been recreated, defeating the dataset guard above).
  const nowTs = Date.now();
  if (normalizedCode === lastMermaidRenderCode && nowTs - lastMermaidRenderAt < 1500) return;
  lastMermaidRenderCode = normalizedCode;
  lastMermaidRenderAt = nowTs;

  codeBlock.dataset.mermaidProcessing = 'true';

  try {
    const codeBlockHost = getCodeBlockContainer(codeBlock);
    if (!codeBlockHost) {
      codeBlock.dataset.mermaidProcessing = 'false';
      return;
    }

    // Ensure Mermaid is loaded AND configured before rendering
    const mermaid = await ensureMermaidReady();
    if (!isActiveGeneration(generation) || !mermaidEnabled) return;
    if (!mermaid) {
      // Mermaid failed to load 鈥?gracefully degrade by showing raw code
      codeBlock.dataset.mermaidProcessing = 'false';
      return;
    }

    // Validation gate for CONTENT-DETECTED blocks (no explicit "mermaid" label):
    // only proceed if the source actually parses as mermaid. This is what turns
    // detection into more than a keyword guess — prose that merely starts with a
    // keyword fails to parse and is left as a plain code block (no wrapper, no
    // "Syntax error" box, and no transient measuring DOM from render()). Blocks
    // the user explicitly labelled `mermaid` skip this and keep the friendly
    // inline error on failure (their intent is unambiguous).
    if (options.validate && !(await isParseableMermaid(normalizedCode))) {
      codeBlock.dataset.mermaidProcessing = 'false';
      return;
    }
    if (!isActiveGeneration(generation) || !mermaidEnabled) return;

    // First, try to render to validate the code
    const uniqueId = `mermaid-${Math.random().toString(36).substr(2, 9)}`;
    let svg: string;
    let errorDetail: string | null = null;

    try {
      // v9.x render returns string directly, v10.x returns {svg: string}
      const result = await mermaid.render(uniqueId, normalizedCode);
      if (!isActiveGeneration(generation) || !mermaidEnabled) return;
      svg = typeof result === 'string' ? result : (result as { svg: string }).svg;
    } catch (renderError) {
      // Mermaid failed - likely incomplete or invalid syntax

      // Only remove the measurement elements allocated for this render.
      document.getElementById(uniqueId)?.remove();
      document.getElementById(`d${uniqueId}`)?.remove();
      if (!isActiveGeneration(generation) || !mermaidEnabled) return;

      // Create a friendly error message
      const errorMsg = renderError instanceof Error ? renderError.message : 'Unknown error';
      errorDetail = errorMsg.length > 100 ? errorMsg.substring(0, 100) + '...' : errorMsg;
      svg = `
                <div style="padding: 24px; text-align: center; color: var(--gpt-on-surface-variant, #666);">
                    <div style="font-size: 32px; margin-bottom: 12px;">!</div>
                    <div style="font-weight: 500; margin-bottom: 8px;">Mermaid Syntax Error</div>
                    <div style="font-size: 12px; opacity: 0.7; font-family: monospace; max-width: 400px; margin: 0 auto; word-break: break-word;" data-gv-mermaid-error></div>
                    <div style="margin-top: 12px; font-size: 13px;">Click <b>"&lt;/&gt; Code"</b> to view source</div>
                </div>
            `;
    }

    // Rendering succeeded! Now create or update the UI
    let wrapper = codeBlockHost.parentElement;
    if (!wrapper?.classList.contains('gv-mermaid-wrapper')) {
      wrapper = document.createElement('div');
      wrapper.className = 'gv-mermaid-wrapper';
      codeBlockHost.parentElement?.insertBefore(wrapper, codeBlockHost);
      wrapper.appendChild(codeBlockHost);

      // Toggle buttons
      const toggleContainer = document.createElement('div');
      toggleContainer.className = 'gv-mermaid-toggle';

      // Try to find and move the native copy button to our toolbar
      // This prevents overlap/covering issues and keeps the UI clean
      // We look for .buttons container (newer ChatGPT) or .copy-button class
      const nativeCopyBtn = codeBlockHost.querySelector('.buttons, .copy-button');
      if (nativeCopyBtn) {
        const marker = document.createComment('native copy toolbar');
        nativeCopyBtn.before(marker);
        nativeToolbarMarkers.set(wrapper, { node: nativeCopyBtn, marker });
        toggleContainer.appendChild(nativeCopyBtn);
      }

      const diagramBtn = document.createElement('button');
      diagramBtn.textContent = getTranslationSync('mermaidDiagram');
      diagramBtn.className = 'active';
      diagramBtn.dataset.view = 'diagram';

      const codeBtn = document.createElement('button');
      codeBtn.textContent = '</> ' + getTranslationSync('mermaidCode');
      codeBtn.dataset.view = 'code';

      toggleContainer.appendChild(diagramBtn);
      toggleContainer.appendChild(codeBtn);
      wrapper.appendChild(toggleContainer);

      // Diagram container
      const diagramContainer = document.createElement('div');
      diagramContainer.className = 'gv-mermaid-diagram';
      wrapper.appendChild(diagramContainer);

      codeBlockHost.style.display = 'none';

      const updateView = (view: 'diagram' | 'code') => {
        if (view === 'diagram') {
          codeBlockHost.style.display = 'none';
          diagramContainer.style.display = 'block';
          diagramBtn.classList.add('active');
          codeBtn.classList.remove('active');
        } else {
          codeBlockHost.style.display = '';
          diagramContainer.style.display = 'none';
          diagramBtn.classList.remove('active');
          codeBtn.classList.add('active');
        }
      };

      diagramBtn.addEventListener('click', () => updateView('diagram'));
      codeBtn.addEventListener('click', () => updateView('code'));

      // Click diagram to fullscreen (only if it's a valid SVG, not error)
      diagramContainer.addEventListener('click', () => {
        const svgElement = diagramContainer.querySelector('svg');
        if (svgElement) {
          openFullscreen(diagramContainer.innerHTML);
        }
      });
    }

    const diagramContainer = wrapper.querySelector('.gv-mermaid-diagram') as HTMLElement;
    if (!diagramContainer) {
      codeBlock.dataset.mermaidProcessing = 'false';
      return;
    }

    // Insert the successfully rendered SVG
    diagramContainer.innerHTML = svg;
    if (errorDetail !== null) {
      const detail = diagramContainer.querySelector('[data-gv-mermaid-error]');
      if (detail) detail.textContent = errorDetail;
    }

    codeBlock.dataset.mermaidCode = normalizedCode;
    codeBlock.dataset.mermaidProcessing = 'false';
    console.log('[GPT-Voyager] Mermaid diagram rendered:', uniqueId);
  } catch {
    if (!isActiveGeneration(generation) || !mermaidEnabled) return;
    codeBlock.dataset.mermaidProcessing = 'false';

    const codeBlockHost = getCodeBlockContainer(codeBlock);
    if (codeBlockHost) {
      codeBlockHost.style.display = '';
    }
  }
};

/** 2026-09 code block: no `<pre>`; the host is the copyable block itself. */
const APP_SHELL_CODE_BLOCK_SELECTOR = '[data-markdown-copy="code-block"]';

function getCodeBlockContainer(codeEl: Element): HTMLElement | null {
  return codeEl.closest(
    `code-block, .code-block, pre, ${APP_SHELL_CODE_BLOCK_SELECTOR}`,
  ) as HTMLElement | null;
}

const CODE_BLOCK_SELECTOR = `code[data-test-id="code-content"], code[data-testid="code-content"], code[class*="language-"], pre code, ${APP_SHELL_CODE_BLOCK_SELECTOR} code`;

function getLanguageFromCodeClass(codeEl: Element): string | null {
  for (const className of Array.from(codeEl.classList)) {
    const match = className.match(/^language-(.+)$/i);
    if (match?.[1]) return match[1].trim().toLowerCase();
  }
  return null;
}

/**
 * Get the language label from a code block's header decoration
 * Returns the language name (lowercase) or null if not found
 */
const getCodeBlockLanguage = (codeEl: Element): string | null => {
  const classLanguage = getLanguageFromCodeClass(codeEl);
  if (classLanguage) return classLanguage;

  // Navigate up to find the code-block container
  const codeBlock = getCodeBlockContainer(codeEl);
  if (!codeBlock) return null;

  // 2026-09: the sticky header (`data-markdown-copy="exclude"`) holds the
  // language name in its truncating label ("纯文本", "Python", "Mermaid").
  if (codeBlock.matches(APP_SHELL_CODE_BLOCK_SELECTOR)) {
    const label = codeBlock.querySelector(':scope > [data-markdown-copy="exclude"] .truncate');
    return label?.textContent?.trim().toLowerCase() || null;
  }

  // Look for the language label in the header decoration
  // ChatGPT uses: <div class="code-block-decoration"><span>Language</span>...</div>
  const decoration = codeBlock.querySelector('.code-block-decoration');
  if (!decoration) return null;

  // The first span child typically contains the language name
  const langSpan = decoration.querySelector(':scope > span');
  if (!langSpan) return null;

  const language = langSpan.textContent?.trim().toLowerCase();
  return language || null;
};

/**
 * Generic/non-specific language labels that should still allow Mermaid detection
 * These are labels that don't represent a specific programming language
 */
const GENERIC_LANGUAGE_LABELS = new Set([
  // Chinese
  '代码',
  '代码块',
  '示例',
  '示例代码',
  '文本',
  '纯文本',
  // English
  'code',
  'code snippet',
  'snippet',
  'example',
  'code example',
  'sample',
  // Common generic terms
  'text',
  'plain',
  'plaintext',
  'raw',
  'output',
  'result',
]);

/**
 * Check if a language label is generic (not a specific programming language)
 */
/**
 * @internal Exported for testing
 */
export const isGenericLanguageLabel = (language: string | null): boolean => {
  if (!language) return true; // No label = generic
  return GENERIC_LANGUAGE_LABELS.has(language.toLowerCase());
};

/**
 * Find and process code blocks
 */
const processCodeBlocks = (generation: number) => {
  if (!isActiveGeneration(generation) || !mermaidEnabled) return;
  const codeElements = Array.from(document.querySelectorAll(CODE_BLOCK_SELECTOR));

  codeElements.forEach((codeEl) => {
    if (!(codeEl instanceof HTMLElement)) return;
    if (!getCodeBlockContainer(codeEl)) return;

    const codeText = codeEl.textContent || '';

    // Check the language label from ChatGPT's code block header
    const language = getCodeBlockLanguage(codeEl);

    // Case 1: Language is explicitly "mermaid" - always render
    if (language === 'mermaid') {
      void renderMermaid(codeEl, codeText, { generation });
      return;
    }

    // Case 2: Language is a specific programming language (not generic) - skip rendering
    // This prevents false positives for MATLAB (%% comments), Python, etc.
    if (language && !isGenericLanguageLabel(language)) {
      return;
    }

    // Case 3: No language label or generic label - use content detection.
    // `validate: true` makes renderMermaid run mermaid.parse() before touching
    // the DOM, so prose that merely passes the keyword pre-filter is never
    // wrapped or shown as a syntax error (we only *guessed* it was a diagram).
    if (isMermaidCode(codeText)) {
      void renderMermaid(codeEl, codeText, { validate: true, generation });
    }
  });
};

/**
 * Track whether Mermaid is enabled
 */
let mermaidEnabled = true;
let observer: MutationObserver | null = null;
let processTimer: ReturnType<typeof setTimeout> | null = null;
let storageChangeHandler:
  | ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
  | null = null;
let started = false;
let lifecycleGeneration = 0;
// Re-render loop guard: never re-render the SAME diagram source within this
// window. mermaid.render() injects transient measuring nodes at the document
// root and we wrap the code block — that DOM churn can re-trigger our own
// observer and ChatGPT's React can recreate the code element, both defeating
// the per-element dataset guard and spinning an infinite render loop that
// flickers the page height / scrollbars.
let lastMermaidRenderCode = '';
let lastMermaidRenderAt = 0;

function isActiveGeneration(generation: number): boolean {
  return started && generation === lifecycleGeneration;
}

function stopRendering(): void {
  observer?.disconnect();
  observer = null;
  if (processTimer !== null) {
    clearTimeout(processTimer);
    processTimer = null;
  }
}

function removeMermaidDom(): void {
  disposeCurrentModal?.();
  document.getElementById('gv-mermaid-styles')?.remove();
  document
    .querySelectorAll<HTMLElement>('[data-mermaid-processing], [data-mermaid-code]')
    .forEach((element) => {
      delete element.dataset.mermaidProcessing;
      delete element.dataset.mermaidCode;
    });
  document.querySelectorAll<HTMLElement>('.gv-mermaid-wrapper').forEach((wrapper) => {
    const toolbar = nativeToolbarMarkers.get(wrapper);
    if (toolbar && wrapper.contains(toolbar.node) && wrapper.contains(toolbar.marker)) {
      toolbar.marker.replaceWith(toolbar.node);
    }
    const host = wrapper.querySelector<HTMLElement>(
      `code-block, .code-block, pre, ${APP_SHELL_CODE_BLOCK_SELECTOR}`,
    );
    if (host) {
      host.style.display = '';
      wrapper.parentElement?.insertBefore(host, wrapper);
    }
    wrapper.remove();
  });
}

function refreshMermaidLanguage(): void {
  document.querySelectorAll<HTMLElement>('.gv-mermaid-toggle [data-view]').forEach((button) => {
    button.textContent = button.dataset.view === 'diagram' ? getTranslationSync('mermaidDiagram') : '</> ' + getTranslationSync('mermaidCode');
  });
  document.querySelectorAll<HTMLElement>('.gv-mermaid-modal [data-gv-locale-title]').forEach((button) => {
    button.title = getTranslationSyncUnsafe(button.dataset.gvLocaleTitle!);
    button.setAttribute('aria-label', button.title);
    if (button.dataset.gvLocaleTitle === 'mermaidReset') button.textContent = button.title;
  });
  document.querySelectorAll<HTMLElement>('.gv-mermaid-modal [data-gv-locale-text]').forEach((el) => { el.textContent = getTranslationSyncUnsafe(el.dataset.gvLocaleText!); });
}

export function stopMermaid(): void {
  window.removeEventListener('voyager:language-changed', refreshMermaidLanguage);
  started = false;
  lifecycleGeneration += 1;
  mermaidEnabled = false;
  stopRendering();
  if (storageChangeHandler) {
    try {
      chrome.storage?.onChanged?.removeListener(storageChangeHandler);
    } catch {}
    storageChangeHandler = null;
  }
  removeMermaidDom();
}

/**
 * Start Mermaid feature
 */
export const startMermaid = (): (() => void) => {
  if (started) return stopMermaid;
  started = true;
  window.addEventListener('voyager:language-changed', refreshMermaidLanguage);
  const generation = ++lifecycleGeneration;
  // Check if Mermaid rendering is enabled in settings
  chrome.storage?.sync?.get({ gvMermaidEnabled: true }, (result) => {
    if (!isActiveGeneration(generation)) return;
    mermaidEnabled = result?.gvMermaidEnabled !== false;

    if (mermaidEnabled) {
      initializeMermaid(generation);
    } else {
      console.log('[GPT-Voyager] Mermaid rendering is disabled');
    }
  });

  // Listen for setting changes
  storageChangeHandler = (changes, areaName) => {
    if (!isActiveGeneration(generation)) return;
    if (areaName === 'sync' && changes.gvMermaidEnabled) {
      mermaidEnabled = changes.gvMermaidEnabled.newValue !== false;
      if (mermaidEnabled) {
        initializeMermaid(generation);
        console.log('[GPT-Voyager] Mermaid rendering enabled');
      } else {
        stopRendering();
        console.log('[GPT-Voyager] Mermaid rendering disabled');
      }
    }
  };
  try {
    chrome.storage?.onChanged?.addListener(storageChangeHandler);
  } catch {
    storageChangeHandler = null;
  }
  return stopMermaid;
};

/**
 * Initialize Mermaid rendering
 */
const initializeMermaid = (generation: number) => {
  if (!isActiveGeneration(generation) || !mermaidEnabled) return;
  createStyles();

  // NOTE: we intentionally do NOT load the Mermaid library here. `createStyles`
  // is cheap CSS; the ~426 kB library is pulled on demand by `renderMermaid`
  // (via `ensureMermaidReady`) the first time an actual diagram is detected, so
  // pages with no mermaid code never pay the download/parse cost on load.
  processCodeBlocks(generation);

  // Only create observer if not already exists
  if (!observer) {
    const debouncedProcess = () => {
      if (!isActiveGeneration(generation) || !mermaidEnabled) return;
      if (processTimer !== null) clearTimeout(processTimer);
      processTimer = setTimeout(() => {
        processTimer = null;
        processCodeBlocks(generation);
      }, 1000);
    };

    // Ignore mutations that are JUST our own Mermaid output — the transient
    // `mermaid-*` / `dmermaid-*` measuring nodes mermaid.render injects at the
    // document root, and churn inside our `.gv-mermaid-*` UI. Otherwise each
    // render's DOM churn re-triggers this observer → debounce → re-render: an
    // infinite loop that flickers the page height (and the scrollbars).
    const isOwnEl = (el: Element | null): boolean =>
      !!el &&
      el.nodeType === 1 &&
      (/^d?mermaid-/.test((el as HTMLElement).id || '') ||
        !!el.closest('.gv-mermaid-wrapper, [id^="mermaid-"], [id^="dmermaid-"]'));
    observer = new MutationObserver((mutations) => {
      if (!isActiveGeneration(generation) || !mermaidEnabled) return;
      let relevant = false;
      for (const m of mutations) {
        const t = m.target as Node | null;
        const tEl = t ? (t.nodeType === 1 ? (t as Element) : t.parentElement) : null;
        if (isOwnEl(tEl)) continue;
        const nodes: Node[] = [];
        m.addedNodes.forEach((n) => nodes.push(n));
        m.removedNodes.forEach((n) => nodes.push(n));
        if (
          nodes.length > 0 &&
          nodes.every((n) => isOwnEl(n.nodeType === 1 ? (n as Element) : n.parentElement))
        ) {
          continue;
        }
        relevant = true;
        break;
      }
      if (relevant) debouncedProcess();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  console.log('[GPT-Voyager] Mermaid integration started');
};
