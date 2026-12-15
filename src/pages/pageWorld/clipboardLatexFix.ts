/**
 * Repair math delimiters in ChatGPT's own "copy message" output.
 *
 * Runs in MAIN world (imported by conversationHook.ts at document_start) so it
 * can wrap the *page's* `navigator.clipboard`. ChatGPT's per-message copy
 * button serialises the turn to markdown but strips the backslash off every
 * math delimiter:
 *
 *   \[ x=\frac{-b\pm\sqrt{b^2-4ac}}{2a} \]   →   [ x=\frac{-b\pm\sqrt{b^2-4ac}}{2a} ]
 *   \( e^{i\pi}+1=0 \)                       →   ( e^{i\pi}+1=0 )
 *
 * The LaTeX *body* survives intact; only the delimiters break, so the pasted
 * text no longer renders as math anywhere. (Verified live on chatgpt.com,
 * 2026-06.) This bypasses the `copy` event — it calls `navigator.clipboard`
 * directly — so the selection-copy fix in FormulaCopyService can't catch it.
 *
 * Strategy: the live DOM still holds every formula's true source — on
 * ChatGPT's `data-math-source` wrapper, or in a KaTeX `annotation` / legacy
 * `data-math` for older markup. We collect those exact source strings
 * and, in the clipboard payload, rewrite only the bracket/paren pairs that
 * wrap one of them — `[…]`→`$$…$$`, `(…)`→`$…$`. Because we anchor on the
 * verbatim formula source. A verified assistant-message copy gesture owns one
 * write; code/table/card/user copies and unrelated clipboard calls pass through.
 *
 * Literal code, tables, and HTML attributes are excluded from the transform.
 * Unknown controls and unconfirmed formula bodies keep the native payload.
 */

