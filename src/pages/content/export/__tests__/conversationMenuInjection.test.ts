import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getConversationMenuContext,
  getResponseMenuContext,
  injectConversationMenuExportButton,
  injectResponseMenuExportButton,
  isConversationMenuPanel,
  isResponseMenuPanel,
} from '../conversationMenuInjection';

afterEach(() => document.body.replaceChildren());

function menu(buttons: string, trigger?: string, insideSidebar = false) {
  const owner = trigger
    ? `<button data-test-id="${trigger}" aria-haspopup="menu" aria-expanded="true" aria-controls="panel"></button>`
    : '';
  document.body.innerHTML = `${insideSidebar ? `<div data-test-id="overflow-container">${owner}</div>` : owner}
    <div role="menu" id="panel" class="mat-mdc-menu-panel"><div class="mat-mdc-menu-content">${buttons}</div></div>`;
  return document.querySelector<HTMLElement>('#panel')!;
}

function item(icon: string, testId = '', useFontIcon = true) {
  return `<button role="menuitem" class="mat-mdc-menu-item" data-test-id="${testId}">
    <mat-icon class="native-icon" ${useFontIcon ? `fonticon="${icon}"` : ''}>${icon}</mat-icon>
    <span class="mat-mdc-menu-item-text"><span class="gds-label-m">${icon}</span></span></button>`;
}

const options = () => ({ label: 'Export', tooltip: 'Export chat', onClick: vi.fn() });

describe('owned conversation and response menus', () => {
  it.each([true, false])('places a single usable export action after Pin (font icon %s)', (fontIcon) => {
    const panel = menu(item('keep', 'pin-button', fontIcon), 'actions-menu-button', !fontIcon);
    expect(getConversationMenuContext(panel)?.menuType).toBe(fontIcon ? 'top' : 'sidebar');
    expect(getResponseMenuContext(panel)).toBeNull();
    const action = options();
    const overlay = document.createElement('div');
    overlay.className = 'cdk-overlay-pane';
    overlay.style.cssText = 'position:static;left:12px;right:8px';
    document.body.appendChild(overlay);
    overlay.appendChild(panel);
    const position = overlay.style.cssText;
    const button = injectConversationMenuExportButton(panel, action)!;
    expect(overlay.style.cssText).toBe(position);
    expect(injectConversationMenuExportButton(panel, action)).toBe(button);
    expect(panel.querySelector('[data-test-id="pin-button"]')?.nextElementSibling).toBe(button);
    const icon = button.querySelector('mat-icon')!;
    expect(icon.classList.contains('native-icon')).toBe(true);
    expect(icon.hasAttribute('fonticon')).toBe(fontIcon);
    expect(fontIcon ? icon.getAttribute('fonticon') : icon.textContent?.trim()).toBe('download');
    expect(button.querySelector('.gds-label-m')?.textContent).toBe('Export');
    button.click();
    expect(action.onClick).toHaveBeenCalledOnce();
  });

  it.each([
    ['unowned', undefined], ['model switcher', 'actions-menu-button'], ['report', 'export-menu-button'],
  ])('leaves the %s menu alone', (kind, trigger) => {
    const panel = menu(item('keep', 'pin-button'), trigger);
    if (kind === 'model switcher') panel.classList.add('gds-mode-switch-menu');
    if (kind === 'report') panel.insertAdjacentHTML('beforeend', '<export-to-docs-button data-test-id="export-to-docs-button"/>');
    expect(injectConversationMenuExportButton(panel, options())).toBeNull();
  });

  it.each([true, false])('inserts one assistant export after Docs (linked trigger %s)', (linked) => {
    const panel = menu(item('docs') + item('gmail') + item('flag'), linked ? 'more-menu-button' : undefined);
    expect(isResponseMenuPanel(panel)).toBe(true);
    expect(getResponseMenuContext(panel)?.trigger).toBe(document.querySelector('[data-test-id="more-menu-button"]'));
    expect(isConversationMenuPanel(panel)).toBe(false);
    const action = options();
    const button = injectResponseMenuExportButton(panel, action)!;
    expect(injectResponseMenuExportButton(panel, action)).toBe(button);
    expect(panel.querySelector('button')?.nextElementSibling).toBe(button);
    button.click();
    expect(action.onClick).toHaveBeenCalledOnce();
  });
});
