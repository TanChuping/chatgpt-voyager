import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installClipboardLatexFix } from '../clipboardLatexFix';

let nativeWrite: ReturnType<typeof vi.fn>;
let nativeWriteItems: ReturnType<typeof vi.fn>;
let stop: unknown;

class TestClipboardItem {
  readonly types: string[];
  constructor(private readonly data: Record<string, Blob | Promise<Blob>>) {
    this.types = Object.keys(data);
  }
  getType(type: string): Promise<Blob> { return Promise.resolve(this.data[type]); }
}

function nativeTurn(): void {
  document.body.innerHTML = `<section data-app-shell-active-page="true"><main>
    <div data-turn-key="other"><div data-chatgpt-search-unit-key="other:assistant">
      <span data-math-source="y+2"></span></div></div>
    <div data-turn-key="t">
      <div data-chatgpt-search-unit-key="t:user"><button aria-label="复制消息" id="user-copy"></button></div>
      <div data-chatgpt-search-unit-key="t:assistant">
        <div data-markdown-text-style="assistant-message"><span data-math-source="x+1"></span></div>
        <div><button aria-label="复制代码" id="code-copy"></button><code>return [x+1];</code></div>
        <div><button aria-label="复制表格" id="table-copy"></button><table><tbody><tr><td>[x+1]</td></tr></tbody></table></div>
        <div><button aria-label="复制" id="card-copy"><svg><use href="#codex-icon-square-on-square-light-20"></use></svg></button></div>
      </div>
      <div class="native-actions">
        <button aria-label="复制" id="assistant-copy"><svg></svg></button>
        <button aria-label="反馈"><svg><use href="#codex-icon-thumb-up-thumb-down-light-20"></use></svg></button>
        <button aria-label="朗读"><svg></svg></button>
      </div>
    </div>
  </main></section>`;
}

describe('MAIN clipboard ownership from native ChatGPT structures', () => {
  beforeEach(() => {
    nativeTurn();
    history.replaceState(null, '', '/c/a');
    nativeWrite = vi.fn().mockResolvedValue(undefined);
    nativeWriteItems = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('ClipboardItem', TestClipboardItem);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: nativeWrite, write: nativeWriteItems },
    });
    delete (window as unknown as Record<string, unknown>).__gvClipboardLatexHooked;
    stop = installClipboardLatexFix();
  });
  afterEach(() => {
    if (typeof stop === 'function') stop();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    history.replaceState(null, '', '/');
  });

  it('passes a code clipboard write through when no message-copy gesture owns it', async () => {
    await navigator.clipboard.writeText('return [x+1];');
    expect(nativeWrite).toHaveBeenLastCalledWith('return [x+1];');
  });

  it.each(['code-copy', 'table-copy', 'card-copy', 'user-copy'])(
    'does not repair a %s write even though the same turn has math',
    async (id) => {
      document.getElementById(id)!.click();
      await navigator.clipboard.writeText('[x+1]');
      expect(nativeWrite).toHaveBeenLastCalledWith('[x+1]');
    },
  );

  it('still repairs a verified native assistant action-bar copy with no legacy testid', async () => {
    document.getElementById('assistant-copy')!.click();
    await navigator.clipboard.writeText('Formula [x+1] and unrelated [y+2]');
    expect(nativeWrite).toHaveBeenLastCalledWith('Formula $$x+1$$ and unrelated [y+2]');
  });

  it('does not apply an old copy gesture after the active route changes', async () => {
    document.getElementById('assistant-copy')!.click();
    history.pushState(null, '', '/c/b');
    await navigator.clipboard.writeText('[x+1]');
    expect(nativeWrite).toHaveBeenLastCalledWith('[x+1]');
  });

  it('consumes one verified copy intent rather than affecting the next unrelated write', async () => {
    document.getElementById('assistant-copy')!.click();
    await navigator.clipboard.writeText('[x+1]');
    await navigator.clipboard.writeText('return [x+1];');
    expect(nativeWrite.mock.calls.map((call) => call[0])).toEqual(['$$x+1$$', 'return [x+1];']);
  });

  it('repairs both text flavors while preserving a binary clipboard flavor', async () => {
    document.getElementById('assistant-copy')!.click();
    const binary = new Blob([new Uint8Array([0, 7, 255])], { type: 'image/png' });
    const item = new ClipboardItem({
      'text/plain': Promise.resolve(new Blob(['[x+1] and `[x+1]`'], { type: 'text/plain' })),
      'text/html': new Blob(['<p title="[x+1]">[x+1]</p>'], { type: 'text/html' }),
      'image/png': binary,
    });
    await navigator.clipboard.write([item]);
    const converted = nativeWriteItems.mock.calls[0][0][0] as ClipboardItem;
    expect(await (await converted.getType('text/plain')).text()).toBe('$$x+1$$ and `[x+1]`');
    expect(await (await converted.getType('text/html')).text()).toBe('<p title="[x+1]">$$x+1$$</p>');
    expect(await converted.getType('image/png')).toBe(binary);
  });

  it('passes an unowned ClipboardItem array to the native API without rebuilding it', async () => {
    const items = [new ClipboardItem({ 'text/plain': new Blob(['[x+1]']) })];
    await navigator.clipboard.write(items);
    expect(nativeWriteItems.mock.calls[0][0]).toBe(items);
  });

  it('keeps the original clipboard rejection and does not issue a second write', async () => {
    const denied = new DOMException('Denied', 'NotAllowedError');
    nativeWrite.mockRejectedValueOnce(denied);
    document.getElementById('assistant-copy')!.click();
    await expect(navigator.clipboard.writeText('[x+1]')).rejects.toBe(denied);
    expect(nativeWrite).toHaveBeenCalledTimes(1);
  });
});