const FLAG = '__gvClipboardLatexHooked';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function htmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function normalize(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Only trust a bracket/paren pair around a source if the source actually looks
 * like math. A bare alphanumeric token ("a", "x", "N", "AB") matches ordinary
 * prose like "option (a)", "O(N)", "[x]" far too easily — rewriting those to
 * "$a$" / "O$N$" would corrupt normal copied text. Requiring a structural
 * / operator character (backslash, ^, _, {}, =, +, …) eliminates that whole
 * class of false positives. The cost is that a single-letter formula copied via
 * the native button keeps its broken delimiters — but the drag-select path
 * fixes those precisely from the DOM, and a lone "x" is readable regardless.
 */
function looksLikeMath(s: string): boolean {
  return /[^A-Za-z0-9\s]/.test(s);
}

/** Collect formula sources within the copied message (document for legacy callers). */
export function collectSources(root: ParentNode = document): string[] {
  const set = new Set<string>();
  try {
    // ChatGPT's current KaTeX layout (2026-08) emits no MathML annotation —
    // the raw TeX lives on a `role="math"` wrapper around the rendered spans.
    root.querySelectorAll('[data-math-source]').forEach((el) => {
      const t = (el.getAttribute('data-math-source') || '').trim();
      if (t && looksLikeMath(t)) set.add(t);
    });
    root.querySelectorAll('annotation[encoding="application/x-tex"]').forEach((a) => {
      const t = (a.textContent || '').trim();
      if (t && looksLikeMath(t)) set.add(t);
    });
    root.querySelectorAll('[data-math]').forEach((el) => {
      const t = (el.getAttribute('data-math') || '').trim();
      if (t && looksLikeMath(t)) set.add(t);
    });
  } catch {
    /* ignore */
  }
  // Longest first so a formula that is a substring of another is fixed second.
  return [...set].sort((a, b) => b.length - a.length);
}

/**
 * Never rewrite payloads beyond this size — a pathological page could make the
 * per-source regex passes take long enough to jank the copy gesture, and huge
 * payloads are exactly where a subtle mismatch would do the most damage.
 */
const MAX_REWRITE_LENGTH = 1_000_000;

/** Backtick delimiters close only with a run of exactly the opening length. */
function protectInlineCode(input: string, protect: (literal: string) => string): string {
  const runs: Array<{ start: number; end: number; next: number }> = [];
  const lastByLength = new Map<number, number>();
  const matcher = /`+/g;
  for (let match = matcher.exec(input); match; match = matcher.exec(input)) {
    const length = match[0].length;
    const previous = lastByLength.get(length);
    if (previous !== undefined) runs[previous].next = runs.length;
    lastByLength.set(length, runs.length);
    runs.push({ start: match.index, end: matcher.lastIndex, next: -1 });
  }
  const chunks: string[] = [];
  let cursor = 0;
  for (let index = 0; index < runs.length; index++) {
    const open = runs[index];
    if (open.next < 0) continue;
    const close = runs[open.next];
    chunks.push(input.slice(cursor, open.start), protect(input.slice(open.start, close.end)));
    cursor = close.end;
    index = open.next;
  }
  chunks.push(input.slice(cursor));
  return chunks.join('');
}

/**
 * Verify a rewrite only ever touched delimiters. We strip every character the
 * transform is ALLOWED to change — the delimiter alphabet (`$ \ [ ] ( )`), all
 * whitespace, and (html mode) `<br>`/`&nbsp;` — from both input and output; the
 * remainders must be byte-identical. Any difference means the rewrite bled into
 * real content (e.g. ChatGPT changed its copy format under us), so the caller
 * must fall back to the original payload.
 *
 * Additionally reject outputs that introduce a run of 3+ `$` — that's the
 * signature of delimiter soup (`$$$x+p$^2$$`) from a mis-anchored rewrite,
 * which the strip-comparison alone cannot see (all `$` are stripped).
 */
function isSafeRewrite(input: string, output: string, html: boolean): boolean {
  const dollarRuns = (s: string): number => (s.match(/\${3,}/g) || []).length;
  if (dollarRuns(output) > dollarRuns(input)) return false;

  const strip = (s: string): string => {
    let t = s;
    if (html) t = t.replace(/<br\s*\/?>|&nbsp;/gi, '');
    return t.replace(/[\s$\\()[\]]/g, '');
  };
  return strip(input) === strip(output);
}

/**
 * Collapse ChatGPT's corrupted "equals runs" inside display math back to one
 * `=`. When the assistant writes a multi-line `\begin{aligned}...\end{aligned}`,
 * ChatGPT's own copy-to-markdown drops the `\` line breaks and turns the `&=`
 * alignment markers into a RUN of equals signs (confirmed live 2026-07 - this
 * is ChatGPT's own bug, present without the extension too; the true source
 * still lives in the DOM annotation):
 *
 *   $$...\frac{b^2}{4a^2}===============-\frac{c}{a}...$$
 *
 * Repair only when a source from the copied message confirms the whole
 * resulting body. Runs can also be intentional text, so syntax alone does not
 * justify removing characters. Unconfirmed blocks remain byte-identical.
 */
function collapseMathEqualsRuns(input: string, sources: string[], html: boolean): string {
  if (!input.includes('===')) return input;
  const known = new Set(sources.map((source) => normalize(html ? htmlEscape(source) : source)));
  const fixBlock = (body: string): string => {
    // === is valid literal content (for example inside \text{...}). A source
    // must independently confirm the exact repaired body; absence is no proof.
    if (known.has(normalize(body))) return body;
    const repaired = body.replace(/={3,}/g, '=');
    return known.has(normalize(repaired)) ? repaired : body;
  };
  return input
    .replace(/\$\$([\s\S]*?)\$\$/g, (_, b: string) => `$$${fixBlock(b)}$$`)
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, b: string) => `\\[${fixBlock(b)}\\]`);
}

/**
 * Rewrite the broken delimiters around known formula sources.
 * `html` mode makes the whitespace matcher `<br>`-aware and escapes the
 * source the way the markup does, so it also lands in the text/html payload.
 *
 * Guardrails (the extension is patching ChatGPT's OWN copy button, so the only
 * acceptable failure mode is ChatGPT's unmodified baseline — never garbage):
 *
 * - Replacements go through opaque placeholder tokens first, so a shorter
 *   source can never match INSIDE an earlier formula's rewritten body (e.g.
 *   sources `(x+p)^2` and `x+p` on the same page used to nest into
 *   `$$$x+p$^2$$`).
 * - After the rewrite, `isSafeRewrite` proves the output differs from the
 *   input only in delimiter/whitespace characters; if ChatGPT ever changes its
 *   copy serialisation in a way that trips the regexes into mangling content,
 *   we return the ORIGINAL payload untouched.
 * - Payloads containing NUL (would collide with the placeholder alphabet) or
 *   larger than MAX_REWRITE_LENGTH are passed through untouched.
 */
export function fixDelimiters(input: string, sources: string[], html: boolean): string {
  if (!input) return input;
  if (input.length > MAX_REWRITE_LENGTH || input.includes('\u0000')) return input;

  const protectedParts: string[] = [];
  const protect = (value: string): string => {
    protectedParts.push(value);
    return `\u0000p${protectedParts.length - 1}\u0000`;
  };
  let protectedInput = input;
  if (html) {
    // Preserve literal code/tables, comments, and attributes byte-for-byte.
    // Only <br> remains visible to the existing math whitespace matcher.
    protectedInput = protectedInput.replace(
      /<(pre|code|table|script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi,
      protect,
    );
    protectedInput = protectedInput.replace(
      /<(?:[^"'>]|"[^"]*"|'[^']*')*>/g,
      (tag) => /^<br\s*\/?\s*>$/i.test(tag) ? tag : protect(tag),
    );
  } else {
    const lines = protectedInput.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const chunks: string[] = [];
    let fence: { character: string; length: number; body: string } | null = null;
    let table = false;
    const tableDivider = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const marker = /^ {0,3}(`{3,}|~{3,})([^\n]*)/.exec(line);
      if (fence) {
        fence.body += line;
        if (
          marker && marker[1][0] === fence.character &&
          marker[1].length >= fence.length && !marker[2].trim()
        ) {
          chunks.push(protect(fence.body));
          fence = null;
        }
      } else if (marker) {
        table = false;
        fence = { character: marker[1][0], length: marker[1].length, body: line };
      } else if (line.includes('|') && tableDivider.test(lines[index + 1] ?? '')) {
        // GFM permits tables without the optional leading/trailing pipes.
        chunks.push(protect(line + lines[++index]));
        table = true;
      } else if (table && line.trim()) {
        chunks.push(protect(line));
      } else if (/!?\[[^\]\n]*\]\s*(?:\(|\[)|^ {0,3}\[[^\]\n]+\]:/.test(line)) {
        // A formula-looking label can still be a Markdown link. Keep the
        // whole line when its nested destination/title would be ambiguous.
        chunks.push(protect(line));
      } else {
        table = false;
        chunks.push(/^(?: {4}|\t)|^\s*\|.*\|\s*$/.test(line) ? protect(line) : line);
      }
    }
    if (fence) chunks.push(protect(fence.body));
    protectedInput = protectInlineCode(chunks.join(''), protect)
      .replace(/<[^>\n]*>|https?:\/\/[^\s<>]+/g, protect);
  }

  const gap = html ? '(?:\\s|<br\\s*/?>|&nbsp;)*' : '\\s*';

  // Stash replacements as `\u0000<n>\u0000` tokens; the token alphabet contains
  // no delimiter/source characters, so later regex passes cannot see into
  // already-rewritten formulas. Restored in one pass at the end.
  const stashed: string[] = [];
  const stash = (replacement: string): string => {
    stashed.push(replacement);
    return `\u0000${stashed.length - 1}\u0000`;
  };

  let out = protectedInput;
  for (const src of sources) {
    if (!looksLikeMath(src)) continue; // never rewrite prose like "(a)" / "[x]"
    const prepared = html ? htmlEscape(src) : src;
    // Match the exact source with flexible internal whitespace (the model may
    // pretty-print the annotation differently from the copied body).
    const body = escapeRegExp(prepared).replace(/\s+/g, gap);
    const clean = normalize(src);
    const inlineRepl = html ? `$${htmlEscape(clean)}$` : `$${clean}$`;
    const displayRepl = html ? `$$${htmlEscape(clean)}$$` : `$$${clean}$$`;

    // Display: [ … ]  (optionally still backslash-escaped)
    out = out.replace(new RegExp(`\\\\?\\[${gap}${body}${gap}\\\\?\\]`, 'g'), () =>
      stash(displayRepl),
    );
    // Inline: ( … )
    out = out.replace(new RegExp(`\\\\?\\(${gap}${body}${gap}\\\\?\\)`, 'g'), () =>
      stash(inlineRepl),
    );
  }

  out = out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => stashed[Number(i)] ?? '');

  const repaired = isSafeRewrite(protectedInput, out, html) ? out : protectedInput;
  // Step 2 requires independent source confirmation before removing any '='.
  return collapseMathEqualsRuns(repaired, sources, html).replace(
    /\u0000p(\d+)\u0000/g,
    (_, i: string) => protectedParts[Number(i)] ?? '',
  );
}

