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

/** Phones and tablets: no mouse, so no drag-selecting and usually no clipboard reading. */
export const isTouch = () => matchMedia('(pointer: coarse)').matches;

/**
 * Modal dialog. buttons: [{label, value, kind}] - resolves with the clicked value,
 * or null on Escape/backdrop. With `input` (one line) or `area` ({value, readonly,
 * placeholder}: a text box), resolves with the text, or with pick(field) if given.
 */
export function dialog({ title, message, mono = false, input, select, area, pick, buttons }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    let field;
    const value = () => (pick ? pick(field) : field.value);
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
        if (e.target === field && area && !(e.ctrlKey || e.metaKey)) return; // a new line
        e.preventDefault();
        e.stopPropagation();
        const primary = buttons.find((b) => b.kind === 'primary' || b.kind === 'danger') || buttons[0];
        done(field ? (primary.value === null ? null : value()) : primary.value);
      }
    };
    const box = el('div', { class: area ? 'dialog wide' : 'dialog', role: 'dialog' },
      title && el('h3', { text: title }),
      message && el('div', { class: `msg${mono ? ' mono' : ''}`, text: message }),
    );
    if (area) {
      field = el('textarea', {
        spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
        readonly: !!area.readonly, placeholder: area.placeholder,
      });
      field.value = area.value || '';
      box.append(field);
    } else if (input !== undefined) {
      field = el('input', { type: 'text', value: input, spellcheck: 'false' });
      box.append(field);
    }
    box.append(el('div', { class: 'buttons' },
      buttons.map((b) => el('button', {
        class: b.kind || '',
        text: b.label,
        onclick: () => done(field && b.value !== null ? value() : b.value),
      })),
    ));
    const backdrop = el('div', { class: 'backdrop', onmousedown: (e) => e.target === backdrop && done(null) }, box);
    root().append(backdrop);
    document.addEventListener('keydown', onKey, true);
    if (area?.readonly) {
      field.scrollTop = field.scrollHeight; // newest output first in view
      box.querySelector('.buttons button.primary')?.focus(); // and the phone keyboard goes away
    } else if (area) {
      field.focus();
    } else if (field) {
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

let openMenu = null;
export const closeMenu = () => openMenu?.();

const flag = (v) => (typeof v === 'function' ? v() : v);

/**
 * Popup menu at (x, y). items: {label, kb, run, hidden, enabled, checked} | {header} | '-'
 * (hidden/enabled/checked may be functions). Mouse, touch and keyboard (arrows,
 * Enter, Escape). The menu never takes focus, so the editor keeps its selection.
 * opts: onClose(), onArrow(dir) for ←/→, ignore (element whose clicks don't close it).
 */
export function contextMenu(x, y, items, opts = {}) {
  closeMenu();
  const menu = el('div', { class: `ctxmenu ${opts.className || ''}`, role: 'menu' });
  const shown = items.filter((it) => it && (it === '-' || !flag(it.hidden)));
  const checks = shown.some((it) => it.checked !== undefined);
  const buttons = [];
  for (const it of shown) {
    if (it === '-') {
      if (menu.lastChild && menu.lastChild.tagName !== 'HR') menu.append(el('hr'));
      continue;
    }
    if (it.header) {
      if (menu.lastChild?.tagName === 'HR') menu.lastChild.remove();
      menu.append(el('div', { class: 'menu-header', text: it.header }));
      continue;
    }
    const checked = flag(it.checked);
    const b = el('button', {
      role: checks ? 'menuitemcheckbox' : 'menuitem',
      'aria-checked': checks ? String(!!checked) : undefined,
      disabled: it.enabled !== undefined && !flag(it.enabled),
      onclick: () => {
        close();
        it.run();
      },
    },
    checks && el('span', { class: `check codicon ${checked ? 'codicon-check' : ''}` }),
    el('span', { class: 'label', text: it.label }),
    it.kb && el('span', { class: 'kb', text: it.kb }));
    if (!b.disabled) {
      const i = buttons.push(b) - 1;
      b.addEventListener('pointermove', () => setActive(i));
    }
    menu.append(b);
  }
  if (menu.lastChild?.tagName === 'HR') menu.lastChild.remove();

  let active = -1;
  function setActive(i) {
    buttons[active]?.classList.remove('active');
    active = i;
    buttons[active]?.classList.add('active');
    buttons[active]?.scrollIntoView({ block: 'nearest' });
  }
  const step = (d) => buttons.length && setActive((active + d + buttons.length) % buttons.length);
  const keys = (e) => {
    const k = e.key;
    if (k === 'ArrowDown') step(1);
    else if (k === 'ArrowUp') step(active < 0 ? 0 : -1);
    else if (k === 'Home') setActive(0);
    else if (k === 'End') setActive(buttons.length - 1);
    else if (k === 'Enter' || k === ' ') buttons[active]?.click();
    else if (k === 'Escape') close();
    else if ((k === 'ArrowLeft' || k === 'ArrowRight') && opts.onArrow) opts.onArrow(k === 'ArrowLeft' ? -1 : 1);
    else if (k === 'Tab') close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const outside = (e) => !menu.contains(e.target) && !opts.ignore?.contains(e.target) && close();
  const close = () => {
    if (openMenu !== close) return;
    openMenu = null;
    menu.remove();
    window.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('keydown', keys, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    opts.onClose?.();
  };
  menu.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus where it was
  root().append(menu);
  // Too tall for the space below? Scroll inside it rather than sliding up over its anchor.
  const below = innerHeight - y - 6;
  if (menu.offsetHeight > below && below >= 180) menu.style.maxHeight = `${below}px`;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  openMenu = close;
  window.addEventListener('keydown', keys, true);
  setTimeout(() => {
    if (openMenu !== close) return;
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
  });
  return { close, step };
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

/**
 * Copy text to the clipboard. Inside Home Assistant the app lives in an iframe where the
 * async clipboard API is often blocked, so fall back to the old execCommand route.
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const prev = document.activeElement;
    const ta = el('textarea', { style: 'position:fixed;top:0;left:0;opacity:0', readonly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    prev?.focus?.();
    return ok;
  }
}

/**
 * Text to copy, in a plain text box: a phone's own long-press selection works there, unlike in
 * the terminal. Copy takes the selection, or everything when nothing is selected.
 */
export async function copySheet(title, text) {
  const picked = await dialog({
    title,
    message: isTouch() ? 'Long-press to select, then Copy. With nothing selected, Copy takes it all.' : null,
    area: { value: text, readonly: true },
    pick: (f) => f.value.slice(f.selectionStart, f.selectionEnd) || f.value,
    buttons: [{ label: 'Close', value: null }, { label: 'Copy', value: true, kind: 'primary' }],
  });
  if (picked === null) return;
  if (await copyText(picked)) toast('Copied');
  else toast('The browser blocked copying here. Long-press the text and choose Copy instead.', 'warn', 6000);
}

/** Asks for the text in a normal text box, where long-press, Paste always works. */
export const pasteSheet = (title) => dialog({
  title,
  area: { placeholder: isTouch() ? 'Long-press here and choose Paste' : 'Paste here (Ctrl+V)' },
  buttons: [{ label: 'Cancel', value: null }, { label: 'Paste', value: true, kind: 'primary' }],
});

/**
 * Clipboard text, or null. Desktop browsers hand it over (maybe after asking); phones and
 * the HA app usually refuse, or hang on a prompt nobody sees, so they get pasteSheet
 * straight away (opened inside the tap, so the keyboard can come up).
 */
export async function readClipboard(title = 'Paste') {
  if (!isTouch() && navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText();
    } catch {
      // refused: ask instead
    }
  }
  return pasteSheet(title);
}
