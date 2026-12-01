import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deliverHandoff, resumePendingHandoff, runTempChatRegret } from '../orchestrator';

class FakeDataTransfer {
  private readonly data = new Map<string, string>();
  readonly files: File[] = [];
  readonly items = {
    add: (file: File) => {
      this.files.push(file);
      return null;
    },
  };

  setData(type: string, value: string): void {
    this.data.set(type, value);
  }

  getData(type: string): string {
    return this.data.get(type) || '';
  }
}

class FakeClipboardEvent extends Event {
  readonly clipboardData: FakeDataTransfer | null;

  constructor(type: string, init: ClipboardEventInit = {}) {
    super(type, init);
    this.clipboardData = (init.clipboardData as unknown as FakeDataTransfer | undefined) || null;
  }
}

function installClipboardFakes(): void {
  vi.stubGlobal('DataTransfer', FakeDataTransfer);
  vi.stubGlobal('ClipboardEvent', FakeClipboardEvent);
}

function createComposer(): { form: HTMLFormElement; input: HTMLDivElement } {
  const form = document.createElement('form');
  const input = document.createElement('div');
  input.id = 'prompt-textarea';
  input.contentEditable = 'true';
  input.setAttribute('role', 'textbox');
  form.appendChild(input);
  document.body.appendChild(form);
  return { form, input };
}

describe('temporary-chat handoff orchestration', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    installClipboardFakes();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('does not claim attachment success when ChatGPT ignores the file paste', async () => {
    vi.useFakeTimers();
    const { input } = createComposer();
    const delivery = {
      mode: 'attachment' as const,
      directive: 'Continue from the attached transcript.',
      attachment: 'long transcript',
      filename: 'temp-chat-handoff.txt',
    };

    const result = deliverHandoff(input, delivery);
    await vi.advanceTimersByTimeAsync(1_300);

    await expect(result).resolves.toBe(false);
    expect(input.textContent).toBe('');
  });

  it('verifies the attachment before inserting the directive', async () => {
    vi.useFakeTimers();
    const { form, input } = createComposer();
    const delivery = {
      mode: 'attachment' as const,
      directive: 'Continue from the attached transcript.',
      attachment: 'long transcript',
      filename: 'temp-chat-handoff.txt',
    };
    input.addEventListener('paste', (event) => {
      const data = (event as unknown as FakeClipboardEvent).clipboardData;
      const file = data?.files[0];
      if (file) {
        const preview = document.createElement('div');
        preview.dataset.testid = 'file-attachment';
        preview.textContent = file.name;
        form.appendChild(preview);
      }
      const text = data?.getData('text/plain');
      if (text) input.textContent = text;
    });

    const result = deliverHandoff(input, delivery);
    await vi.runAllTimersAsync();

    await expect(result).resolves.toBe(true);
    expect(form.querySelector('[data-testid="file-attachment"]')?.textContent).toBe(
      delivery.filename,
    );
    expect(input.textContent).toContain(delivery.directive);
  });

  it('preserves a formatted draft when the text paste is not handled', async () => {
    vi.useFakeTimers();
    const { input } = createComposer();
    input.innerHTML = '<p><strong>First paragraph</strong></p><p>Second paragraph</p>';
    const originalHtml = input.innerHTML;
    const delivery = {
      mode: 'inline' as const,
      text: 'Continue from the temporary chat.',
    };

    const result = deliverHandoff(input, delivery);
    await vi.runAllTimersAsync();

    await expect(result).resolves.toBe(true);
    expect(input.innerHTML.startsWith(originalHtml)).toBe(true);
    expect(input.querySelector('strong')?.textContent).toBe('First paragraph');
    expect(input.querySelectorAll('p')).toHaveLength(2);
    expect(input.textContent).toContain(delivery.text);
  });

  it('retries only the missing directive when the file preview already exists', async () => {
    vi.useFakeTimers();
    const { form, input } = createComposer();
    const delivery = {
      mode: 'attachment' as const,
      directive: 'Continue from the attached transcript.',
      attachment: 'long transcript',
      filename: 'temp-chat-handoff.txt',
    };
    const preview = document.createElement('div');
    preview.dataset.testid = 'file-attachment';
    preview.textContent = delivery.filename;
    form.appendChild(preview);
    let filePasteCount = 0;
    input.addEventListener('paste', (event) => {
      const data = (event as unknown as FakeClipboardEvent).clipboardData;
      if (data?.files.length) filePasteCount += 1;
      const text = data?.getData('text/plain');
      if (text) input.textContent = text;
    });

    const result = deliverHandoff(input, delivery);
    await vi.runAllTimersAsync();

    await expect(result).resolves.toBe(true);
    expect(filePasteCount).toBe(0);
    expect(input.textContent).toContain(delivery.directive);
  });
});

describe('handoff storage and acknowledgement', () => {
  const key = 'gv-pending-temp-regret-handoff';
  const text = 'recoverable temporary transcript';
  function pending() {
    sessionStorage.setItem(key, JSON.stringify({ delivery: { mode: 'inline', text }, storedAt: Date.now() }));
  }
  beforeEach(() => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/');
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
  });

  it('keeps the original temporary chat open when its recovery copy cannot be written', async () => {
    history.replaceState(null, '', '/?temporary-chat=true');
    document.body.innerHTML = '<main><div data-message-author-role="user" data-message-id="u">original</div></main><a href="/" data-testid="create-new-chat-button">New chat</a>';
    const navigate = vi.fn((event: Event) => event.preventDefault());
    document.querySelector('a')!.addEventListener('click', navigate);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError'); });
    const result = runTempChatRegret();
    document.querySelector<HTMLButtonElement>('.gv-temp-regret-modal__btn--primary')!.click();
    await vi.advanceTimersByTimeAsync(2700);
    await result;
    expect(navigate).not.toHaveBeenCalled();
    expect(document.querySelector('[data-message-id="u"]')?.textContent).toBe('original');
    expect(document.querySelector('.gv-temp-regret-overlay__toast--error')).not.toBeNull();
  });

  it('retains the pending copy when bootstrap lands in an existing conversation', async () => {
    history.replaceState(null, '', '/c/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    pending();
    document.body.innerHTML = '<textarea id="prompt-textarea">recoverable temporary transcript</textarea>';
    await resumePendingHandoff();
    expect(sessionStorage.getItem(key)).not.toBeNull();
  });

  it('acknowledges the active home composer only, even when a cached page already contains the transcript', async () => {
    pending();
    document.body.innerHTML = '<section data-app-shell-active-page="false"><textarea id="prompt-textarea">recoverable temporary transcript</textarea></section><section data-app-shell-active-page="true"><main><form data-type="unified-composer"><textarea></textarea></form></main></section>';
    const active = document.querySelector<HTMLTextAreaElement>('form textarea')!;
    vi.spyOn(active, 'getBoundingClientRect').mockReturnValue({height: 30} as DOMRect);
    // A native handler may already have restored the handoff while the editor mounted.
    active.value = text;
    const read = vi.spyOn(active, 'value', 'get');
    await resumePendingHandoff();
    expect(read).toHaveBeenCalled();
    expect(sessionStorage.getItem(key)).toBeNull();
  });
});
