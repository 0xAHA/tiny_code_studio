// Small DOM helpers: toasts, dialogs, context menus. No framework, no fuss.

const root = () => document.getElementById('overlay-root');

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : document.createTextNode(c));
  }
  return node;
}

let toastBox;
export function toast(message, kind = 'info', ms = 3500) {
  if (!toastBox) {
    toastBox = el('div', { class: 'toasts' });
    root().append(toastBox);
  }
  const t = el('div', { class: `toast ${kind}`, text: message, onclick: () => t.remove() });
  toastBox.append(t);
  if (ms) setTimeout(() => t.remove(), ms);
  return t;
}

/**
 * Modal dialog. buttons: [{label, value, kind}] - resolves with the clicked value,
 * or null on Escape/backdrop. With `input`, resolves with the text (or null).
 */
export function dialog({ title, message, mono = false, input, select, buttons }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    let field;
    const done = (value) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      prevFocus?.focus?.();
      resolve(value);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        done(null);
      } else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        const primary = buttons.find((b) => b.kind === 'primary' || b.kind === 'danger') || buttons[0];
        done(field ? (primary.value === null ? null : field.value) : primary.value);
      }
    };
    const box = el('div', { class: 'dialog', role: 'dialog' },
      title && el('h3', { text: title }),
      message && el('div', { class: `msg${mono ? ' mono' : ''}`, text: message }),
    );
    if (input !== undefined) {
      field = el('input', { type: 'text', value: input, spellcheck: 'false' });
      box.append(field);
    }
    box.append(el('div', { class: 'buttons' },
      buttons.map((b) => el('button', {
        class: b.kind || '',
        text: b.label,
        onclick: () => done(field && b.value !== null ? field.value : b.value),
      })),
    ));
    const backdrop = el('div', { class: 'backdrop', onmousedown: (e) => e.target === backdrop && done(null) }, box);
    root().append(backdrop);
    document.addEventListener('keydown', onKey, true);
    if (field) {
      field.focus();
      if (select) field.setSelectionRange(select[0], select[1]);
      else field.select();
    } else {
      box.querySelector('.buttons button.primary, .buttons button.danger, .buttons button')?.focus();
    }
  });
}

export const confirm = (title, message, okLabel = 'OK', kind = 'primary') =>
  dialog({ title, message, buttons: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, kind }] })
    .then((v) => v === true);

export const prompt = (title, value = '', select) =>
  dialog({ title, input: value, select, buttons: [{ label: 'Cancel', value: null }, { label: 'OK', value: true, kind: 'primary' }] });

let openMenu;
export function contextMenu(x, y, items) {
  openMenu?.();
  const menu = el('div', { class: 'ctxmenu', role: 'menu' });
  for (const it of items) {
    if (it === '-') {
      menu.append(el('hr'));
      continue;
    }
    if (!it || it.hidden) continue;
    menu.append(el('button', {
      onclick: () => {
        close();
        it.run();
      },
    }, el('span', { text: it.label }), it.kb && el('span', { class: 'kb', text: it.kb })));
  }
  const close = () => {
    menu.remove();
    window.removeEventListener('mousedown', outside, true);
    window.removeEventListener('blur', close);
    openMenu = null;
  };
  const outside = (e) => !menu.contains(e.target) && close();
  root().append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 4)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 4)}px`;
  setTimeout(() => {
    window.addEventListener('mousedown', outside, true);
    window.addEventListener('blur', close);
  });
  openMenu = close;
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

const ICONS = {
  yaml: ['codicon-file-code', 'ic-yaml'], yml: ['codicon-file-code', 'ic-yaml'],
  json: ['codicon-json', 'ic-json'], py: ['codicon-file-code', 'ic-py'],
  js: ['codicon-file-code', 'ic-js'], mjs: ['codicon-file-code', 'ic-js'], ts: ['codicon-file-code', 'ic-js'],
  css: ['codicon-file-code', 'ic-css'], html: ['codicon-file-code', 'ic-html'],
  md: ['codicon-markdown', 'ic-md'], sh: ['codicon-terminal', 'ic-sh'],
  png: ['codicon-file-media', 'ic-img'], jpg: ['codicon-file-media', 'ic-img'], jpeg: ['codicon-file-media', 'ic-img'],
  gif: ['codicon-file-media', 'ic-img'], svg: ['codicon-file-media', 'ic-img'], webp: ['codicon-file-media', 'ic-img'],
  ico: ['codicon-file-media', 'ic-img'], db: ['codicon-database', 'ic-db'], log: ['codicon-output', 'ic-log'],
  zip: ['codicon-file-zip', ''], gz: ['codicon-file-zip', ''], tar: ['codicon-file-zip', ''],
};

export function fileIcon(name, isDir = false, open = false) {
  if (isDir) return `codicon ${open ? 'codicon-folder-opened' : 'codicon-folder'} ic-dir`;
  if (name === 'secrets.yaml') return 'codicon codicon-key ic-secret';
  if (/\.log(\.\d+)?$/.test(name)) return 'codicon codicon-output ic-log';
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const [icon, cls] = ICONS[ext] || ['codicon-file', ''];
  return `codicon ${icon} ${cls}`;
}