// MAIN must not share this runtime helper with an ISOLATED entry: Rollup may
// otherwise turn the page-world script into an extension-only chunk loader.
const NATIVE_COPY_LABEL = /^(copy|复制|複製|コピー|복사|copier|kopieren|copiar|копировать)$/iu;
const ASSISTANT_UNIT = '[data-chatgpt-search-unit-key$=":assistant"]';
const USER_UNIT = '[data-chatgpt-search-unit-key$=":user"]';

function copiedAssistantRoot(button: Element): Element | null {
  const active = document.querySelector('[data-app-shell-active-page="true"]');
  if (document.querySelector('[data-app-shell-active-page]') && !active?.contains(button)) return null;
  if (button.closest(`pre, code, ${USER_UNIT}, [data-message-author-role="user"]`)) return null;

  const turn = button.closest('[data-turn-key]');
  if (turn) {
    // Native reply3: card/editor copy lives INSIDE the assistant unit. The
    // whole-message copy is outside it, beside the feedback action.
    if (button.closest(ASSISTANT_UNIT)) return null;
    if (!NATIVE_COPY_LABEL.test(button.getAttribute('aria-label')?.trim() ?? '')) return null;
    for (let group = button.parentElement, depth = 0; group && group !== turn && depth < 4;
      group = group.parentElement, depth++) {
      if (group.querySelector('use[href*="#codex-icon-thumb-up-thumb-down-"]')) {
        return turn.querySelector(ASSISTANT_UNIT);
      }
    }
    return null;
  }

  if (!button.matches('[data-testid="copy-turn-action-button"]')) return null;
  return button.closest('[data-message-author-role="assistant"]') ??
    button.closest('[data-testid^="conversation-turn-"]')?.querySelector('[data-message-author-role="assistant"]') ?? null;
}

