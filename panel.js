import { DEFAULT_FOLDER, directoryHandle, markdownText, noteLabel, notePage, safeFileStem, setDirectoryHandle } from './note-files.js';
import { renderMarkdown } from './markdown.js';

const $ = id => document.getElementById(id);
const defaults = {
  pins: [],
  notes: [],
  shortcutLayout: 'scroll',
  shortcuts: [
    { title: 'Яндекс Почта', url: 'https://mail.yandex.ru/', icon: '✉️' },
    { title: 'Яндекс', url: 'https://ya.ru/', icon: 'Я' },
    { title: 'Google', url: 'https://www.google.com/', icon: 'G' },
  ],
  engine: 'yandex',
  prefs: { theme: 'dark', wallpaper: 'aurora', image: '', opacity: 65 },
  sessions: [],
  markdownFolder: null,
};
const sections = {
  all: { label: 'Обзор', title: 'Все разделы', icon: 'overview' },
  tabs: { label: 'Вкладки', title: 'Вкладки', icon: 'tabs' },
  pins: { label: 'Сохранённое', title: 'Сохранённые страницы', icon: 'bookmark' },
  notes: { label: 'Заметки', title: 'Заметки', icon: 'note' },
  sessions: { label: 'Сессии', title: 'Сессии', icon: 'folder' },
};
const commandLabels = {
  tabs: 'Поиск вкладок',
  pins: 'Сохранённые страницы',
  notes: 'Создать заметку',
  all: 'Общая панель',
};
const ownURL = chrome.runtime.getURL('');
const search = $('search');
const results = $('results');
const dialog = $('dialog');
const content = $('dialog-content');

let data = { ...defaults };
let tabs = [];
let mode = 'all';
let view = '';
let rows = [];
let selected = 0;
let tabRefresh;
let toastTimer;
let ready = false;
let sourceTabId;
let sideWindowId;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function glyph(name) {
  const element = node('span', undefined, 'icon');
  element.dataset.icon = name;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

function notify(text) {
  const toast = $('toast');
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3300);
}

function attempt(action) {
  return Promise.resolve().then(action).catch(error => {
    console.error(error);
    notify('Действие не выполнено. Попробуйте ещё раз.');
  });
}

function button(label, action, { type = 'secondary-button', icon, iconOnly = false } = {}) {
  const element = node('button', undefined, type);
  element.type = 'button';
  if (icon) element.append(glyph(icon));
  if (iconOnly) {
    element.title = label;
    element.setAttribute('aria-label', label);
  } else {
    element.append(node('span', label));
  }
  element.addEventListener('click', () => attempt(action));
  return element;
}

function field(label, input) {
  const wrapper = node('label', undefined, 'field');
  wrapper.append(node('span', label), input);
  return wrapper;
}

function selectField(items, value) {
  const select = node('select');
  for (const [id, label] of items) {
    const option = node('option', label);
    option.value = id;
    select.append(option);
  }
  select.value = value;
  return select;
}

