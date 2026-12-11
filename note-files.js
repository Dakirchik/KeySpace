export const DEFAULT_FOLDER = 'Загрузки / KeySpace / Markdown';
export const DOWNLOAD_PATH = 'KeySpace/Markdown/';

export function notePage(page) {
  if (typeof page?.url !== 'string') return null;
  try {
    const url = new URL(page.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.username = '';
    url.password = '';
    if (!/^#!?\//.test(url.hash)) url.hash = '';
    return { url: url.href, title: typeof page.title === 'string' ? page.title.trim() : '' };
  } catch {
    return null;
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('keyspace-files', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('directories');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function directoryHandle(id) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction('directories').objectStore('directories').get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

export async function setDirectoryHandle(id, handle) {
  const database = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('directories', 'readwrite');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
      const store = transaction.objectStore('directories');
      store.clear();
      if (handle) store.put(handle, id);
    });
  } finally {
    database.close();
  }
}

export function markdownText(note) {
  const title = note.title.trim().replace(/\s+/g, ' ');
  const page = notePage(note.page);
  const source = page ? 'Страница: <' + page.url.replaceAll('<', '%3C').replaceAll('>', '%3E') + '>\n\n' : '';
  return (title ? '# ' + title + '\n\n' : '') + source + note.body + '\n';
}

export function noteLabel(note) {
  const firstLine = note.body.trim().split(/\r?\n/, 1)[0].replace(/^#{1,6}\s+/, '');
  return note.title.trim() || firstLine || note.page?.title || 'Без названия';
}

export function safeFileStem(value) {
  const stem = [...value.normalize().replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim()]
    .slice(0, 76).join('').replace(/^[. ]+|[. ]+$/g, '').replace(/\s+/g, ' ') || 'Заметка';
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])([.]|$)/i.test(stem) ? '_' + stem : stem;
}
