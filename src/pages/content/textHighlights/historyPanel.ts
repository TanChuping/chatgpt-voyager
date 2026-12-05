import { extractConversationIdFromUrl } from '@/core/utils/conversationIdentity';
import { getTranslationSyncUnsafe } from '@/utils/i18n';

import { showJumpConfirmDialog } from '../favorites/jumpConfirmDialog';
import { getHighlightConversationTitle, readHighlightHistory } from './history';
import { additions, copy, deleted, isPermanent, manage, restore } from './management';

const BASE = 'gv-favorites-sidebar';
const PAGE_SIZE = 30;
const t = getTranslationSyncUnsafe;
const colorInk = { yellow: '#edc65c', green: '#73cba0', blue: '#80b7f1', pink: '#e99bbb' };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, suffix?: string) {
  const node = document.createElement(tag);
  if (suffix) node.className = `${BASE}__${suffix}`;
  return node;
}

function button(label: string, action: () => void, style = 'view-btn') {
  const control = element('button', style);
  control.type = 'button';
  control.textContent = label;
  control.addEventListener('click', action);
  return control;
}

function appendPages<T>(list: HTMLElement, entries: T[], render: (entry: T) => HTMLElement) {
  let offset = 0;
  function appendNextPage() {
    more.remove();
    for (const entry of entries.slice(offset, offset + PAGE_SIZE)) list.append(render(entry));
    offset += PAGE_SIZE;
    if (offset < entries.length) list.append(more);
  }
  const more = button(t('highlightHistoryMore'), () => {
    const index = list.children.length - 1;
    appendNextPage();
    const next = list.children[index];
    (next instanceof HTMLButtonElement ? next : next?.querySelector('summary'))?.focus();
  });
  appendNextPage();
}

