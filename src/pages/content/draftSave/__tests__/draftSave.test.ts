import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StorageKeys } from '@/core/types/common';

import { buildInstructionBlock } from '../../folderProject/instructionBlock';

type StorageChangeListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
) => void;

/** In-memory store for chrome.storage.local mock */
let localStore: Record<string, unknown> = {};
let storageChangeListeners: StorageChangeListener[] = [];

function setupMocks(enabled: boolean) {
  localStore = {};
  storageChangeListeners = [];

  // Mock chrome.storage.sync.get (feature toggle)
  (chrome.storage.sync.get as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (defaults: Record<string, unknown>, callback: (value: Record<string, unknown>) => void) => {
      callback({ ...defaults, [StorageKeys.DRAFT_AUTO_SAVE]: enabled });
    },
  );

  // Mock chrome.storage.local
  (chrome.storage as unknown as Record<string, unknown>).local = {
    get: vi.fn(
      (key: string | string[] | null, callback: (result: Record<string, unknown>) => void) => {
        if (key === null) {
          callback({ ...localStore });
        } else if (typeof key === 'string') {
          callback({ [key]: localStore[key] });
        } else {
          const result: Record<string, unknown> = {};
          for (const k of key) {
            result[k] = localStore[k];
          }
          callback(result);
        }
      },
    ),
    set: vi.fn((items: Record<string, unknown>, callback?: () => void) => {
      Object.assign(localStore, items);
      callback?.();
    }),
    remove: vi.fn((keys: string | string[], callback?: () => void) => {
      const keyList = typeof keys === 'string' ? [keys] : keys;
      for (const k of keyList) {
        delete localStore[k];
      }
      callback?.();
    }),
  };

  // Mock chrome.runtime.lastError
  Object.defineProperty(chrome.runtime, 'lastError', {
    get: () => null,
    configurable: true,
  });

  // Mock storage change listeners
  (chrome.storage.onChanged.addListener as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (listener: StorageChangeListener) => {
      storageChangeListeners.push(listener);
    },
  );

  (
    chrome.storage.onChanged.removeListener as unknown as ReturnType<typeof vi.fn>
  ).mockImplementation((listener: StorageChangeListener) => {
    const idx = storageChangeListeners.indexOf(listener);
    if (idx >= 0) storageChangeListeners.splice(idx, 1);
  });
}

function createContentEditable(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('contenteditable', 'true');
  el.setAttribute('role', 'textbox');
  // Make it "visible" for getBoundingClientRect
  Object.defineProperty(el, 'getBoundingClientRect', {
    value: () => ({
      height: 100,
      width: 500,
      top: 0,
      left: 0,
      bottom: 100,
      right: 500,
    }),
  });
  document.body.appendChild(el);
  return el;
}

