import { afterEach, describe, expect, it, vi } from 'vitest';

import { startTopBarAnnouncementButton, stopTopBarAnnouncementButton } from '../topBarButton';

afterEach(() => {
  stopTopBarAnnouncementButton();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('announcement menu fallback', () => {
  it('works in the title menu even without a usable header action row, and is inserted once', async () => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<header><button id="title-menu" data-testid="conversation-options-button" aria-haspopup="menu" aria-expanded="true" aria-controls="native-menu">Title</button></header>';
    const onClick = vi.fn();
    startTopBarAnnouncementButton({ label: 'Announcements', onClick });
    const menu = document.createElement('div');
    menu.id = 'native-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-labelledby', 'title-menu');
    menu.innerHTML =
      '<div role="menuitem"><div data-menu-row-content><span data-leading-icon-slot="menu"></span><span class="truncate">Rename</span></div></div>';
    document.body.appendChild(menu);
    await vi.advanceTimersByTimeAsync(1);
    const item = menu.querySelector<HTMLElement>('.gv-announcement-menu-btn')!;
    expect(item.textContent).toBe('Announcements');
    menu.appendChild(document.createElement('span'));
    await vi.advanceTimersByTimeAsync(1);
    expect(menu.querySelectorAll('.gv-announcement-menu-btn')).toHaveLength(1);
    item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.advanceTimersByTimeAsync(1);
    expect(onClick).toHaveBeenCalledOnce();
    stopTopBarAnnouncementButton();
    expect(menu.querySelector('.gv-announcement-menu-btn')).toBeNull();
  });
});

it('waits for the temporary-chat control instead of mounting in a sidebar title', async () => {
  document.body.innerHTML = '<aside><button aria-label="临床笔记"></button></aside><header id="page-header"></header>';
  startTopBarAnnouncementButton({ label: 'Announcements', onClick() {} });
  expect(document.querySelector('[data-gv-announcement-btn]')).toBeNull();
  const header = document.querySelector('header')!;
  header.innerHTML = '<div><button aria-label="开启临时聊天"></button></div>';
  await Promise.resolve();
  expect(header.querySelector('[data-gv-announcement-btn]')).toBeTruthy();
  expect(document.querySelector('aside [data-gv-announcement-btn]')).toBeNull();
});

it('relocates the announcement button when only the active-page marker changes', async () => {
  const page = (active: boolean) => `<main data-app-shell-active-page="${active}"><header data-app-shell-titlebar><div data-app-shell-main-titlebar style="display:flex"></div></header></main>`;
  document.body.innerHTML = page(true) + page(false);
  startTopBarAnnouncementButton({ label: 'Announcements', onClick() {} });
  const button = document.querySelector('[data-gv-announcement-btn]');
  const [a, b] = Array.from(document.querySelectorAll('main'));
  expect(a.contains(button)).toBe(true);
  a.dataset.appShellActivePage = 'false';
  b.dataset.appShellActivePage = 'true';
  await Promise.resolve();
  expect(b.contains(button)).toBe(true);
  expect(document.querySelectorAll('[data-gv-announcement-btn]')).toHaveLength(1);
});
