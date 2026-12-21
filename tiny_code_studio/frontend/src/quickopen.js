// Ctrl+P: fuzzy file finder. ">" runs a command, ":" jumps to a line.
import { api, basename, dirname } from './api.js';
import { el, toast } from './ui.js';

let cache = { at: 0, files: [] };

async function fileList() {
  if (Date.now() - cache.at < 30000) return cache.files;
  const res = await api.files();
  cache = { at: Date.now(), files: res.files };
  return res.files;
}

export const invalidateFileList = () => {
  cache.at = 0;
};

/** Subsequence match with bonuses for contiguous runs and basename hits. Returns null if no match. */
function score(query, path) {
  const name = basename(path).toLowerCase();
  const full = path.toLowerCase();
  const tryOn = (hay, offset) => {
    let qi = 0;
    let s = 0;
    let run = 0;
    const hits = [];
    for (let i = 0; i < hay.length && qi < query.length; i++) {
      if (hay[i] === query[qi]) {
        run++;
        s += 1 + run * 2 + (i === 0 || '/_-. '.includes(hay[i - 1]) ? 4 : 0);
        hits.push(i + offset);
        qi++;
      } else {
        run = 0;
      }
    }
    return qi === query.length ? { s, hits } : null;
  };
  const onName = tryOn(name, full.length - name.length);
  if (onName) return { s: onName.s + 25 - Math.min(20, full.length / 8), hits: onName.hits };
  const onFull = tryOn(full, 0);
  return onFull ? { s: onFull.s - full.length / 10, hits: onFull.hits } : null;
}

function highlight(text, hits, offset) {
  const set = new Set(hits.map((h) => h - offset));
  const out = [];
  let buf = '';
  let bold = false;
  for (let i = 0; i < text.length; i++) {
    const b = set.has(i);
    if (b !== bold) {
      if (buf) out.push(bold ? el('b', { text: buf }) : buf);
      buf = '';
      bold = b;
    }
    buf += text[i];
  }
  if (buf) out.push(bold ? el('b', { text: buf }) : buf);
  return out;
}

export function quickOpen({ open, commands = [], gotoLine, initial = '' }) {
  const root = document.getElementById('overlay-root');
  const prevFocus = document.activeElement;
  const input = el('input', { type: 'text', placeholder: 'Search files by name  ( > for commands, : for line )', spellcheck: 'false', value: initial });
  const list = el('div', { class: 'qo-list' });
  const box = el('div', { class: 'quickopen' }, input, list);
  const backdrop = el('div', { class: 'backdrop', onmousedown: (e) => e.target === backdrop && close() }, box);
  let items = [];
  let active = 0;
  let files = [];
  let loaded = false;
  let pendingEnter = false; // Enter pressed before the file index arrived

  const close = (restore = true) => {
    backdrop.remove();
    if (restore) prevFocus?.focus?.();
  };
  const choose = (i = active) => {
    const it = items[i];
    const q = input.value;
    close(false);
    if (q.startsWith(':')) gotoLine(parseInt(q.slice(1), 10));
    else if (it?.cmd) it.cmd.run();
    else if (it) open(it.path);
  };

  const render = () => {
    const q = input.value;
    if (q.startsWith('>')) {
      const needle = q.slice(1).trim().toLowerCase();
      items = commands
        .map((cmd) => ({ cmd, m: needle ? score(needle, cmd.label.toLowerCase()) : { s: 0, hits: [] } }))
        .filter((x) => x.m && !x.cmd.hidden?.())
        .sort((a, b) => b.m.s - a.m.s);
      active = Math.min(active, Math.max(0, items.length - 1));
      list.replaceChildren(...(items.length ? items.map((it, i) => el('div', {
        class: `qo-item${i === active ? ' active' : ''}`,
        onmousedown: (e) => {
          e.preventDefault();
          choose(i);
        },
      }, el('span', { text: it.cmd.label }), it.cmd.kb && el('span', { class: 'dir', text: it.cmd.kb }))) : [el('div', { class: 'qo-empty', text: 'No matching commands' })]));
      list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (q.startsWith(':')) {
      list.replaceChildren(el('div', { class: 'qo-empty', text: `Go to line ${q.slice(1) || '…'}` }));
      items = [];
      return;
    }
    const needle = q.toLowerCase().replace(/\s+/g, '');
    items = needle
      ? files.map((p) => ({ path: p, m: score(needle, p) })).filter((x) => x.m).sort((a, b) => b.m.s - a.m.s).slice(0, 60)
      : files.slice(0, 60).map((p) => ({ path: p, m: { hits: [] } }));
    active = Math.min(active, Math.max(0, items.length - 1));
    if (!items.length) {
      list.replaceChildren(el('div', { class: 'qo-empty', text: files.length ? 'No matching files' : 'Loading…' }));
      return;
    }
    list.replaceChildren(...items.map((it, i) => {
      const name = basename(it.path);
      const dir = dirname(it.path);
      const nameOffset = it.path.length - name.length;
      return el('div', {
        class: `qo-item${i === active ? ' active' : ''}`,
        onmousedown: (e) => {
          e.preventDefault();
          choose(i);
        },
      },
      el('span', {}, highlight(name, it.m.hits, nameOffset)),
      el('span', { class: 'dir' }, highlight(dir, it.m.hits, 0)));
    }));
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  };

  input.addEventListener('input', () => {
    active = 0;
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') active = Math.min(items.length - 1, active + 1);
    else if (e.key === 'ArrowUp') active = Math.max(0, active - 1);
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (!loaded && !/^[>:]/.test(input.value)) pendingEnter = true;
      else choose();
      return;
    }
    else if (e.key === 'Escape') return close();
    else return;
    e.preventDefault();
    render();
  });

  root.append(backdrop);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  render();
  fileList().then((f) => {
    files = f;
    loaded = true;
    render();
    if (pendingEnter && backdrop.isConnected) choose();
  }).catch((err) => toast(`Couldn't index files: ${err.message}`, 'error'));
}
