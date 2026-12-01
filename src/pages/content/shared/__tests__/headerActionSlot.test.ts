import { afterEach, describe, expect, it } from 'vitest';

import { findHeaderLeftSlot, findOptionsButtonRow } from '../headerActionSlot';

function mountAppShellHeader() {
  document.body.innerHTML = `<header data-app-shell-titlebar>
    <div data-app-shell-header-slot="start" data-app-shell-header-obstacle></div>
    <div data-app-shell-main-titlebar style="display:flex;pointer-events:none">
      <div data-app-shell-header-toolbar><button data-testid="conversation-options-button">Title menu</button></div>
      <div data-app-shell-header-obstacle style="display:flex"><div style="display:inline"><button id="share" class="changed-native-class">Share</button></div></div>
    </div></header>`;
}
afterEach(() => document.body.replaceChildren());
describe('left header actions', () => {
  it('returns a clickable wrapper at the start of the main title bar', () => {
    mountAppShellHeader();
    const slot = findHeaderLeftSlot()!;
    const titlebar = document.querySelector('[data-app-shell-main-titlebar]')!;

    expect(slot.parent.parentElement).toBe(titlebar);
    expect(titlebar.firstElementChild).toBe(slot.parent);
    expect(slot.parent.style.pointerEvents).toBe('auto');
    expect(slot.before).toBeNull();
    expect(findHeaderLeftSlot()!.parent).toBe(slot.parent);
    expect(document.querySelectorAll('[data-gv-header-left-slot]')).toHaveLength(1);
  });
});

describe('stable right header actions', () => {
  it('keeps its own clickable row outside inline Share wrappers and away from the title menu', () => {
    mountAppShellHeader();
    const slot = findOptionsButtonRow()!;
    expect(slot.owned).toBe(true);
    expect(slot.styleSource).toBe(document.getElementById('share'));
    expect(slot.parent.parentElement).toBe(
      document.getElementById('share')!.parentElement!.parentElement,
    );
    expect(slot.parent.style.flexDirection).toBe('row');
    expect(slot.parent.style.flexWrap).toBe('nowrap');
    expect(slot.parent.style.pointerEvents).toBe('auto');
    expect(findOptionsButtonRow()!.parent).toBe(slot.parent);
    expect(document.querySelectorAll('[data-gv-header-actions]')).toHaveLength(1);
  });
  it('survives removal of all native buttons, and moves out of a vertical native action slot', () => {
    mountAppShellHeader();
    const slot = findOptionsButtonRow()!;
    const nativeRight = slot.parent.parentElement!;
    document.querySelectorAll('button').forEach((button) => button.remove());
    nativeRight.style.flexDirection = 'column';
    const next = findOptionsButtonRow()!;
    expect(next.parent).toBe(slot.parent);
    expect(next.parent.parentElement).toBe(
      document.querySelector('[data-app-shell-main-titlebar]'),
    );
    expect(next.parent.style.marginInlineStart).toBe('auto');
    document.querySelector<HTMLElement>('[data-app-shell-main-titlebar]')!.style.flexDirection =
      'column';
    expect(findOptionsButtonRow()).toBeNull();
    expect(document.querySelector('[data-gv-header-actions]')).toBeNull();
  });
  it('does not inject into a vertical title bar or a hidden old header', () => {
    mountAppShellHeader();
    document.querySelector<HTMLElement>('[data-app-shell-main-titlebar]')!.style.flexDirection =
      'column';
    expect(findOptionsButtonRow()).toBeNull();
    document.querySelector('header')!.style.display = 'none';
    expect(findOptionsButtonRow()).toBeNull();
    expect(document.querySelector('[data-gv-header-actions]')).toBeNull();
  });
});

it('resolves both observation and Share placement against the marked active header', async () => {
  const { findActivePageHeader, findHeaderActionsRoot, findShareButtonSlot } = await import('../headerActionSlot');
  document.body.innerHTML = `<main data-app-shell-active-page="false"><header data-app-shell-titlebar><button data-testid="conversation-options-button"></button><button data-testid="share-chat-button"></button></header></main>
    <main data-app-shell-active-page="true"><header data-app-shell-titlebar><button data-testid="share-chat-button"></button></header></main>`;
  const active = document.querySelector<HTMLElement>('[data-app-shell-active-page="true"] header')!;
  expect(findHeaderActionsRoot()).toBe(active);
  expect(findActivePageHeader()).toBe(active);
  expect(findShareButtonSlot()?.styleSource).toBe(active.querySelector('button'));
  active.parentElement!.dataset.appShellActivePage = 'false';
  expect(findHeaderActionsRoot()).toBeNull();
  expect(findActivePageHeader()).toBeNull();
  expect(findShareButtonSlot()).toBeNull();
});