type Manager = { id: string; quickTop: number; quickOpen: Set<string>; navTop: number };
export function renderHighlightHistory(
  root: HTMLElement,
  enabled: boolean,
  openSettings: () => void,
  onJump: () => void,
  expanded?: Set<string>,
  manager?: Manager,
) {
  const header = element('div', 'header');
  const title = element('div', 'title');
  title.textContent = t('highlightHistoryTitle');
  header.append(title);
  const list = element('div', 'list');
  const status = element('div', 'empty');
  status.setAttribute('role', 'status');
  status.hidden = true;
  root.className = BASE + ' gv-hl-history' + (manager ? ' gv-hl-manager' : '');
  const opened = () =>
    new Set(
      Array.from(list.querySelectorAll<HTMLElement>('details[open]')).map((e) => e.dataset.chat!),
    );
  const render = (open?: Set<string>, mode?: Manager) =>
    renderHighlightHistory(root, enabled, openSettings, onJump, open, mode);
  const arrow = button(manager ? '‹' : '›', () => {
    if (manager) {
      render(manager.quickOpen);
      root.querySelector<HTMLElement>('.' + BASE + '__list')!.scrollTop = manager.quickTop;
    } else {
      const open = opened();
      render(undefined, {
        id: open.values().next().value ?? '',
        quickTop: list.scrollTop,
        quickOpen: open,
        navTop: 0,
      });
    }
    root.querySelector<HTMLElement>('.gv-hl-arrow')?.focus();
  });
  arrow.classList.add('gv-hl-arrow');
  arrow.title = t(manager ? 'hlBack' : 'hlLibrary');
  arrow.setAttribute('aria-label', arrow.title);
  if (manager) {
    header.prepend(arrow);
    title.textContent = t('hlLibrary');
  } else if (enabled) header.append(arrow);
  root.replaceChildren(header, status, list);
  const showStatus = (key: string) => {
    status.hidden = false;
    status.textContent = t(key);
  };
  if (!enabled) {
    showStatus('highlightHistoryDisabled');
    list.append(button(t('highlightHistoryOpenSettings'), openSettings, 'group-header'));
    return;
  }
  const groups = readHighlightHistory();
  if (!groups.length) {
    showStatus('highlightHistoryEmpty');
    return;
  }
  const currentId = extractConversationIdFromUrl(location.href);
  const active = manager && (groups.find((g) => g.id === manager.id) ?? groups[0]);
  if (manager && active) {
    manager.id = active.id;
    const split = element('div');
    split.className = 'gv-hl-split';
    const nav = element('nav');
    nav.className = 'gv-hl-chats';
    nav.setAttribute('aria-label', t('hlChats'));
    const label = element('div');
    label.className = 'gv-hl-caption';
    label.textContent = t('hlChats') + ' · ' + groups.length;
    nav.append(label);
    for (const g of groups) {
      const item = button('', () => {
        const y = nav.scrollTop;
        render(undefined, { ...manager, id: g.id, navTop: y });
        root.querySelector<HTMLElement>('[aria-current=true]')?.focus({ preventScroll: true });
      });
      item.dataset.chat = g.id;
      item.setAttribute('aria-current', String(g === active));
      const text = element('span');
      text.textContent = g.title || t('favoritesUntitledConversation');
      item.title = text.textContent;
      const count = element('small');
      count.textContent = String(g.records.length);
      item.append(text, count);
      if (deleted(g.id) || g.id === currentId) {
        const tag = element('small');
        tag.className = 'gv-hl-tag';
        tag.textContent = deleted(g.id) ? '⚠ ' + t('hlDeleted') : t('hlCurrent');
        item.append(tag);
      }
      nav.append(item);
    }
    split.append(nav, list);
    root.append(split);
    nav.scrollTop = manager.navTop;
    nav.addEventListener('scroll', () => {
      manager.navTop = nav.scrollTop;
    });
  }
  function change(action: () => void, undo?: () => void) {
    const open = new Set(
      Array.from(list.querySelectorAll('details[open]')).map(
        (x) => (x as HTMLElement).dataset.chat!,
      ),
    );
    const top = list.scrollTop;
    try {
      action();
    } catch {
      showStatus('hlError');
      return;
    }
    render(open, manager);
    const newList = root.querySelector<HTMLElement>('.' + BASE + '__list');
    if (newList) newList.scrollTop = top;
    if (undo) {
      const banner = element('div', 'header');
      banner.append(
        t('hlRemoved'),
        button(t('hlUndo'), () => {
          try {
            undo();
            render(open, manager);
          } catch {
            banner.textContent = t('hlError');
          }
        }),
      );
      root.prepend(banner);
    }
  }
  let jumping = false;
  appendPages(list, active ? [active] : groups, ({ id, url, title, records }) => {
    const group = element('details', 'group');
    group.dataset.chat = id;
    const gone = deleted(id);
    const heading = element('summary', 'group-header');
    const caret = element('span', 'group-caret');
    caret.setAttribute('aria-hidden', 'true');
    caret.textContent = id === currentId ? '▾' : '▸';
    const name = title || t('favoritesUntitledConversation');
    const groupTitle = element('span', 'group-title');
    groupTitle.textContent = name;
    groupTitle.title = name;
    const count = element('span', 'group-count');
    count.textContent = String(records.length);
    heading.append(caret, groupTitle);
    if (gone || id === currentId) {
      const label = element('small');
      label.style.cssText = 'flex-shrink:0;font-size:11px;opacity:.8';
      label.textContent = gone ? '⚠ ' + t('hlDeleted') : t('hlCurrent');
      heading.append(label);
    }
    heading.append(count);
    const rows = element('div', 'group-body');
    group.append(heading, rows);
    group.open = !!manager || (expanded ? expanded.has(id) : id === currentId);
    caret.textContent = group.open ? '▾' : '▸';
    if (manager) {
      heading.hidden = true;
      heading.style.display = 'none';
    }
    function mountRows() {
      if (rows.childElementCount) return;
      const chatLink = element('a', 'view-btn');
      chatLink.href = url.href;
      chatLink.target = '_blank';
      chatLink.rel = 'noopener';
      chatLink.textContent = name;
      chatLink.title = name;
      const toolbar = element('div');
      toolbar.style.cssText = 'display:flex;align-items:center;gap:6px;padding:0 6px';
      if (!gone) {
        chatLink.style.cssText =
          'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
        toolbar.append(chatLink);
      }
      if (manager) {
        toolbar.className = 'gv-hl-group-name';
        if (gone) toolbar.append(name);
        toolbar.append(count);
      }

      const prompt = element('div');
      prompt.hidden = true;
      prompt.style.cssText = 'padding:8px;white-space:pre-line;overflow-wrap:anywhere';
      function ask(text: string, label: string, action: () => void) {
        prompt.hidden = false;
        const message = element('div');
        message.textContent = text;
        const cancel = button(t('textHighlightCancel'), () => {
          prompt.hidden = true;
          all.focus();
        });
        prompt.replaceChildren(message, cancel, button(label, action));
        cancel.focus();
      }
      const selected = new Set<(typeof records)[number]>();
      const boxes = new Map<(typeof records)[number], HTMLInputElement>();
      const all = element('input');
      all.type = 'checkbox';
      const select = element('label');
      select.append(all, t('hlAll'));
      const countSelected = element('span');
      const bulk = element('div');
      bulk.className = 'gv-hl-bulk';
      let copyButton: HTMLButtonElement | undefined;
      const removeButton = button(t('textHighlightDelete'), () => {
        const batch = [...selected];
        if (!batch.length) return;
        ask(
          name + '\n' + t('hlConfirmBatch').replace('{n}', String(batch.length)),
          t('textHighlightDelete'),
          () => change(() => manage(id, batch)),
        );
      });
      function update() {
        prompt.hidden = true;
        all.checked = selected.size === records.length;
        all.indeterminate = selected.size > 0 && !all.checked;
        countSelected.textContent = selected.size + ' / ' + records.length;
        removeButton.disabled = !selected.size;
        if (copyButton) copyButton.disabled = !selected.size;
        for (const [r, b] of boxes) b.checked = selected.has(r);
      }
      all.addEventListener('change', () => {
        selected.clear();
        if (all.checked) records.forEach((r) => selected.add(r));
        update();
      });
      bulk.append(select, countSelected);
      if (currentId && isPermanent(currentId) && id !== currentId) {
        copyButton = button(t('hlCopy'), () => {
          const batch = [...selected];
          if (!batch.length) return;
          void import('./index')
            .then(({ matchingMounted }) => {
              const stillHere = () =>
                extractConversationIdFromUrl(location.href) === currentId &&
                root.contains(bulk) &&
                batch.length === selected.size &&
                batch.every((r) => selected.has(r));
              if (!stillHere()) return;
              const candidates = additions(currentId, matchingMounted(batch));
              if (!candidates.length) {
                showStatus('hlNoMatch');
                return;
              }
              const title = getHighlightConversationTitle(currentId);
              ask(
                t('hlCopyConfirm')
                  .replace('{n}', String(candidates.length))
                  .replace('{total}', String(batch.length)) +
                  '\n' +
                  name +
                  ' → ' +
                  (title || t('hlCurrent')),
                t('hlCopy'),
                () => {
                  if (stillHere()) change(() => copy(id, currentId, candidates, title));
                },
              );
            })
            .catch(() => showStatus('hlError'));
        });
        bulk.append(copyButton);
      }
      bulk.append(removeButton);
      update();
      if (manager) {
        const tools = element('div');
        tools.className = 'gv-hl-tools';
        tools.append(toolbar, bulk, prompt);
        rows.append(tools);
      } else if (!gone) rows.append(toolbar);
      appendPages(rows, records, (record) => {
        const row = button(
          '',
          () => {
            if (deleted(id)) {
              editRecord();
              return;
            }
            if (jumping) return;
            jumping = true;
            const sourcePath = location.pathname;
            void (async () => {
              if (
                id !== extractConversationIdFromUrl(location.href) &&
                !(await showJumpConfirmDialog({
                  conversationTitle: name,
                  contentPreview: record.note || record.quote,
                }))
              )
                return;
              const { jumpToSavedHighlight } = await import('./index');
              // Confirming the jump closes the floating list before this import resolves.
              if (location.pathname !== sourcePath) return;
              await jumpToSavedHighlight(id, url, record);
              onJump();
            })()
              .catch(() => showStatus('highlightHistoryJumpFailed'))
              .finally(() => {
                jumping = false;
              });
          },
          'row',
        );
        row.style.width = '100%';
        row.style.textAlign = 'start';
        const swatch = element('span', 'row-star');
        swatch.textContent = '●';
        swatch.style.color = colorInk[record.color];
        swatch.setAttribute('aria-hidden', 'true');
        const body = element('span', 'row-body');
        const quote = element('span', 'row-text');
        if (record.note.trim()) quote.style.opacity = '0.66';
        quote.textContent = record.quote.trim().slice(0, 160);
        quote.title = record.quote;
        if (record.note.trim()) {
          const note = element('span', 'row-text');
          note.textContent = record.note.trim().slice(0, 160);
          note.title = record.note;
          body.append(note);
        }
        body.append(quote);
        row.append(swatch, body);
        const wrapper = element('div');
        const line = element('div');
        line.style.cssText = 'display:flex;align-items:center';
        row.style.minWidth = '0';
        row.style.flex = '1';
        const edit = button('⋯', editRecord);
        edit.title = t('textHighlightEdit');
        edit.setAttribute('aria-label', edit.title);
        edit.style.cssText = 'width:28px;flex:none;font-size:16px';
        if (manager) {
          wrapper.className = 'gv-hl-entry';
          const box = element('input');
          box.type = 'checkbox';
          box.setAttribute(
            'aria-label',
            t('hlSelect') + ' ' + (record.note || record.quote).slice(0, 80),
          );
          box.checked = selected.has(record);
          boxes.set(record, box);
          box.addEventListener('change', () => {
            if (box.checked) selected.add(record);
            else selected.delete(record);
            update();
          });
          line.append(box);
        }
        line.append(row, edit);
        wrapper.append(line);
        function editRecord() {
          const form = element('div');
          form.style.cssText = 'padding:8px;display:grid;gap:6px';
          const text = element('div');
          text.textContent = record.quote;
          text.style.cssText =
            'max-height:100px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text';
          const input = element('textarea');
          input.value = record.note;
          input.placeholder = t('textHighlightNote');
          input.setAttribute('aria-label', input.placeholder);
          input.style.cssText =
            'width:100%;border:1px solid #888;border-radius:5px;padding:4px;color:inherit;background:transparent';
          const actions = element('div');
          actions.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap';
          actions.append(
            button(t('textHighlightSave'), () => change(() => manage(id, [record], input.value))),
            button(t('textHighlightCancel'), () => {
              wrapper.replaceChildren(line);
              edit.focus();
            }),
            button(t('textHighlightDelete'), () =>
              change(
                () => manage(id, [record]),
                () => restore(id, record),
              ),
            ),
          );
          form.append(text, input, actions);
          wrapper.replaceChildren(form);
          input.focus();
        }
        return wrapper;
      });
    }
    if (group.open) mountRows();
    group.addEventListener('toggle', () => {
      caret.textContent = group.open ? '▾' : '▸';
      if (group.open) mountRows();
    });
    return group;
  });
}
