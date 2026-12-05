import { afterEach, expect, it, vi } from 'vitest';

import { HIGHLIGHTS_PREFIX, type TextHighlight } from '../anchors';
import { readHighlightHistory } from '../history';
import { renderHighlightHistory } from '../historyPanel';

vi.mock('@/utils/i18n', () => ({ getTranslationSyncUnsafe: (key: string) => key }));

const record: TextHighlight = {
  id: 'a',
  messageId: 'message-a',
  quote: 'selected quote',
  start: 5,
  end: 19,
  color: 'pink',
  note: 'saved note',
  updatedAt: 1,
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

it('renders a settings CTA without reading disabled highlight storage', () => {
  const root = document.createElement('div');
  const open = vi.fn();
  const scan = vi.fn();
  vi.stubGlobal('localStorage', { key: scan, length: 1 });
  renderHighlightHistory(root, false, open, vi.fn());
  expect(scan).not.toHaveBeenCalled();
  root.querySelector('button')!.click();
  expect(open).toHaveBeenCalledOnce();
});

it('reads old records and only mounts another conversation’s rows when expanded', async () => {
  history.replaceState(null, '', '/c/current');
  localStorage.setItem(HIGHLIGHTS_PREFIX + 'old', JSON.stringify([record]));
  localStorage.setItem(
    HIGHLIGHTS_PREFIX + 'current',
    JSON.stringify([{ ...record, note: 'current highlight', conversationTitle: 'Current thread' }]),
  );
  const keys = [HIGHLIGHTS_PREFIX + 'old', HIGHLIGHTS_PREFIX + 'current'];
  const storage = localStorage;
  vi.stubGlobal('localStorage', {
    length: keys.length,
    key: (index: number) => keys[index],
    getItem: (key: string) => storage.getItem(key),
  });
  const groups = readHighlightHistory();
  expect(groups.map((group) => group.id)).toEqual(['current', 'old']);
  expect(groups[1].url.pathname).toBe('/c/old');

  const root = document.createElement('div');
  renderHighlightHistory(root, true, vi.fn(), vi.fn());
  expect(root.textContent).toContain('Current thread');
  expect(root.textContent).toContain('current highlight');
  expect(root.textContent).not.toContain('saved note');
  const group = root.querySelectorAll('details')[1];
  group.open = true;
  group.dispatchEvent(new Event('toggle'));
  expect(group.querySelector('a')?.getAttribute('href')).toBe(
    new URL('/c/old', location.origin).href,
  );
  expect(group.textContent).toContain('saved note');
  expect(group.textContent).toContain('selected quote');
});

it('switches between quick and management views, scopes selections to one group, and confirms before deleting',()=>{
  history.replaceState(null,'','/c/current');
  const a=HIGHLIGHTS_PREFIX+'current', b=HIGHLIGHTS_PREFIX+'fork';
  const rows=Array.from({length:33},(_,i)=>({...record,id:String(i)}));
  localStorage.setItem(a,JSON.stringify(rows));localStorage.setItem(b,JSON.stringify([record]));
  const storage=localStorage;
  vi.stubGlobal('localStorage',{length:2,key:(i:number)=>[a,b][i],getItem:(k:string)=>storage.getItem(k),setItem:(k:string,v:string)=>storage.setItem(k,v)});
  const root=document.createElement('div');
  document.body.append(root);
  const click=(selector:string)=>root.querySelector<HTMLElement>(selector)!.click();
  const selected=()=>root.querySelectorAll('input:checked').length;
  const remove=()=>click('.gv-hl-bulk button:last-child');
  renderHighlightHistory(root,true,vi.fn(),vi.fn());
  click('.gv-hl-arrow');
  expect(root.querySelectorAll('nav button')).toHaveLength(2);
  click('.gv-hl-bulk input');
  expect(root.textContent).toContain('33 / 33');
  expect(selected()).toBe(31);
  click('nav [data-chat=fork]');expect(selected()).toBe(0);
  click('nav [data-chat=current]');expect(selected()).toBe(0);
  click('.gv-hl-entry input');remove();
  expect(JSON.parse(storage.getItem(a)!)).toHaveLength(33);
  click('.gv-hl-tools > div:last-child button:first-of-type');
  expect(JSON.parse(storage.getItem(a)!)).toHaveLength(33);
  remove();click('.gv-hl-tools > div:last-child button:last-child');
  expect(JSON.parse(storage.getItem(a)!)).toEqual(rows.slice(1));
  expect(JSON.parse(storage.getItem(b)!)).toEqual([record]);
  expect(root.classList.contains('gv-hl-manager')).toBe(true);
  click('.gv-hl-arrow');
  expect(root.querySelector('nav')).toBeNull();
  expect(root.querySelector('details[open]')?.getAttribute('data-chat')).toBe('current');
});