function safeWebURL(url) {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function sourceLabel(url) {
  try {
    const address = new URL(url);
    return safeWebURL(url) ? address.hostname.replace(/^www\./, '') : url;
  } catch {
    return url || '';
  }
}

function tile(name, url, customIcon, className) {
  const box = node('span', undefined, className);
  box.setAttribute('aria-hidden', 'true');
  if (customIcon) {
    box.textContent = customIcon;
    return box;
  }
  box.append(glyph(name));
  if (safeWebURL(url)) {
    const image = node('img');
    image.alt = '';
    image.src = chrome.runtime.getURL('/_favicon/') + '?pageUrl=' + encodeURIComponent(url) + '&size=32';
    image.addEventListener('error', () => image.remove(), { once: true });
    box.append(image);
  }
  return box;
}

function normalized(value) {
  return value.toLocaleLowerCase('ru').replaceAll('ё', 'е');
}

function findItems(items, query, getText) {
  if (!query) return items;
  const words = normalized(query).split(/\s+/);
  return items.map(item => {
    const text = normalized(getText(item));
    let score = 0;
    for (const word of words) {
      if (text.includes(word)) {
        score++;
        continue;
      }
      let index = 0;
      for (const letter of text) {
        if (letter === word[index]) index++;
        if (index === word.length) break;
      }
      if (index !== word.length) return null;
    }
    return { item, score };
  }).filter(Boolean).sort((a, b) => b.score - a.score).map(match => match.item);
}

async function updateData(key, change) {
  return navigator.locks.request('keyspace-storage', async () => {
    const current = await chrome.storage.local.get({ [key]: defaults[key] });
    const next = change(current[key]);
    await chrome.storage.local.set({ [key]: next });
    data[key] = next;
    return next;
  });
}

async function activate(item) {
  if (item.id !== undefined) {
    await chrome.tabs.update(item.id, { active: true });
    await chrome.windows.update(item.windowId, { focused: true });
  } else {
    const current = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    const target = current?.type === 'normal' ? current : (await chrome.windows.getAll({ windowTypes: ['normal'] }))[0];
    if (target) {
      await chrome.tabs.create({ windowId: target.id, url: item.url });
      await chrome.windows.update(target.id, { focused: true });
    } else {
      await chrome.windows.create({ url: item.url });
    }
  }
  if (view === 'popup') window.close();
}

function openSite(item) {
  return activate(tabs.find(tab => tab.url === item.url) || item);
}

function webSearch(query = search.value.trim()) {
  if (!query) return;
  const url = data.engine === 'google' ? 'https://www.google.com/search?q=' : 'https://ya.ru/search/?text=';
  return activate({ url: url + encodeURIComponent(query) });
}

function renderQuick() {
  const links = $('quick');
  links.classList.toggle('wrap', data.shortcutLayout === 'wrap');
  links.replaceChildren();
  for (const item of data.shortcuts) {
    const link = button(item.title, () => openSite(item), { type: 'quick-link' });
    const useFavicon = !item.icon || item.icon === 'auto' ||
      defaults.shortcuts.some(other => other.url === item.url && other.icon === item.icon);
    link.title = item.url;
    link.prepend(tile('globe', useFavicon ? item.url : '', useFavicon ? '' : item.icon, 'quick-icon'));
    links.append(link);
  }
  links.append(button('Настроить быстрые ссылки', () => openSettings(true), {
    type: 'quick-link add-link', icon: 'plus', iconOnly: true,
  }));
}

function initNavigation() {
  for (const [key, section] of Object.entries(sections)) {
    const control = button(section.label, () => switchMode(key), { type: 'nav-button', icon: section.icon });
    control.dataset.mode = key;
    $('nav').append(control);
  }
}

function switchMode(next, { focus = true } = {}) {
  mode = Object.hasOwn(sections, next) ? next : 'all';
  for (const control of $('nav').children) {
    if (control.dataset.mode === mode) control.setAttribute('aria-current', 'true');
    else control.removeAttribute('aria-current');
  }
  search.value = '';
  render({ reset: true });
  $('nav').querySelector('[aria-current]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (focus) search.focus({ preventScroll: true });
}

function handleLocation() {
  if (view === 'quick-note') return;
  const [hash, , fromTab] = location.hash.slice(1).split(':');
  view = hash === 'side' ? 'side' : hash ? 'popup' : 'dashboard';
  sourceTabId = fromTab ? Number(fromTab) : undefined;
  document.body.classList.toggle('compact', view !== 'dashboard');
  $('close').hidden = view !== 'popup';
  if (dialog.open) dialog.close();
  switchMode(view === 'side' ? 'pins' : hash);
}

function currentPage() {
  const tab = view === 'side'
    ? tabs.find(item => item.windowId === sideWindowId && item.active)
    : tabs.find(item => item.id === sourceTabId);
  return notePage(tab);
}

async function launchPageNote(page) {
  if (!page) return;
  const response = await chrome.runtime.sendMessage({ type: 'open-page-note', page });
  if (response?.state !== 'opened') throw Error('Could not open page note');
  if (view === 'popup') window.close();
}

function renderCurrentPageNote(linkedPages) {
  const control = $('current-page-note');
  const page = currentPage();
  control.hidden = !page;
  if (!page) return;
  const linked = linkedPages.has(page.url);
  control.lastElementChild.textContent = linked ? 'Открыть заметку к странице' : 'Заметка к этой странице';
  control.title = page.title ? page.title + '\n' + page.url : page.url;
  control.classList.toggle('has-page-note', linked);
}

function pageNoteButton(item, linkedPages) {
  const page = notePage(item);
  if (!page) return [];
  const linked = linkedPages.has(page.url);
  const control = button(linked ? 'Открыть заметку к странице' : 'Заметка к этой странице',
    () => launchPageNote(page), { type: 'icon-button page-note-action', icon: 'note', iconOnly: true });
  control.classList.toggle('has-page-note', linked);
  return [control];
}

function tabItem(tab, linkedPages) {
  const saved = data.pins.some(item => item.url === tab.url);
  const add = button(saved ? 'Страница уже сохранена' : 'Сохранить страницу', async () => {
    await updateData('pins', items => items.some(item => item.url === tab.url)
      ? items : [...items, { title: tab.title || tab.url, url: tab.url, favicon: tab.favIconUrl }]);
    notify('Страница сохранена');
  }, { type: 'icon-button', icon: saved ? 'check' : 'bookmark', iconOnly: true });
  add.disabled = saved || !safeWebURL(tab.url);
  const pin = button(tab.pinned ? 'Открепить вкладку Chrome' : 'Закрепить вкладку Chrome',
    () => chrome.tabs.update(tab.id, { pinned: !tab.pinned }),
    { type: 'icon-button', icon: tab.pinned ? 'unpin' : 'pin', iconOnly: true });
  pin.setAttribute('aria-pressed', String(Boolean(tab.pinned)));
  return {
    key: 'tab-' + tab.id,
    title: tab.title || tab.url,
    detail: sourceLabel(tab.url),
    url: tab.url,
    icon: tab.pinned ? 'pin' : 'globe',
    action: () => activate(tab),
    controls: [add, ...pageNoteButton(tab, linkedPages), pin, button('Закрыть вкладку', () => chrome.tabs.remove(tab.id), {
      type: 'icon-button danger', icon: 'close', iconOnly: true,
    })],
  };
}

function pinItem(item, linkedPages) {
  return {
    key: 'pin-' + item.url, title: item.title || item.url, detail: sourceLabel(item.url), url: item.url, icon: 'bookmark',
    action: () => openSite(item),
    controls: [...pageNoteButton(item, linkedPages), button('Убрать из сохранённых', () => updateData('pins', items => items.filter(pin => pin.url !== item.url)),
      { type: 'icon-button danger', icon: 'trash', iconOnly: true })],
  };
}

function noteItem(note) {
  const page = notePage(note.page);
  const snippet = note.body.trim().replace(/\s+/g, ' ').slice(0, 130) || 'Пустая заметка';
  return {
    key: 'note-' + note.id,
    title: noteLabel(note),
    detail: page ? sourceLabel(page.url) + ' · ' + snippet : snippet,
    icon: 'note',
    action: () => page ? launchPageNote(page) : openNote(note),
    controls: [button('Удалить заметку', () => confirmAction('Удалить заметку?', 'Файл Markdown останется в папке.',
      () => updateData('notes', items => items.filter(item => item.id !== note.id))),
    { type: 'icon-button danger', icon: 'trash', iconOnly: true })],
  };
}

function sessionItem(session) {
  const edit = button('Изменить', () => openSession(session, position), { type: 'session-edit', icon: 'note' });
  edit.title = 'Редактировать сессию';
  edit.setAttribute('aria-label', edit.title);
  const position = data.sessions.indexOf(session);
  return {
    key: 'session-' + JSON.stringify(session),
    title: session.title,
    detail: 'Вкладок: ' + session.urls.length,
    icon: 'folder',
    action: async () => {
      await chrome.windows.create({ url: session.urls.length ? session.urls : ['about:blank'] });
      if (view === 'popup') window.close();
    },
    controls: [edit, button('Удалить сессию', () => confirmAction('Удалить сессию?', session.title, () =>
      updateData('sessions', items => {
        const index = JSON.stringify(items[position]) === JSON.stringify(session) ? position : -1;
        return index === -1 ? items : items.filter((_, position) => position !== index);
      })), { type: 'icon-button danger', icon: 'trash', iconOnly: true })],
  };
}

function renderGroup(fragment, title, items, showTitle = true) {
  if (!items.length) return;
  const group = node('div', undefined, 'result-group');
  if (showTitle) group.append(node('h3', title, 'group-heading'));
  for (const item of items) {
    const row = node('div', undefined, 'result-row');
    const main = button('', item.action, { type: 'row-main' });
    main.replaceChildren();
    main.title = item.url || item.title;
    const info = node('span', undefined, 'row-info');
    info.append(node('strong', item.title || 'Без названия'));
    if (item.detail) info.append(node('small', item.detail));
    main.append(tile(item.icon, item.url, '', 'item-icon'), info);
    row.append(main);
    const controls = node('div', undefined, 'row-actions');
    if (item.controls?.length) controls.append(...item.controls);
    else {
      const enter = glyph('enter');
      enter.classList.add('row-enter');
      controls.append(enter);
    }
    row.append(controls);
    row.addEventListener('focusin', () => {
      const index = rows.findIndex(entry => entry.row === row);
      if (index >= 0) highlight(index);
    });
    group.append(row);
    rows.push({ row, key: item.key, action: item.action });
  }
  fragment.append(group);
}

function emptyState(query) {
  const element = node('div', undefined, 'empty-state');
  element.append(tile(query ? 'search' : sections[mode].icon, '', '', 'empty-icon'));
  const titles = {
    all: 'Здесь пока пусто',
    tabs: 'Нет открытых вкладок',
    pins: 'Нет сохранённых страниц',
    notes: 'Нет заметок',
    sessions: 'Нет сессий',
  };
  const tips = {
    all: 'Создайте заметку или откройте нужную вкладку.',
    tabs: 'Открытые вкладки Chrome появятся здесь.',
    pins: 'Нажмите на закладку рядом с вкладкой, чтобы сохранить её.',
    notes: 'Создайте заметку, чтобы сохранить её в Markdown.',
    sessions: 'Сохраните открытые сайты и вернитесь к ним позже.',
  };
  element.append(node('strong', query ? 'Ничего не найдено' : titles[mode]));
  element.append(node('p', query ? 'Попробуйте другой запрос.' : tips[mode]));
  if (!query && mode === 'pins') element.append(button('К вкладкам', () => switchMode('tabs')));
  return element;
}

function highlight(index, scroll = false) {
  rows[selected]?.row.classList.remove('selected');
  selected = index;
  rows[selected]?.row.classList.add('selected');
  if (scroll) rows[selected]?.row.scrollIntoView({ block: 'nearest' });
}

function render({ reset = false } = {}) {
  if (!ready) return;
  const linkedPages = new Set(data.notes.map(note => note.page?.url).filter(Boolean));
  renderCurrentPageNote(linkedPages);
  const query = search.value.trim();
  const oldRow = rows[selected];
  const oldKey = reset ? undefined : oldRow?.key;
  const focusIndex = oldRow
    ? [...oldRow.row.querySelectorAll('button')].indexOf(document.activeElement)
    : -1;
  const previousScroll = reset ? 0 : results.scrollTop;
  const fragment = document.createDocumentFragment();
  rows = [];
  $('clear-search').hidden = !search.value;
  $('section-title').textContent = sections[mode].title;
  const actions = $('section-actions');
  const actionMode = ['all', 'notes'].includes(mode) ? 'note' : mode === 'sessions' ? 'folder' : '';
  if (actions.dataset.action !== actionMode) {
    actions.replaceChildren();
    actions.dataset.action = actionMode;
    if (actionMode === 'note') {
      actions.append(button('Новая заметка', () => {
        const page = currentPage();
        return page ? launchPageNote(page) : openNote();
      }, { type: 'accent-button', icon: 'plus' }));
    }
    if (actionMode === 'folder') {
      actions.append(button('Сохранить сессию', openSession, { type: 'accent-button', icon: 'plus' }));
    }
  }
  const matchPages = items => findItems(items, query, item => (item.title || '') + ' ' + (item.url || ''));
  if (mode === 'all' || mode === 'pins') {
    renderGroup(fragment, 'Сохранённые страницы', matchPages(data.pins).map(item => pinItem(item, linkedPages)), mode === 'all');
    renderGroup(fragment, 'Закреплённые в Chrome', matchPages(tabs.filter(tab => tab.pinned)).map(tab => tabItem(tab, linkedPages)));
  }
  if (mode === 'all' || mode === 'tabs') {
    renderGroup(fragment, 'Открытые вкладки', matchPages(tabs.filter(tab => mode === 'tabs' || !tab.pinned))
      .map(tab => tabItem(tab, linkedPages)), mode === 'all');
  }
  if (mode === 'all' || mode === 'notes') {
    renderGroup(fragment, 'Заметки', findItems(data.notes, query, note =>
      [note.title, note.body, note.page?.title, note.page?.url].join(' ')).map(noteItem), mode === 'all');
  }
  if (mode === 'all' || mode === 'sessions') {
    renderGroup(fragment, 'Сессии', findItems(data.sessions, query, session => session.title + ' ' + session.urls.join(' ')).map(sessionItem), mode === 'all');
  }
  const count = $('result-count');
  count.hidden = !rows.length;
  count.textContent = rows.length;
  count.title = 'Результатов: ' + rows.length;
  if (!rows.length) fragment.append(emptyState(query));
  if (query && (mode === 'all' || mode === 'tabs')) {
    renderGroup(fragment, 'Интернет', [{
      key: 'web-search', title: 'Искать «' + query + '»', detail: data.engine === 'google' ? 'Google' : 'Яндекс',
      icon: 'search', action: () => webSearch(query),
    }]);
  }
  results.replaceChildren(fragment);
  const nextIndex = rows.findIndex(row => row.key === oldKey);
  highlight(Math.max(0, nextIndex));
  results.scrollTop = previousScroll;
  if (focusIndex >= 0 && nextIndex >= 0) {
    rows[nextIndex].row.querySelectorAll('button')[focusIndex]?.focus({ preventScroll: true });
  }
}

function clearSearch() {
  search.value = '';
  render({ reset: true });
  search.focus({ preventScroll: true });
}

function aboutDakir() {
  const logo = node('img', undefined, 'dakir-logo');
  logo.src = 'assets/logo-dark.svg';
  logo.alt = 'DAKIR';
  const links = node('div', undefined, 'dakir-links');
  for (const [label, url] of [
    ['Сайт', 'https://dakir.tech/'],
    ['Telegram', 'https://t.me/dakirtech'],
    ['Код KeySpace', 'https://github.com/Dakirchik/KeySpace']
  ]) {
    const link = node('a', label + ' ↗');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    links.append(link);
  }
  showDialog('О DAKIR', [
    logo, node('h3', 'Инженерия повседневности.'),
    node('div', 'Алексей Фомин · @Dakirchik'),
    node('p', 'KeySpace помогает держать вкладки, заметки и быстрые ссылки под рукой.'),
    links
  ], 'dakir');
}
for (const badge of document.querySelectorAll('.dakir-badge')) {
  badge.addEventListener('click', aboutDakir);
}

function showDialog(title, body, kind = '') {
  dialog.querySelector('.dialog-heading > button')?.remove();
  $('dialog-title').textContent = title;
  $('dialog-tools').replaceChildren();
  $('dialog-primary').replaceChildren();
  dialog.dataset.view = kind;
  content.replaceChildren(...body);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

function actions(...buttons) {
  const wrapper = node('div', undefined, 'dialog-actions end');
  wrapper.append(...buttons);
  return wrapper;
}

function confirmAction(title, description, confirm, label = 'Удалить') {
  showDialog(title, [
    node('p', description, 'muted'),
    actions(button('Отмена', () => dialog.close()), button(label, async () => {
      await confirm();
      dialog.close();
    }, { type: 'accent-button' })),
  ]);
}

function download(name, text, type) {
  const link = node('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

async function openSession(session = null, index = -1) {
  if (!session) tabs = await queryTabs();

  const form = node('form', undefined, 'dialog-section session-form');
  const name = node('input');
  name.required = true;
  name.placeholder = 'Например, Работа';
  name.value = session?.title || '';
  const count = node('strong');
  const feedback = node('p', '', 'feedback');
  feedback.setAttribute('role', 'status');
  const list = node('div', undefined, 'session-list');
  const draft = (session?.urls || []).map(url => ({ url, included: true }));
  const save = button('Сохранить', () => {}, { type: 'accent-button' });
  save.type = 'submit';

  function refresh() {
    const n = draft.filter(row => row.included).length;
    count.textContent = 'Выбрано ' + n + ' из ' + draft.length;
    save.disabled = n === 0;
    feedback.textContent = '';
  }
  function draw(focusIndex) {
    list.replaceChildren();
    draft.forEach((entry, i) => {
      const row = node('div', undefined, 'session-tab');
      const check = node('input');
      check.type = 'checkbox';
      check.checked = entry.included;
      check.setAttribute('aria-label', 'Включить вкладку ' + (i + 1));
      check.onchange = () => { entry.included = check.checked; refresh(); };
      const address = node('input');
      address.type = 'text';
      address.inputMode = 'url';
      address.value = entry.url;
      address.placeholder = 'https://…';
      const label = field(tabs.find(t => t.url === entry.url)?.title || 'Вкладка ' + (i + 1), address);
      label.firstChild.title = label.firstChild.textContent;
      address.oninput = () => {
        entry.url = address.value;
        check.checked = entry.included = true;
        label.firstChild.textContent = label.firstChild.title = 'Вкладка ' + (i + 1);
        refresh();
      };
      const controls = node('div', undefined, 'shortcut-actions');
      for (const [step, title, icon] of [[-1, 'Поднять', 'up'], [1, 'Опустить', 'down']]) {
        const to = i + step;
        const move = button(title, () => {
          [draft[to], draft[i]] = [draft[i], draft[to]];
          draw(to);
        }, { icon, type: 'icon-button', iconOnly: true });
        move.disabled = to < 0 || to >= draft.length;
        controls.append(move);
      }
      controls.append(button('Убрать из сессии', () => {
        draft.splice(i, 1);
        draw(Math.min(i, draft.length - 1));
      }, { icon: 'trash', type: 'icon-button danger', iconOnly: true }));
      row.append(check, label, controls);
      list.append(row);
    });
    refresh();
    if (focusIndex >= 0) list.children[focusIndex]?.querySelector('.field input').focus();
  }
  function includeAll(value) {
    for (const row of draft) row.included = value;
    draw();
  }
  function appendTabs(open) {
    const known = new Set(draft.map(row => row.url.trim()));
    for (const tab of open) {
      if (!safeWebURL(tab.url) || known.has(tab.url)) continue;
      known.add(tab.url);
      draft.push({ url: tab.url, included: true });
    }
    draw();
  }
  const tools = actions(
    button('Выбрать все', () => includeAll(true)),
    button('Снять выбор', () => includeAll(false)),
    button('Добавить адрес', () => {
      draft.push({ url: '', included: true });
      draw(draft.length - 1);
    }, { icon: 'plus' }),
  );
  if (session) tools.append(button('Добавить открытые', async () => appendTabs(await queryTabs()), { icon: 'tabs' }));
  form.append(field('Название сессии', name), node('p', 'Сохранятся только отмеченные адреса. Открытые вкладки останутся на месте.', 'muted'),
    tools, list, feedback, actions(count, button('Отмена', () => dialog.close()), save));
  form.onsubmit = async event => {
    event.preventDefault();
    const title = name.value.trim();
    if (!title) return name.focus();
    const urls = [];
    for (const [i, row] of draft.entries()) {
      if (!row.included) continue;
      const url = row.url.trim();
      if (!safeWebURL(url) || urls.includes(url)) {
        feedback.textContent = !safeWebURL(url) ? 'Укажите адрес с https:// или http://.' : 'Этот адрес уже выбран.';
        list.children[i].querySelector('.field input').focus();
        return;
      }
      urls.push(url);
    }
    if (!urls.length || save.disabled) return;
    save.disabled = true;
    try {
      await updateData('sessions', sessions => {
        if (!session) return [...sessions, { title, urls }];
        if (JSON.stringify(sessions[index]) !== JSON.stringify(session)) throw Error('stale');
        return sessions.map((item, i) => i === index ? { ...item, title, urls } : item);
      });
      if (form.isConnected) dialog.close();
      notify('Сессия сохранена');
    } catch (error) {
      feedback.textContent = error.message === 'stale' ? 'Сессия изменилась в другом окне. Откройте её заново.' : 'Не удалось сохранить сессию.';
      save.disabled = false;
    }
  };
  if (session) draw();
  else appendTabs(tabs);
  showDialog(session ? 'Редактировать сессию' : 'Сохранить сессию', [form], 'session');
  name.focus();
}

function openFolderSetup(onDone) {
  const feedback = node('p', '', 'feedback');
  const current = node('p', data.markdownFolder?.name || DEFAULT_FOLDER, 'folder-destination');
  current.prepend(glyph('folder'));
  const choose = button('Выбрать папку…', async () => {
    try {
      const handle = await window.showDirectoryPicker({ id: 'keyspace-markdown', mode: 'readwrite', startIn: 'documents' });
      const folder = { id: crypto.randomUUID(), name: handle.name };
      await setDirectoryHandle(folder.id, handle);
      await updateData('markdownFolder', () => folder);
      onDone();
    } catch (error) {
      if (error.name !== 'AbortError') feedback.textContent = 'Не удалось выбрать папку. Попробуйте другую или используйте папку загрузок.';
    }
  }, { icon: 'folder' });
  const useDefault = button('Использовать папку загрузок', async () => {
    if (data.markdownFolder?.id !== 'downloads') {
      if (data.markdownFolder) await setDirectoryHandle(null, null);
      await updateData('markdownFolder', () => ({ id: 'downloads', name: DEFAULT_FOLDER }));
    }
    onDone();
  }, { type: 'accent-button' });
  feedback.setAttribute('role', 'status');
  showDialog('Папка для заметок', [
    node('p', 'KeySpace автоматически сохраняет заметки в файлы .md. Выберите папку или оставьте папку загрузок Chrome.', 'muted'),
    current, feedback, actions(choose, useDefault),
  ]);
}

function openNote(note, source) {
  const show = () => showNote(note, source);
  if (data.markdownFolder) show();
  else openFolderSetup(show);
}

function showNote(existing, source) {
  const note = existing || { id: source?.id || crypto.randomUUID(), title: '', body: '', page: source?.page };
  const associatedPage = notePage(note.page);
  let canCreate = !existing;
  let started = Boolean(existing);
  let revision = 0;
  let saving = false;
  let closeAfterPermission = false;
  let syncTimer;
  const sheet = node('article', undefined, 'note-sheet');
  const page = node('div', undefined, 'note-page');
  const toggle = node('div', undefined, 'note-toggle');
  toggle.setAttribute('role', 'group');
  toggle.setAttribute('aria-label', 'Режим редактора');
  const title = node('input', undefined, 'note-heading');
  title.setAttribute('aria-label', 'Название заметки (необязательно)');
  title.placeholder = 'Заголовок';
  title.value = note.title;
  const previewTitle = node('h1', '', 'note-heading');
  const body = node('textarea', undefined, 'note-text');
  body.placeholder = 'Начните писать…';
  body.setAttribute('aria-label', 'Текст заметки');
  body.value = note.body;
  const preview = node('div', undefined, 'markdown-preview');
  const status = node('span', '', 'note-status');
  const footer = node('footer', undefined, 'note-footer');
  const permission = button('Разрешить доступ', async () => {
    const handle = await directoryHandle(data.markdownFolder.id);
    if (!handle) {
      showStatus('Выберите папку заново в настройках', 'error');
    } else if (await handle.requestPermission({ mode: 'readwrite' }) === 'granted') {
      if (closeAfterPermission) await saveAndClose();
      else await sync();
    }
  }, { type: 'text-button' });
  permission.hidden = true;
  status.setAttribute('role', 'status');

  function showStatus(text, state = '') {
    status.textContent = text;
    status.dataset.state = state;
  }

  function setPreview(next) {
    editButton.setAttribute('aria-pressed', String(!next));
    previewButton.setAttribute('aria-pressed', String(next));
    title.hidden = next;
    body.hidden = next;
    preview.hidden = !next;
    previewTitle.textContent = title.value.trim();
    previewTitle.hidden = !next || !previewTitle.textContent;
    if (next) renderMarkdown(preview, body.value);
  }

  async function sync() {
    clearTimeout(syncTimer);
    const currentRevision = revision;
    const response = await chrome.runtime.sendMessage({ type: 'flush-markdown', id: note.id })
      .catch(() => ({ state: 'error' }));
    const state = response?.state;
    if (currentRevision !== revision || !sheet.isConnected) return state;
    permission.hidden = state !== 'permission';
    if (state === 'permission') showStatus('Нужен доступ к папке', 'error');
    else if (state === 'saved') showStatus('Markdown сохранён', 'saved');
    else showStatus('Заметка в KeySpace · запись файла не удалась', 'error');
    return state;
  }

  function draft() {
    return { id: note.id, title: title.value, body: body.value, ...(associatedPage ? { page: associatedPage } : {}) };
  }

  function hasText() {
    return Boolean(title.value.trim() || body.value.trim());
  }

  async function persist({ autosync = true } = {}) {
    if (!started && !hasText()) return false;
    started = true;
    const currentRevision = ++revision;
    showStatus('Сохранение…');
    clearTimeout(syncTimer);
    const response = await chrome.runtime.sendMessage({ type: 'update-note', note: draft(), create: canCreate })
      .catch(() => ({ state: 'error' }));
    const updated = response?.state === 'updated';
    if (updated) canCreate = false;
    if (currentRevision === revision && sheet.isConnected) {
      if (!updated) showStatus('Заметку не удалось сохранить', 'error');
      else if (autosync) {
        showStatus('Черновик сохранён');
        syncTimer = setTimeout(sync, 2000);
      }
    }
    return updated;
  }

  function updateSaveButton() {
    save.disabled = saving || (!existing && !hasText());
  }

  async function saveAndClose() {
    if (save.disabled) return;
    saving = true;
    closeAfterPermission = false;
    title.readOnly = true;
    body.readOnly = true;
    updateSaveButton();
    try {
      if (!await persist({ autosync: false })) return;
      const state = await sync();
      if (state === 'saved' && sheet.isConnected && dialog.open) dialog.close();
      else if (state === 'permission') closeAfterPermission = true;
    } finally {
      saving = false;
      title.readOnly = false;
      body.readOnly = false;
      updateSaveButton();
    }
  }

  const editButton = button('Текст', () => {
    setPreview(false);
    body.focus({ preventScroll: true });
  }, { type: 'note-tab' });
  const previewButton = button('Просмотр', () => setPreview(true), { type: 'note-tab' });
  const save = button('Сохранить', saveAndClose, { type: 'accent-button note-save', icon: 'check' });
  save.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
  save.title = 'Сохранить заметку (Ctrl + Enter)';
  const hint = node('kbd', 'Ctrl ↵');
  hint.setAttribute('aria-hidden', 'true');
  save.append(hint);
  toggle.append(editButton, previewButton);
  const exportButton = button('Скачать Markdown', () => download(
    safeFileStem(noteLabel(draft())) + '.md', markdownText(draft()), 'text/markdown;charset=utf-8'
  ), { type: 'icon-button note-export', icon: 'download', iconOnly: true });
  const folder = node('span', undefined, 'note-folder');
  const folderName = node('span', data.markdownFolder?.name || DEFAULT_FOLDER);
  folderName.title = folderName.textContent;
  folder.append(glyph('folder'), folderName);
  const feedback = node('div', undefined, 'note-feedback');
  feedback.append(status, permission);
  footer.append(folder, feedback);
  if (associatedPage) {
    const url = new URL(associatedPage.url);
    const host = url.host.replace(/^www\./, '');
    const path = url.pathname === '/' ? '' : url.pathname;
    const caption = associatedPage.title && associatedPage.title !== host
      ? associatedPage.title + ' · ' + host
      : host + path + url.hash;
    const link = button(caption, async () => {
      const tab = (await queryTabs()).find(item => notePage(item)?.url === associatedPage.url);
      await activate(tab || associatedPage);
    }, { type: 'secondary-button note-source', icon: 'external' });
    link.title = 'Открыть ' + associatedPage.url;
    page.append(link);
  }
  page.append(title, previewTitle, body, preview);
  sheet.append(page, footer);
  for (const input of [title, body]) input.addEventListener('input', () => {
    updateSaveButton();
    void persist();
  });
  setPreview(false);
  showDialog(associatedPage ? 'Заметка к странице' : existing ? 'Заметка' : 'Новая заметка', [sheet], 'note');
  $('dialog-tools').append(toggle);
  $('dialog-primary').append(exportButton, save);
  updateSaveButton();
  body.focus({ preventScroll: true });
  if (existing) void sync();
}

function settingsSection(title, ...children) {
  const section = node('section', undefined, 'dialog-section');
  section.append(node('h3', title), ...children);
  return section;
}

function fileInput(accept) {
  const input = node('input');
  input.type = 'file';
  input.accept = accept;
  return input;
}

function compareRelease(installed, tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) throw new Error("Invalid release");
  const parts = installed.split(".").map(Number);
  for (let i=0; i<3; i++) {
    const delta = Number(match[i+1]) - parts[i];
    if (delta) return delta;
  }
  return 0;
}

function packageSettings() {
  const version = chrome.runtime.getManifest().version;
  const status = node('p', 'Для проверки нужен интернет. Ваши заметки не отправляются.', 'muted');
  status.setAttribute('role','status');
  const link = node('a', 'Скачать последнюю версию');
  link.href = 'https://github.com/Dakirchik/KeySpace/releases/latest';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.hidden = true;
  const check = button('Проверить обновления', async () => {
    check.disabled = true;
    status.textContent = 'Проверяем GitHub…';
    try {
      const r = await fetch('https://api.github.com/repos/Dakirchik/KeySpace/releases/latest',
        {credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(12000)});
      if (!r.ok) throw Error();
      const {tag_name} = await r.json();
      link.hidden = compareRelease(version,tag_name) <= 0;
      status.textContent = link.hidden ? 'Установлена актуальная версия.' : 'Доступна версия ' + tag_name;
    } catch {
      status.textContent = 'Не удалось проверить GitHub. Проверьте подключение или откройте релизы вручную.';
      link.hidden = false;
    } finally { check.disabled = false; }
  });
  const remove = button('Удалить KeySpace…', () => confirmAction('Удалить KeySpace из Chrome?',
    'Локальные данные расширения будут удалены. Сначала экспортируйте резервную копию. Сохранённые файлы Markdown останутся.',
    async () => {
      try { await chrome.management.uninstallSelf({showConfirmDialog:true}); }
      catch { /* Chrome can reject the request when the user cancels. */ }
    },'Продолжить'));
  return settingsSection('KeySpace ' + version, status, link, actions(check, remove));
}

function settingsPage(title, sections) {
  showDialog(title, sections, 'preferences');
  const back = button('К настройкам', () => openSettings(), { icon: 'back', type: 'icon-button', iconOnly: true });
  dialog.querySelector('.dialog-heading').prepend(back);
  back.focus();
}

function openSettings(focusShortcuts = false) {
  if (focusShortcuts) return settingsPage('Быстрые ссылки', [buildShortcuts()]);
  function section(label, hint, icon, action) {
    const entry = button(label, action, { type: 'settings-entry', icon });
    entry.lastChild.append(node('small', hint));
    entry.append(glyph('enter'));
    return entry;
  }
  showDialog('Настройки', [
    section('Быстрые ссылки', data.shortcutLayout === 'wrap' ? 'Перенос по строкам' : 'Прокрутка в одну строку',
      'bookmark', () => openSettings(true)),
    section('Поиск и заметки', 'Поисковая система и папка Markdown', 'search', () => {
      const engine = selectField([['yandex', 'Яндекс'], ['google', 'Google']], data.engine);
      engine.addEventListener('change', () => attempt(() => updateData('engine', () => engine.value)));
      settingsPage('Поиск и заметки', [
        settingsSection('Поиск в интернете', field('Поисковая система', engine)),
        settingsSection('Заметки', node('p', data.markdownFolder?.name || DEFAULT_FOLDER, 'muted'),
          actions(button('Изменить папку Markdown', () => openFolderSetup(() => openSettings()), { icon: 'folder' }))),
      ]);
    }),
    section('Резервная копия', 'Экспорт и импорт данных', 'download', () =>
      settingsPage('Резервная копия', [settingsSection('Данные KeySpace', actions(
        button('Экспорт', exportData, { icon: 'download' }), button('Импорт', importData, { icon: 'upload' })))])),
    section('Обновление и удаление', 'KeySpace ' + chrome.runtime.getManifest().version, 'settings', () =>
      settingsPage('Обновление и удаление', [packageSettings()])),
  ], 'settings');
  content.firstChild.focus();
}


function buildShortcuts() {
  const layout = selectField([['scroll', 'В одну строку с прокруткой'], ['wrap', 'Переносить на новую строку']], data.shortcutLayout);
  const draft = data.shortcuts.map(item => ({ ...item }));
  const list = node('div', undefined, 'shortcut-list');
  const feedback = node('p', '', 'feedback');
  feedback.setAttribute('role', 'status');
  list.addEventListener('input', () => { feedback.textContent = ''; });
  layout.addEventListener('change', () => { feedback.textContent = ''; });
  function draw(focusIndex) {
    feedback.textContent = '';
    list.replaceChildren();
    for (const [index, item] of draft.entries()) {
      const card = node('div', undefined, 'shortcut-card');
      const fields = node('div', undefined, 'shortcut-fields');
      for (const [key, label] of [['icon', 'Иконка'], ['title', 'Название'], ['url', 'Адрес']]) {
        const input = node('input');
        input.value = item[key] || '';
        input.placeholder = key === 'url' ? 'https://…' : key === 'icon' ? 'Авто' : '';
        input.addEventListener('input', () => { item[key] = input.value; });
        fields.append(field(label, input));
      }
      const controls = node('div', undefined, 'shortcut-actions');
      for (const [offset, label, icon] of [[-1, 'Поднять', 'up'], [1, 'Опустить', 'down']]) {
        const next = index + offset;
        const move = button(label, () => {
          [draft[next], draft[index]] = [draft[index], draft[next]];
          draw(next);
        }, { icon, type: 'icon-button', iconOnly: true });
        move.disabled = next < 0 || next >= draft.length;
        controls.append(move);
      }
      controls.append(button('Удалить ссылку', () => {
        draft.splice(index, 1);
        draw(Math.min(draft.length - 1, index));
      }, { icon: 'trash', type: 'icon-button danger', iconOnly: true }));
      card.append(fields, controls);
      list.append(card);
    }
    if (focusIndex >= 0) list.children[focusIndex]?.querySelector('input').focus();
  }
  draw();
  return settingsSection('Расположение', field('Если ссылки не помещаются', layout), node('h3', 'Ссылки'), list, feedback, actions(
    button('Добавить ссылку', () => { draft.push({ title: '', url: '', icon: '' }); draw(draft.length - 1); }, { icon: 'plus' }),
    button('Сохранить ссылки', async () => {
      const items = draft.map(item => ({ icon: item.icon?.trim() || '', title: item.title.trim(), url: item.url.trim() }));
      if (items.some(item => !item.title || !safeWebURL(item.url))) {
        feedback.textContent = 'Укажите название и адрес, который начинается с https:// или http://.';
        return;
      }
      await navigator.locks.request('keyspace-storage', () =>
        chrome.storage.local.set({ shortcuts: items, shortcutLayout: layout.value }));
      feedback.textContent = 'Ссылки сохранены';
    }, { type: 'accent-button' }),
  ));
}

const walls = [
  ['aurora', 'Сияние'], ['ocean', 'Океан'], ['sunset', 'Закат'], ['mono', 'Графит'], ['custom', 'Свои обои'],
];

function applyTheme() {
  const prefs = { ...defaults.prefs, ...data.prefs };
  document.documentElement.dataset.theme = prefs.theme;
  document.documentElement.dataset.wall = prefs.wallpaper;
  document.documentElement.style.setProperty('--veil', prefs.opacity / 100);
  if (validImage(prefs.image)) document.documentElement.style.setProperty('--custom-wall', 'url("' + prefs.image + '")');
  else document.documentElement.style.removeProperty('--custom-wall');
}

function validImage(image) {
  return typeof image === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(image);
}

function openAppearance() {
  const theme = selectField([['dark', 'Тёмная'], ['light', 'Светлая'], ['system', 'Системная']], data.prefs.theme);
  const range = node('input');
  range.type = 'range';
  range.min = '0';
  range.max = '95';
  range.value = data.prefs.opacity ?? defaults.prefs.opacity;
  const update = changes => updateData('prefs', prefs => ({ ...prefs, ...changes }));
  theme.addEventListener('change', () => attempt(() => update({ theme: theme.value })));
  range.addEventListener('input', () => document.documentElement.style.setProperty('--veil', Number(range.value) / 100));
  range.addEventListener('change', () => attempt(() => update({ opacity: Number(range.value) })));
  const options = node('div', undefined, 'wall-options');
  const feedback = node('p', '', 'feedback');
  const file = fileInput('image/png,image/jpeg,image/webp,image/gif');
  function selectWall(wallpaper) {
    for (const control of options.children) control.setAttribute('aria-pressed', String(control.dataset.wall === wallpaper));
  }
  for (const [id, label] of walls) {
    const control = button(label, async () => {
      if (id === 'custom' && !data.prefs.image) return file.click();
      await update({ wallpaper: id });
      selectWall(id);
    }, { type: 'wall-option' });
    const swatch = node('span', undefined, 'wall-swatch');
    swatch.dataset.preview = id;
    if (id === 'custom' && !data.prefs.image) swatch.append(glyph('image'));
    control.dataset.wall = id;
    control.prepend(swatch);
    options.append(control);
  }
  selectWall(data.prefs.wallpaper);
  file.addEventListener('change', () => {
    const image = file.files[0];
    if (!image) return;
    if (image.size > 20 * 1024 * 1024) {
      feedback.textContent = 'Выберите изображение размером до 20 МБ.';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => attempt(async () => {
      if (!validImage(reader.result)) {
        feedback.textContent = 'Выберите PNG, JPEG, WebP или GIF.';
        return;
      }
      await update({ image: reader.result, wallpaper: 'custom' });
      openAppearance();
    });
    reader.readAsDataURL(image);
  });
  showDialog('Оформление', [
    field('Цветовая тема', theme),
    settingsSection('Обои', options, field('Загрузить изображение', file), feedback,
      field('Приглушение фона', range), actions(button('Сбросить обои', async () => {
        await update({ image: '', wallpaper: 'aurora' });
        openAppearance();
      }))),
  ]);
}

function exportData() {
  const backup = Object.fromEntries(['pins', 'notes', 'shortcuts', 'shortcutLayout', 'engine', 'prefs', 'sessions'].map(key => [key, data[key]]));
  download('KeySpace-backup.json', JSON.stringify(backup, null, 2), 'application/json');
}

function importData() {
  const input = fileInput('.json,application/json');
  input.addEventListener('change', async () => {
    if (!input.files[0]) return;
    try {
      const backup = JSON.parse(await input.files[0].text());
      const page = item => item && typeof item.title === 'string' && safeWebURL(item.url);
      const note = item => item && ['id', 'title', 'body'].every(key => typeof item[key] === 'string');
      if (!Array.isArray(backup.pins) || !backup.pins.every(page) ||
          !Array.isArray(backup.shortcuts) || !backup.shortcuts.every(page) ||
          !Array.isArray(backup.notes) || !backup.notes.every(note)) throw Error('Invalid backup');
      const changes = {
        pins: backup.pins,
        notes: backup.notes.map(({ id, title, body, page }) => {
          const source = notePage(page);
          return { id, title, body, ...(source ? { page: source } : {}) };
        }),
        shortcuts: backup.shortcuts,
        shortcutLayout: backup.shortcutLayout === 'wrap' ? 'wrap' : 'scroll',
        engine: backup.engine === 'google' ? 'google' : 'yandex',
        sessions: Array.isArray(backup.sessions) ? backup.sessions.filter(item => item && typeof item.title === 'string' &&
          Array.isArray(item.urls) && item.urls.every(safeWebURL)) : [],
      };
      if (backup.prefs) {
        const prefs = backup.prefs;
        changes.prefs = {
          theme: ['dark', 'light', 'system'].includes(prefs.theme) ? prefs.theme : defaults.prefs.theme,
          wallpaper: walls.some(([id]) => prefs.wallpaper === id) ? prefs.wallpaper : defaults.prefs.wallpaper,
          image: validImage(prefs.image) ? prefs.image : '',
          opacity: Math.max(0, Math.min(95, Number(prefs.opacity) || 0)),
        };
      }
      confirmAction('Импортировать резервную копию?', 'Данные и настройки из файла заменят текущие данные KeySpace.',
        () => navigator.locks.request('keyspace-storage', () => chrome.storage.local.set(changes)), 'Импортировать');
    } catch {
      notify('Не удалось прочитать резервную копию.');
    }
  });
  input.click();
}

async function openHelp() {
  const list = node('div', undefined, 'help-list');
  const commands = await chrome.commands.getAll();
  const entries = [
    ...Object.entries(commandLabels).map(([name, label]) => [label, commands.find(command => command.name === name)?.shortcut]),
    ['Выбрать результат', '↑ / ↓'], ['Открыть результат', 'Enter'], ['Поиск в интернете', 'Ctrl + Enter'], ['Назад или закрыть', 'Esc'],
  ];
  for (const [label, key] of entries) {
    const row = node('div', undefined, 'help-row');
    row.append(node('span', label), key ? node('kbd', key) : node('small', 'Не назначено', 'muted'));
    list.append(row);
  }
  showDialog('Горячие клавиши', [list, actions(button('Настроить в Chrome',
    () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }), { icon: 'external' }))]);
}

async function queryTabs() {
  return (await chrome.tabs.query({})).filter(tab => tab.url && !tab.url.startsWith(ownURL) &&
    !['chrome://newtab/', 'chrome://new-tab-page/', 'chrome://new-tab-page-third-party/'].includes(tab.url));
}

function scheduleTabRefresh() {
  clearTimeout(tabRefresh);
  tabRefresh = setTimeout(() => attempt(async () => {
    tabs = await queryTabs();
    render();
  }), 75);
}

async function init() {
  const route = location.hash.slice(1);
  const pageNote = /^page-note:[a-f0-9]{64}$/.test(route);
  if (route === 'new-note' || pageNote) {
    view = 'quick-note';
    document.body.classList.add('quick-note');
    document.title = (pageNote ? 'Заметка к странице' : 'Новая заметка') + ' · KeySpace';
    const startingData = { prefs: defaults.prefs, markdownFolder: null };
    if (pageNote) startingData.notes = [];
    Object.assign(data, await chrome.storage.local.get(startingData));
    applyTheme();
    if (pageNote) {
      const request = await chrome.storage.session.get(route);
      const page = notePage(request[route] || history.state?.page || data.notes.find(note => note.id === route)?.page);
      if (!page) throw Error('Missing page note source');
      history.replaceState({ page }, '');
      await chrome.storage.session.remove(route);
      const existing = data.notes.find(note => note.page?.url === page.url);
      openNote(existing, { id: route, page });
    } else openNote();
    return;
  }

  initNavigation();
  [data, tabs] = await Promise.all([chrome.storage.local.get(defaults), queryTabs()]);
  if (route === 'side') sideWindowId = (await chrome.windows.getCurrent()).id;
  ready = true;
  results.setAttribute('aria-busy', 'false');
  applyTheme();
  renderQuick();
  handleLocation();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const keys = Object.keys(changes).filter(key => Object.hasOwn(defaults, key));
    for (const key of keys) data[key] = changes[key].newValue ?? defaults[key];
    if (keys.includes('prefs')) applyTheme();
    if (keys.includes('shortcuts') || keys.includes('shortcutLayout')) renderQuick();
    if (keys.some(key => ['pins', 'notes', 'sessions', 'engine'].includes(key))) render();
  });
  for (const event of [chrome.tabs.onCreated, chrome.tabs.onRemoved, chrome.tabs.onMoved, chrome.tabs.onAttached, chrome.tabs.onDetached]) {
    event.addListener(scheduleTabRefresh);
  }
  if (view === 'side') chrome.tabs.onActivated.addListener(scheduleTabRefresh);
  chrome.tabs.onUpdated.addListener((_, change) => {
    if ('title' in change || 'url' in change || 'pinned' in change) scheduleTabRefresh();
  });
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find(command => command.name === 'tabs')?.shortcut;
  if (shortcut) {
    $('search-help').replaceChildren(node('kbd', shortcut.replaceAll('+', ' + ')));
    $('search-help').hidden = false;
  }
}

$('home').addEventListener('click', () => switchMode('all'));
$('current-page-note').addEventListener('click', () => attempt(() => launchPageNote(currentPage())));
$('clear-search').addEventListener('click', clearSearch);
$('appearance').addEventListener('click', openAppearance);
$('settings').addEventListener('click', () => openSettings());
for (const id of ['help', 'footerhelp', 'search-help']) $(id).addEventListener('click', () => attempt(openHelp));
$('close').addEventListener('click', () => window.close());
$('dialog-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('keydown', event => {
  if (dialog.dataset.view !== 'note' || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
  event.preventDefault();
  $('dialog-primary').querySelector('.note-save')?.click();
});
dialog.addEventListener('close', () => {
  if (view === 'quick-note') window.close();
});
window.addEventListener('hashchange', handleLocation);
search.addEventListener('input', () => render({ reset: true }));
search.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!rows.length) return;
    event.preventDefault();
    highlight(Math.min(rows.length - 1, Math.max(0, selected + (event.key === 'ArrowDown' ? 1 : -1))), true);
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    attempt(() => webSearch());
  }
});
$('search-form').addEventListener('submit', event => {
  event.preventDefault();
  if (rows[selected]) attempt(rows[selected].action);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || dialog.open || event.isComposing) return;
  if (search.value) {
    event.preventDefault();
    clearSearch();
  } else if (view === 'popup') {
    event.preventDefault();
    window.close();
  }
});
init().catch(error => {
  console.error(error);
  if (view === 'quick-note') {
    showDialog('Не удалось открыть заметку', [node('p', 'Закройте окно и попробуйте ещё раз.', 'muted')]);
    return;
  }
  results.setAttribute('aria-busy', 'false');
  results.replaceChildren(node('p', 'Не удалось загрузить KeySpace. Обновите страницу.', 'loading'));
});