describe('draftSave', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    document.body.innerHTML = '';

    // Mock window.location
    Object.defineProperty(window, 'location', {
      value: {
        pathname: '/app/test-conversation-123',
        hostname: 'gemini.google.com',
      },
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('stored draft ownership', () => {
    const key = 'gvDraft_/c/A';
    const legacy = { content: 'old', extras: { tags: ['keep'], revision: 3 } };
    let input: HTMLElement;
    let stop: (() => void) | undefined;

    beforeEach(() => {
      setupMocks(true);
      window.location.hostname = 'chatgpt.com';
      window.location.pathname = '/c/A';
      const form = document.createElement('form');
      form.dataset.type = 'unified-composer';
      document.body.append(form);
      input = createContentEditable();
      input.className = 'ProseMirror';
      form.append(input);
      document.execCommand = vi.fn().mockReturnValue(false);
    });

    afterEach(() => { stop?.(); stop = undefined; });

    async function open() {
      stop = await (await import('../index')).startDraftSave();
      await vi.advanceTimersByTimeAsync(1);
    }

    async function edit(text: string) {
      input.textContent = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(1001);
    }

    it('edits a content-only legacy row while preserving its extension fields', async () => {
      localStore[key] = structuredClone(legacy);
      await open();
      expect(input.textContent).toBe('old');
      await edit('old plus one');
      expect(localStore[key]).toMatchObject({ ...legacy, content: 'old plus one' });
      await edit('');
      expect(localStore[key]).toBeUndefined();
    });

    it.each([
      { opaque: ['future'], timestamp: 0 },
      { content: 'another route', path: '/c/B', timestamp: 1 },
      { content: 'metadata owned by a different version', timestamp: 'future' },
      null,
    ])('refuses to edit or clear an unrecognized record %#', async (record) => {
      localStore[key] = structuredClone(record);
      await open();
      await edit('new text');
      expect(localStore[key]).toEqual(record);
      await edit('');
      expect(localStore[key]).toEqual(record);
    });

    it('keeps the existing record if the save or clear storage read fails', async () => {
      localStore[key] = structuredClone(legacy);
      await open();
      vi.mocked(chrome.storage.local.get).mockImplementation(((_key, done) => {
        Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: { message: 'read rejected' } });
        try { done({}); } finally {
          Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, value: undefined });
        }
      }) as typeof chrome.storage.local.get);
      await edit('edited');
      await edit('');
      expect(localStore[key]).toEqual(legacy);
      expect(chrome.storage.local.set).not.toHaveBeenCalled();
      expect(chrome.storage.local.remove).not.toHaveBeenCalled();
    });

    it('prunes only recognized old drafts after ten successful nonempty saves', async () => {
      const opaque = { untouched: true };
      localStore['gvDraft_/c/unknown'] = opaque;
      localStore['gvDraft_/c/legacy'] = { content: 'valid without path or timestamp' };
      for (let i = 1; i <= 5; i++) {
        localStore['gvDraft_/c/' + i] = { content: String(i), timestamp: i };
      }
      await open();
      for (let i = 1; i <= 9; i++) await edit('update ' + i);
      expect(Object.keys(localStore)).toHaveLength(8);
      await edit('update 10');
      expect(localStore['gvDraft_/c/unknown']).toEqual(opaque);
      expect(Object.keys(localStore).sort()).toEqual([key, 'gvDraft_/c/unknown', ...[2,3,4,5].map(i => 'gvDraft_/c/' + i)].sort());
    });

    it('retains a recently edited undated legacy draft when the tenth save prunes', async () => {
      localStore[key] = structuredClone(legacy);
      for (let i = 1; i <= 5; i++) {
        localStore['gvDraft_/c/' + i] = { content: String(i), timestamp: i };
      }
      await open();
      for (let i = 1; i <= 10; i++) await edit('update ' + i);
      expect(localStore[key]).toEqual({ ...legacy, content: 'update 10' });
      expect(localStore['gvDraft_/c/1']).toBeUndefined();
      expect(Object.keys(localStore)).toHaveLength(5);
    });

    it('rechecks pruning candidates and preserves a row replaced after the scan', async () => {
      const oldest = 'gvDraft_/c/1';
      for (let i = 1; i <= 5; i++) {
        localStore['gvDraft_/c/' + i] = { content: String(i), timestamp: i };
      }
      const future = { future: ['replaced between scan and delete'] };
      const get = vi.mocked(chrome.storage.local.get);
      const original = get.getMockImplementation()!;
      get.mockImplementation(((keys, done) => {
        if (keys !== null) return original(keys, done);
        const snapshot = structuredClone(localStore);
        localStore[oldest] = future;
        done(snapshot);
      }) as typeof chrome.storage.local.get);
      await open();
      for (let i = 1; i <= 10; i++) await edit('update ' + i);
      expect(localStore[oldest]).toEqual(future);
      expect(Object.keys(localStore)).toHaveLength(6);
    });

    it('queues an earlier slow save and later clear ahead of the newest edit', async () => {
      localStore[key] = structuredClone(legacy);
      await open();
      let finishRead: (() => void) | undefined;
      vi.mocked(chrome.storage.local.get).mockImplementationOnce(((name: string, done) => {
        const snapshot = { [name]: structuredClone(localStore[name]) };
        finishRead = () => done(snapshot);
      }) as typeof chrome.storage.local.get);
      await edit('first');
      await edit('');
      await edit('final');
      expect(finishRead).toBeTypeOf('function');
      expect(localStore[key]).toEqual(legacy);
      finishRead!();
      await vi.advanceTimersByTimeAsync(1);
      expect(localStore[key]).toMatchObject({ content: 'final', path: '/c/A' });
    });

    it('leaves a replacement record intact when this editor is sent', async () => {
      localStore[key] = structuredClone(legacy);
      await open();
      await edit('first version');
      const replacement = { content: 'from another tab', timestamp: 90, annotation: 'unseen' };
      localStore[key] = replacement;
      input.textContent = '';
      await vi.advanceTimersByTimeAsync(1100);
      expect(localStore[key]).toEqual(replacement);
    });
  });

  it('review retained A input cannot overwrite B when its URL has advanced', async () => {
    setupMocks(true);
    window.location.hostname='chatgpt.com';
    window.location.pathname='/c/A';
    const make = (active: boolean) => {
      const main=document.createElement('main'); main.dataset.appShellActivePage=String(active);
      const form=document.createElement('form'); form.dataset.type='unified-composer';
      const input=createContentEditable(); input.className='ProseMirror'; form.append(input); main.append(form); document.body.append(main);
      return {main,input};
    };
    const a=make(true), b=make(false);
    const original={content:'B existing draft',path:'/c/B',timestamp:Date.now()};
    localStore['gvDraft_/c/B']=original;
    const cleanup=await (await import('../index')).startDraftSave();
    try {
      window.location.pathname='/c/B';
      a.input.textContent='late A text'; a.input.dispatchEvent(new Event('input',{bubbles:true}));
      await vi.advanceTimersByTimeAsync(120);
      a.main.dataset.appShellActivePage='false'; b.main.dataset.appShellActivePage='true';
      await vi.advanceTimersByTimeAsync(1500);
      expect(localStore['gvDraft_/c/B']).toEqual(original);
    } finally {cleanup();}
  });

  it('never restores, clears or writes a destination draft into the previously marked page', async () => {
    setupMocks(true);
    window.location.hostname = 'chatgpt.com';
    window.location.pathname = '/c/A';
    const a = createContentEditable(), b = createContentEditable();
    for (const [input, active] of [[a, true], [b, false]] as const) {
      const main = document.createElement('main');
      main.dataset.appShellActivePage = String(active);
      document.body.append(main);
      const form = document.createElement('form');
      form.dataset.type = 'unified-composer';
      main.append(form);
      form.append(input);
      input.className = 'ProseMirror';
    }
    const original = {content:'stored B',path:'/c/B',timestamp:17,legacy:'untouched'};
    localStore['gvDraft_/c/B'] = original;
    document.execCommand = vi.fn().mockReturnValue(false);
    const stop = await (await import('../index')).startDraftSave();
    try {
      a.textContent = 'A unfinished';
      a.dispatchEvent(new Event('input'));
      window.location.pathname = '/c/B';
      await vi.advanceTimersByTimeAsync(1100);
      a.textContent = '';
      await vi.advanceTimersByTimeAsync(1600);
      expect(a.textContent).toBe('');
      expect(localStore['gvDraft_/c/B']).toEqual(original);
      expect(localStore['gvDraft_/c/A']).toMatchObject({content:'A unfinished'});
      a.closest('main')!.dataset.appShellActivePage = 'false';
      b.closest('main')!.dataset.appShellActivePage = 'true';
      await vi.advanceTimersByTimeAsync(1800);
      expect(b.textContent).toBe('stored B');
      expect(localStore['gvDraft_/c/B']).toEqual(original);
    } finally { stop(); }
  });

  it('keeps new-page edits while its marker arrives before the URL', async () => {
    setupMocks(true);
    window.location.hostname = 'chatgpt.com';
    window.location.pathname = '/c/A';
    const a = createContentEditable(), b = createContentEditable();
    for (const [input, active] of [[a, true], [b, false]] as const) {
      const main = document.createElement('main');
      main.dataset.appShellActivePage = String(active);
      document.body.append(main);
      const form = document.createElement('form');
      form.dataset.type = 'unified-composer';
      main.append(form);
      form.append(input);
      input.className = 'ProseMirror';
    }
    const original = {content:'stored A',path:'/c/A',timestamp:5};
    a.textContent = 'stored A';
    localStore['gvDraft_/c/A'] = original;
    const stop = await (await import('../index')).startDraftSave();
    try {
      a.closest('main')!.dataset.appShellActivePage = 'false';
      b.closest('main')!.dataset.appShellActivePage = 'true';
      await vi.advanceTimersByTimeAsync(120);
      b.textContent = 'B edited while URL still A';
      b.dispatchEvent(new Event('input', {bubbles:true}));
      await vi.advanceTimersByTimeAsync(1500);
      expect(localStore['gvDraft_/c/A']).toEqual(original);
      window.location.pathname = '/c/B';
      await vi.advanceTimersByTimeAsync(2000);
      expect(localStore['gvDraft_/c/B']).toMatchObject({content:'B edited while URL still A',path:'/c/B'});
      expect(localStore['gvDraft_/c/A']).toEqual(original);
    } finally { stop(); }
  });

  it('saves draft on input change when enabled', async () => {
    setupMocks(true);
    const input = createContentEditable();
    input.textContent = '';

    const { startDraftSave } = await import('../index');
    const cleanup = await startDraftSave();

    // Simulate typing
    input.textContent = 'Hello, this is my draft';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    // Advance past the debounce
    await vi.advanceTimersByTimeAsync(1000);

    // Check that a draft was saved to local storage
    const draftKey = 'gvDraft_/app/test-conversation-123';
    expect(localStore[draftKey]).toBeDefined();
    const draft = localStore[draftKey] as {
      content: string;
      timestamp: number;
      path: string;
    };
    expect(draft.content).toBe('Hello, this is my draft');
    expect(draft.path).toBe('/app/test-conversation-123');

    cleanup();
  });

  it('strips folder project instructions before saving a draft', async () => {
    setupMocks(true);
    const input = createContentEditable();

    const { startDraftSave } = await import('../index');
    const cleanup = await startDraftSave();

    input.textContent = `${buildInstructionBlock('Inbox', 'Always answer tersely.')}User draft`;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1000);

    const draft = localStore['gvDraft_/app/test-conversation-123'] as {
      content: string;
    };
    expect(draft.content).toBe('User draft');

    cleanup();
  });

  it('does not save draft when feature is disabled', async () => {
    setupMocks(false);
    const input = createContentEditable();

    const { startDraftSave } = await import('../index');
    const cleanup = await startDraftSave();

    input.textContent = 'This should not be saved';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1000);

    const draftKey = 'gvDraft_/app/test-conversation-123';
    expect(localStore[draftKey]).toBeUndefined();

    cleanup();
  });

  it('removes draft when input becomes empty', async () => {
    setupMocks(true);
    const input = createContentEditable();

    const { startDraftSave } = await import('../index');
    const cleanup = await startDraftSave();

    // Save a draft first
    input.textContent = 'Some content';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1000);

    const draftKey = 'gvDraft_/app/test-conversation-123';
    expect(localStore[draftKey]).toBeDefined();

    // Now clear the input
    input.textContent = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1000);

    expect(localStore[draftKey]).toBeUndefined();

    cleanup();
  });

  it('enables feature when storage setting changes to true', async () => {
    setupMocks(false);
    const input = createContentEditable();

    const { startDraftSave } = await import('../index');
    const cleanup = await startDraftSave();

    // Feature is disabled, should not save
    input.textContent = 'before enable';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(localStore['gvDraft_/app/test-conversation-123']).toBeUndefined();

    // Enable via storage change
    for (const listener of storageChangeListeners) {
      listener({ [StorageKeys.DRAFT_AUTO_SAVE]: { oldValue: false, newValue: true } }, 'sync');
    }

    // Now typing should save
    input.textContent = 'after enable';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1000);

    const draft = localStore['gvDraft_/app/test-conversation-123'] as {
      content: string;
    };
    expect(draft?.content).toBe('after enable');

    cleanup();
  });

  it('restores draft on startup when input is empty', async () => {
    vi.useRealTimers();
    setupMocks(true);

    // Pre-seed a draft
    const draftKey = 'gvDraft_/app/test-conversation-123';
    localStore[draftKey] = {
      content: 'My saved draft',
      timestamp: Date.now(),
      path: '/app/test-conversation-123',
    };

    const input = createContentEditable();
    input.textContent = '';

    // Mock execCommand for text insertion
    document.execCommand = vi.fn().mockReturnValue(true);

    const { startDraftSave } = await import('../index');
    const cleanup = await startDraftSave();

    // Wait for the async restore to complete (loadDraft + restore delay retries)
    await new Promise((resolve) => setTimeout(resolve, 1500));

    // execCommand should have been called with the draft content
    expect(document.execCommand).toHaveBeenCalledWith('insertText', false, 'My saved draft');

    cleanup();
  });

  it('strips folder project instructions from older polluted drafts during restore', async () => {
    vi.useRealTimers();
    setupMocks(true);

    localStore['gvDraft_/app/test-conversation-123'] = {
      content: `${buildInstructionBlock('Coding', 'Reply with tests first.')}Recovered user text`,
      timestamp: Date.now(),
      path: '/app/test-conversation-123',
    };

    createContentEditable();
    document.execCommand = vi.fn().mockReturnValue(true);

    const { startDraftSave } = await import('../index');
    const cleanup = await startDraftSave();

    await new Promise((resolve) => setTimeout(resolve, 1500));

    expect(document.execCommand).toHaveBeenCalledWith('insertText', false, 'Recovered user text');

    cleanup();
  });

  it.each([false, true])('keeps edits on their own route across a reused composer (marked shell %s)', async (marked) => {
    setupMocks(true);
    const input = createContentEditable();
    if (marked) {
      const main = document.createElement('main');
      main.dataset.appShellActivePage = 'true';
      document.body.append(main);
      main.append(input);
    }
    const first = window.location.pathname;
    const cleanup = await (await import('../index')).startDraftSave();
    try {
      input.textContent = 'draft A';
      input.dispatchEvent(new Event('input'));
      window.location.pathname = '/c/B';
      input.textContent = 'draft B';
      input.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(1500);
      expect(localStore['gvDraft_' + first]).toMatchObject({ content: 'draft A', path: first });
      expect(localStore['gvDraft_/c/B']).toMatchObject({ content: 'draft B', path: '/c/B' });
    } finally { cleanup(); }
  });

  it('does not interpret an empty destination composer as sending its stored draft', async () => {
    setupMocks(true);
    const input = createContentEditable();
    const dest = { content: 'existing B', path: '/c/B', timestamp: 123 };
    localStore['gvDraft_/c/B'] = dest;
    const cleanup = await (await import('../index')).startDraftSave();
    try {
      input.textContent = 'unsent A';
      input.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(1500);
      window.location.pathname = '/c/B';
      input.textContent = '';
      await vi.advanceTimersByTimeAsync(500);
      expect(localStore['gvDraft_/c/B']).toEqual(dest);
    } finally { cleanup(); }
  });

  it('ignores an old storage read delivered after navigation', async () => {
    setupMocks(true);
    createContentEditable();
    let finish!: () => void;
    const first = window.location.pathname;
    vi.mocked(chrome.storage.local.get).mockImplementationOnce(((key: string, callback: (v: unknown) => void) => {
      finish = () => callback({ [key]: { content: 'late A', timestamp: 123, path: first } });
    }) as typeof chrome.storage.local.get);
    document.execCommand = vi.fn().mockReturnValue(true);
    const cleanup = await (await import('../index')).startDraftSave();
    try {
      window.location.pathname = '/c/B';
      finish();
      await vi.advanceTimersByTimeAsync(1);
      expect(document.execCommand).not.toHaveBeenCalled();
    } finally { cleanup(); }
  });

  it('cleans up listeners on cleanup call', async () => {
    setupMocks(true);
    createContentEditable();

    const { startDraftSave } = await import('../index');
    const cleanup = await startDraftSave();

    const listenerCountBefore = storageChangeListeners.length;
    expect(listenerCountBefore).toBeGreaterThan(0);

    cleanup();

    // Storage listener should be removed
    expect(chrome.storage.onChanged.removeListener).toHaveBeenCalled();
  });
});
