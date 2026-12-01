import { afterEach, expect, it, vi } from 'vitest';
import { keyboardShortcutService as shortcuts } from '@/core/services/KeyboardShortcutService';
import { TimelineManager } from '../manager';

afterEach(() => {
  shortcuts.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('stops capturing shortcut keys when the final timeline unsubscribes', async () => {
  const handlers = new Set<Function>();
  vi.stubGlobal('chrome', {storage:{sync:{get:async () => ({})},onChanged:{
    addListener:(fn:Function) => handlers.add(fn),removeListener:(fn:Function) => handlers.delete(fn)
  } }});
  for (let turn=0;turn<3;turn++) {
    await shortcuts.init();
    const off = shortcuts.on(vi.fn());
    const before = new KeyboardEvent('keydown',{key:'j',cancelable:true});
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    off();
  }
  const after = new KeyboardEvent('keydown',{key:'j',cancelable:true});
  window.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
  expect(handlers.size).toBe(0);
});

it('does not install a navigation callback after destroy wins the outstanding setup', async () => {
  let resume!: () => void;
  vi.spyOn(shortcuts,'init').mockReturnValue(new Promise(r => resume=r));
  const register = vi.spyOn(shortcuts,'on');
  const manager = new TimelineManager();
  const loading = (manager as any).initKeyboardShortcuts();
  manager.destroy();
  resume();
  await loading;
  expect(register).not.toHaveBeenCalled();
});