/** Build a replacement ClipboardItem with math delimiters repaired. */
function remapItem(item: ClipboardItem, sources: string[]): ClipboardItem {
  const data: Record<string, Promise<Blob>> = {};
  for (const type of item.types) {
    if (type === 'text/plain' || type === 'text/html') {
      const isHtml = type === 'text/html';
      // Promise<Blob> values keep the write within the user-gesture window.
      data[type] = item
        .getType(type)
        .then((b) => b.text())
        .then((t) => new Blob([fixDelimiters(t, sources, isHtml)], { type }));
    } else {
      data[type] = item.getType(type);
    }
  }
  return new ClipboardItem(data);
}

export function installClipboardLatexFix(): () => void {
  const w = window as unknown as Record<string, boolean>;
  if (w[FLAG]) return () => undefined;

  const clip = navigator.clipboard;
  if (!clip) return () => undefined;
  w[FLAG] = true;

  let intent: { root: Element; route: string; createdAt: number } | null = null;
  // A cancelled button click may have left one unused write. Expire it
  // before any document capture listener (including single-formula copy)
  // can write. Still arm new intents only on the original document path.
  const clearIntent = (): void => {
    intent = null;
  };
  const captureCopy = (event: Event): void => {
    intent = null;
    try {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      const root = button ? copiedAssistantRoot(button) : null;
      if (root) intent = { root, route: location.pathname + location.search, createdAt: Date.now() };
    } catch { /* Leave every unrecognised native interaction unchanged. */ }
  };
  window.addEventListener('click', clearIntent, true);
  document.addEventListener('click', captureCopy, true);
  const takeSources = (): string[] => {
    const current = intent;
    intent = null;
    if (!current || !current.root.isConnected || Date.now() - current.createdAt > 1500 ||
      current.route !== location.pathname + location.search) return [];
    const active = document.querySelector('[data-app-shell-active-page="true"]');
    if (document.querySelector('[data-app-shell-active-page]') && !active?.contains(current.root)) return [];
    return collectSources(current.root);
  };
  const restore: Array<() => void> = [];

  // ChatGPT copies whole messages via clipboard.write([ClipboardItem …]).
  if (typeof clip.write === 'function') {
    const previous = clip.write;
    const orig = clip.write.bind(clip);
    clip.write = function gvWrite(items: ClipboardItem[]): Promise<void> {
      try {
        const sources = takeSources();
        if (sources.length === 0) return orig(items);
        return orig(Array.from(items, (it) => remapItem(it, sources)));
      } catch {
        return orig(items);
      }
    };
    const ours = clip.write;
    restore.push(() => { if (clip.write === ours) clip.write = previous; });
  }

  // writeText path (older / fallback) — plain string only.
  if (typeof clip.writeText === 'function') {
    const previous = clip.writeText;
    const origText = clip.writeText.bind(clip);
    clip.writeText = function gvWriteText(text: string): Promise<void> {
      try {
        const sources = takeSources();
        if (sources.length === 0) return origText(text);
        return origText(fixDelimiters(String(text), sources, false));
      } catch {
        return origText(text);
      }
    };
    const ours = clip.writeText;
    restore.push(() => { if (clip.writeText === ours) clip.writeText = previous; });
  }
  return () => {
    intent = null;
    window.removeEventListener('click', clearIntent, true);
    document.removeEventListener('click', captureCopy, true);
    restore.forEach((release) => release());
    delete w[FLAG];
  };
}
