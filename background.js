import { DOWNLOAD_PATH, directoryHandle, markdownText, noteLabel, notePage, safeFileStem } from './note-files.js';

let popupQueue = Promise.resolve();
const pending = new Map();
const access = { mode: 'readwrite' };

function launch(mode, { tabId, page } = {}) {
  popupQueue = popupQueue.catch(console.error).then(async () => {
    const panel = chrome.runtime.getURL('panel.html');
    const quickNote = mode === 'new-note' || mode === 'page-note';
    const route = page ? 'page-note:' + await hash(page.url) : mode;
    const target = panel + '#' + route;
    const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
    const existing = windows.flatMap(window => window.tabs || []).find(tab => {
      const tabURL = tab.pendingUrl || tab.url || '';
      if (quickNote) return tabURL === target;
      return tabURL.startsWith(panel + '#') && tabURL !== panel + '#new-note' && !tabURL.startsWith(panel + '#page-note:');
    });
    if (quickNote) {
      if (existing) {
        await chrome.windows.update(existing.windowId, { focused: true, state: 'maximized' });
      } else {
        if (page) await chrome.storage.session.set({ [route]: page });
        try {
          await chrome.windows.create({ url: target, type: 'popup', focused: true, state: 'maximized' });
        } catch (error) {
          if (page) await chrome.storage.session.remove(route);
          throw error;
        }
      }
      return;
    }
    const url = target + ':' + Date.now() + (Number.isInteger(tabId) && tabId >= 0 ? ':' + tabId : '');
    if (existing) {
      await chrome.tabs.update(existing.id, { url, active: true });
      await chrome.windows.update(existing.windowId, { focused: true });
      return;
    }
    const window = await chrome.windows.getLastFocused();
    const width = 740;
    const height = 580;
    await chrome.windows.create({
      url, type: 'popup', width, height,
      left: Math.max(0, Math.round((window.left || 0) + ((window.width || 1000) - width) / 2)),
      top: Math.max(0, Math.round((window.top || 0) + ((window.height || 800) - height) / 2)),
    });
  });
  return popupQueue;
}

function scheduleMarkdown(id) {
  clearTimeout(pending.get(id));
  pending.set(id, setTimeout(() => flushMarkdown(id).catch(console.error), 2400));
}

function updateNote(note, create) {
  return navigator.locks.request('keyspace-storage', async () => {
    const { notes } = await chrome.storage.local.get({ notes: [] });
    const index = notes.findIndex(item => item.id === note.id);
    if (index < 0 && !create) return { state: 'missing' };
    if (index < 0) notes.unshift(note);
    else notes[index] = { ...notes[index], ...note };
    await chrome.storage.local.set({ notes });
    scheduleMarkdown(note.id);
    return { state: 'updated' };
  });
}

async function hash(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function toDownloads(filename, text) {
  const id = await chrome.downloads.download({
    url: 'data:text/markdown;charset=utf-8,' + encodeURIComponent(text.toWellFormed()),
    filename: DOWNLOAD_PATH + filename,
    conflictAction: 'overwrite',
    saveAs: false,
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish('timeout'), 15000);
    function finish(state) {
      clearTimeout(timeout);
      chrome.downloads.onChanged.removeListener(onChange);
      if (state === 'complete') resolve();
      else reject(Error('Markdown download ' + state));
    }
    function onChange(delta) {
      if (delta.id !== id) return;
      if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') finish(delta.state.current);
    }
    chrome.downloads.onChanged.addListener(onChange);
    chrome.downloads.search({ id }).then(([download]) => {
      if (download && download.state !== 'in_progress') finish(download.state);
    }, () => finish('failed'));
  });
}

async function toDirectory(directory, filename, text) {
  const file = await directory.getFileHandle(filename, { create: true });
  const writer = await file.createWritable();
  try {
    await writer.write(text);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

function flushMarkdown(id) {
  clearTimeout(pending.get(id));
  pending.delete(id);
  const key = 'markdown-file:' + id;
  return navigator.locks.request(key, async () => {
    const stored = await chrome.storage.local.get({ notes: [], markdownFolder: null, [key]: null });
    const note = stored.notes.find(item => item.id === id);
    if (!note || !stored.markdownFolder) return { state: 'missing' };
    const folderId = stored.markdownFolder.id;
    const text = markdownText(note);
    const checksum = await hash(text);
    const prior = stored[key];
    if (prior?.checksum === checksum && prior.folderId === folderId) return { state: 'saved' };
    const filename = prior?.filename || safeFileStem(noteLabel(note)) + ' - ' + (await hash(id)).slice(0, 12) + '.md';
    if (folderId === 'downloads') {
      await toDownloads(filename, text);
    } else {
      const directory = await directoryHandle(folderId);
      if (await directory?.queryPermission(access) !== 'granted') return { state: 'permission' };
      await toDirectory(directory, filename, text);
    }
    await chrome.storage.local.set({ [key]: { filename, checksum, folderId } });
    return { state: 'saved' };
  });
}

chrome.commands.onCommand.addListener((command, tab) => {
  const page = command === 'notes' ? notePage(tab) : null;
  const mode = command === 'notes' ? (page ? 'page-note' : 'new-note') : command;
  launch(mode, { tabId: tab?.id, page }).catch(console.error);
});
chrome.action.onClicked.addListener(tab => launch('all', { tabId: tab?.id }).catch(console.error));
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  let operation;
  if (message?.type === 'update-note' && ['id', 'title', 'body'].every(key => typeof message.note?.[key] === 'string')) {
    const { id, title, body } = message.note;
    const page = notePage(message.note.page);
    operation = updateNote({ id, title, body, ...(page ? { page } : {}) }, message.create === true);
  } else if (message?.type === 'flush-markdown' && typeof message.id === 'string') {
    operation = flushMarkdown(message.id);
  } else if (message?.type === 'open-page-note') {
    const page = notePage(message.page);
    if (page) operation = launch('page-note', { page }).then(() => ({ state: 'opened' }));
  }
  if (!operation) return;
  operation.then(reply, error => {
    console.error(error);
    reply({ state: 'error' });
  });
  return true;
});
