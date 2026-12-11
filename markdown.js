function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function inline(target, text) {
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|\[[^\]\n]+\]\([^\s)]+\))/g;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    target.append(text.slice(start, match.index));
    if (token.startsWith('[')) {
      const end = token.lastIndexOf('](');
      const label = token.slice(1, end);
      const address = token.slice(end + 2, -1);
      let url;
      try { url = new URL(address); } catch { /* Relative links are displayed as text. */ }
      if (url && ['https:', 'http:', 'mailto:'].includes(url.protocol)) {
        const link = element('a', label);
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        target.append(link);
      } else {
        target.append(label);
      }
    } else {
      const strong = token.startsWith('**') || token.startsWith('__');
      const width = strong ? 2 : 1;
      target.append(element(strong ? 'strong' : token[0] === '`' ? 'code' : 'em', token.slice(width, -width)));
    }
    start = match.index + token.length;
  }
  target.append(text.slice(start));
}

export function renderMarkdown(target, markdown) {
  target.replaceChildren();
  if (!markdown.trim()) {
    const empty = element('p', 'Здесь появится текст заметки.');
    empty.className = 'muted';
    target.append(empty);
    return;
  }
  let container;
  let code;
  const flushCode = () => {
    const block = element('pre');
    block.append(element('code', code.join('\n')));
    target.append(block);
    code = null;
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      if (code) flushCode();
      else code = [];
      container = null;
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    if (!line.trim()) {
      container = null;
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const title = element('h' + heading[1].length);
      inline(title, heading[2]);
      target.append(title);
      container = null;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      target.append(element('hr'));
      container = null;
      continue;
    }
    const item = /^\s*([-*+]|\d+\.)\s+(.+)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    const block = item ? (item[1].endsWith('.') ? 'ol' : 'ul') : quote ? 'blockquote' : 'p';
    if (container?.localName !== block) {
      container = element(block);
      if (block === 'ol') container.start = parseInt(item[1], 10);
      target.append(container);
    }
    if (item) {
      const entry = element('li');
      const task = /^\[([ xX])\]\s+(.+)$/.exec(item[2]);
      if (task) {
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.disabled = true;
        checkbox.checked = task[1].toLowerCase() === 'x';
        entry.className = 'markdown-task';
        entry.append(checkbox);
      }
      inline(entry, task?.[2] ?? item[2]);
      container.append(entry);
    } else {
      if (container.textContent) container.append(element('br'));
      inline(container, quote?.[1] ?? line);
    }
  }
  if (code) flushCode();
}
