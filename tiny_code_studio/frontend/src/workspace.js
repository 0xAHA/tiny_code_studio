// Tabs, models, saving, and a cheap "watcher" that polls only the files you have open.
import { api, basename, dirname, extname } from './api.js';
import { hintUnknownEntities } from './ha.js';
import { languageFor, monaco } from './monaco.js';
import { contextMenu, debounce, dialog, el, fileIcon, toast } from './ui.js';
import { clearLint, lintYaml } from './yamllint.js';

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp']);
const TABS_KEY = 'tcs.tabs';
const RECENT_KEY = 'tcs.recent';
const POLL_MS = 4000;

const uriFor = (path) => monaco.Uri.from({ scheme: 'file', path: `/${path}` });

export class Workspace {
  constructor(editor, hooks = {}) {
    this.editor = editor;
    this.hooks = hooks; // onActive(tab), onChange(tab), reveal(path)
    this.tabs = [];
    this.pending = new Map(); // path -> in-flight load
    this.active = null;
    this.tabsEl = document.getElementById('tabs');
    this.imageView = document.getElementById('image-view');
    this.editorEl = document.getElementById('editor');
    this.welcome = document.getElementById('welcome');
    this.restoring = false;
    window.addEventListener('beforeunload', (e) => {
      if (this.tabs.some((t) => this.isDirty(t))) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    setInterval(() => this.poll(), POLL_MS);
    document.addEventListener('visibilitychange', () => !document.hidden && this.poll());
  }

  find(path) {
    return this.tabs.find((t) => t.path === path);
  }

  isDirty(tab) {
    return tab?.kind === 'text' && tab.model.getAlternativeVersionId() !== tab.savedAlt;
  }

  // ------------------------------------------------------------ open / close

  async open(path, { pin = false, line, col, len, focus = true } = {}) {
    // Double-clicks fire several opens before the first load returns: share one load.
    if (!this.find(path) && this.pending.has(path)) await this.pending.get(path);
    let tab = this.find(path);
    if (tab) {
      if (pin) tab.preview = false;
    } else {
      const loading = this.create(path, pin);
      this.pending.set(path, loading);
      try {
        tab = await loading;
      } finally {
        this.pending.delete(path);
      }
      if (!tab) return null;
    }
    this.activate(tab, focus);
    if (line && tab.kind === 'text') {
      const c = col || 1;
      const sel = new monaco.Selection(line, c, line, c + (len || 0));
      this.editor.setSelection(sel);
      this.editor.revealRangeInCenterIfOutsideViewport(sel);
    }
    return tab;
  }

  async create(path, pin) {
    const tab = IMAGE_EXTS.has(extname(path)) ? { path, kind: 'image' } : await this.load(path);
    if (!tab) return null;
    tab.preview = !pin;
    const old = this.tabs.find((t) => t.preview && !this.isDirty(t));
    if (tab.preview && old) {
      this.tabs.splice(this.tabs.indexOf(old), 1, tab);
      this.dispose(old);
    } else {
      const at = this.active ? this.tabs.indexOf(this.active) + 1 : this.tabs.length;
      this.tabs.splice(at, 0, tab);
    }
    this.remember(path);
    return tab;
  }

  async load(path) {
    let data;
    try {
      data = await api.read(path);
    } catch (err) {
      if (err.status === 415) {
        const go = await dialog({
          title: basename(path),
          message: `${err.message} - can't edit this one here.`,
          buttons: [{ label: 'Close', value: false }, { label: 'Download', value: true, kind: 'primary' }],
        });
        if (go) window.open(api.rawUrl(path, true), '_blank');
      } else {
        toast(`Couldn't open ${basename(path)}: ${err.message}`, 'error', 6000);
      }
      return null;
    }
    const uri = uriFor(path);
    monaco.editor.getModel(uri)?.dispose();
    const model = monaco.editor.createModel(data.content, languageFor(path, data.content), uri);
    const tab = { path, kind: 'text', model, mtime: data.mtime, savedAlt: model.getAlternativeVersionId(), conflict: false };
    this.watchModel(tab);
    return tab;
  }

  watchModel(tab) {
    const analyse = debounce(() => {
      if (tab.model.isDisposed()) return;
      if (tab.model.getLanguageId() === 'yaml') lintYaml(tab.model);
      hintUnknownEntities(tab.model);
      this.hooks.onChange?.(tab);
    }, 350);
    tab.model.onDidChangeContent(() => {
      if (tab.preview) tab.preview = false;
      this.renderSoon();
      analyse();
    });
    analyse();
  }

  dispose(tab) {
    if (tab.kind === 'text' && !tab.model.isDisposed()) {
      clearLint(tab.model);
      tab.model.dispose();
    }
  }

  async close(tab = this.active, { force = false } = {}) {
    if (!tab) return true;
    if (!force && this.isDirty(tab)) {
      this.activate(tab);
      const choice = await dialog({
        title: `Save changes to ${basename(tab.path)}?`,
        message: "Your changes will be lost if you don't save them.",
        buttons: [
          { label: 'Cancel', value: null },
          { label: "Don't save", value: 'discard' },
          { label: 'Save', value: 'save', kind: 'primary' },
        ],
      });
      if (!choice) return false;
      if (choice === 'save' && !(await this.save(tab))) return false;
    }
    const i = this.tabs.indexOf(tab);
    if (i < 0) return true;
    this.tabs.splice(i, 1);
    if (tab === this.active) {
      if (tab.kind === 'text') tab.viewState = null;
      this.active = null;
      const next = this.tabs[i] || this.tabs[i - 1];
      if (next) this.activate(next);
    }
    this.dispose(tab);
    this.render();
    this.persist();
    return true;
  }

  async closeMany(tabs) {
    for (const t of [...tabs]) {
      if (!(await this.close(t))) return false;
    }
    return true;
  }

  activate(tab, focus = true) {
    const prev = this.active;
    if (prev && prev !== tab && prev.kind === 'text' && !prev.model.isDisposed()) {
      prev.viewState = this.editor.saveViewState();
    }
    this.active = tab;
    if (tab.kind === 'text') {
      this.editor.setModel(tab.model);
      if (tab.viewState) this.editor.restoreViewState(tab.viewState);
      this.imageView.hidden = true;
    } else {
      this.editor.setModel(null);
      this.imageView.hidden = false;
      this.imageView.querySelector('img').src = `${api.rawUrl(tab.path)}&t=${Date.now()}`;
    }
    this.render(); // first: the editor can't take focus while it's still hidden
    if (focus && tab.kind === 'text') this.editor.focus();
    this.persist();
    this.hooks.onActive?.(tab);
  }

  // ------------------------------------------------------------ save

  async save(tab = this.active, { force = false } = {}) {
    if (!tab || tab.kind !== 'text') return true;
    const alt = tab.model.getAlternativeVersionId();
    const content = tab.model.getValue();
    try {
      const res = await api.write(tab.path, content, tab.mtime, force);
      tab.mtime = res.mtime;
      tab.savedAlt = alt;
      tab.conflict = false;
      tab.preview = false;
      this.render();
      const errors = monaco.editor.getModelMarkers({ resource: tab.model.uri, owner: 'yaml-lint' }).length;
      if (errors) toast(`Saved ${basename(tab.path)} - but it has YAML errors`, 'warn');
      this.hooks.onChange?.(tab);
      return true;
    } catch (err) {
      if (err.status !== 409) {
        toast(`Save failed: ${err.message}`, 'error', 6000);
        return false;
      }
      const choice = await dialog({
        title: `${basename(tab.path)} changed on disk`,
        message: 'Someone (probably Home Assistant itself) saved this file after you opened it.',
        buttons: [
          { label: 'Cancel', value: null },
          { label: 'Load theirs', value: 'reload' },
          { label: 'Overwrite', value: 'overwrite', kind: 'danger' },
        ],
      });
      if (choice === 'overwrite') return this.save(tab, { force: true });
      if (choice === 'reload') await this.revert(tab);
      return false;
    }
  }

  async saveAll() {
    for (const t of this.tabs) if (this.isDirty(t)) await this.save(t);
  }

  async revert(tab = this.active) {
    if (!tab || tab.kind !== 'text') return;
    try {
      const data = await api.read(tab.path);
      this.replaceContent(tab, data.content);
      tab.mtime = data.mtime;
      tab.savedAlt = tab.model.getAlternativeVersionId();
      tab.conflict = false;
      this.render();
    } catch (err) {
      toast(`Couldn't reload: ${err.message}`, 'error');
    }
  }

  replaceContent(tab, text) {
    if (tab.model.getValue() === text) return;
    // An edit (not setValue) keeps undo history, so a reload can be undone.
    tab.model.pushEditOperations([], [{ range: tab.model.getFullModelRange(), text }], () => null);
  }

  // ------------------------------------------------------------ external changes

  async poll() {
    if (document.hidden || this.polling) return;
    const text = this.tabs.filter((t) => t.kind === 'text');
    if (!text.length) return;
    this.polling = true;
    try {
      const stats = await api.stat(text.map((t) => t.path));
      for (const tab of text) {
        const m = stats[tab.path];
        if (m === undefined || m === tab.mtime || tab.model.isDisposed()) continue;
        if (m === null) {
          if (!tab.conflict) toast(`${basename(tab.path)} was deleted on disk`, 'warn');
          tab.conflict = true;
          tab.mtime = null;
        } else if (!this.isDirty(tab)) {
          const data = await api.read(tab.path);
          this.replaceContent(tab, data.content);
          tab.mtime = data.mtime;
          tab.savedAlt = tab.model.getAlternativeVersionId();
          tab.conflict = false;
        } else if (!tab.conflict) {
          tab.conflict = true;
          toast(`${basename(tab.path)} changed on disk while you were editing`, 'warn', 6000);
        }
      }
      this.render();
    } catch {
      /* server briefly away - try again next tick */
    } finally {
      this.polling = false;
    }
  }

  // ------------------------------------------------------------ explorer sync

  async pathRenamed(from, to) {
    for (const tab of this.tabs) {
      if (tab.path !== from && !tab.path.startsWith(`${from}/`)) continue;
      const path = to + tab.path.slice(from.length);
      if (tab.kind === 'text') {
        const dirty = this.isDirty(tab);
        const fresh = monaco.editor.createModel(tab.model.getValue(), tab.model.getLanguageId(), uriFor(path));
        const wasActive = tab === this.active;
        if (wasActive) tab.viewState = this.editor.saveViewState();
        this.dispose(tab);
        tab.model = fresh;
        tab.savedAlt = dirty ? -1 : fresh.getAlternativeVersionId();
        this.watchModel(tab);
        if (wasActive) {
          this.editor.setModel(fresh);
          if (tab.viewState) this.editor.restoreViewState(tab.viewState);
        }
      }
      tab.path = path;
    }
    this.render();
    this.persist();
  }

  pathDeleted(path) {
    for (const tab of [...this.tabs]) {
      if (tab.path === path || tab.path.startsWith(`${path}/`)) this.close(tab, { force: true });
    }
  }

  // ------------------------------------------------------------ persistence

  persist() {
    if (this.restoring) return;
    localStorage.setItem(TABS_KEY, JSON.stringify({
      paths: this.tabs.map((t) => t.path),
      active: this.active?.path || null,
    }));
  }

  async restore() {
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem(TABS_KEY) || 'null');
    } catch {
      saved = null;
    }
    if (!saved?.paths?.length) return;
    this.restoring = true;
    try {
      for (const p of saved.paths) await this.open(p, { pin: true, focus: false });
      const active = saved.active && this.find(saved.active);
      if (active) this.activate(active);
    } finally {
      this.restoring = false;
      this.persist();
    }
  }

  remember(path) {
    let recent = [];
    try {
      recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    } catch { /* ignore */ }
    recent = [path, ...recent.filter((p) => p !== path)].slice(0, 10);
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
  }

  recent() {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    } catch {
      return [];
    }
  }

  // ------------------------------------------------------------ rendering

  renderSoon() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  render() {
    const names = new Map();
    for (const t of this.tabs) names.set(basename(t.path), (names.get(basename(t.path)) || 0) + 1);
    this.tabsEl.replaceChildren(...this.tabs.map((t) => {
      const name = basename(t.path);
      const node = el('div', {
        class: `tab${t === this.active ? ' active' : ''}${t.preview ? ' preview' : ''}${this.isDirty(t) ? ' dirty' : ''}${t.conflict ? ' conflict' : ''}`,
        role: 'tab',
        title: t.path + (t.conflict ? ' (changed on disk)' : ''),
        onclick: () => this.activate(t),
        ondblclick: () => {
          t.preview = false;
          this.render();
          this.persist();
        },
        onauxclick: (e) => e.button === 1 && this.close(t),
        oncontextmenu: (e) => {
          e.preventDefault();
          contextMenu(e.clientX, e.clientY, [
            { label: 'Close', kb: 'Alt+W', run: () => this.close(t) },
            { label: 'Close others', run: () => this.closeMany(this.tabs.filter((x) => x !== t)) },
            { label: 'Close all', run: () => this.closeMany(this.tabs) },
            '-',
            { label: 'Reveal in explorer', run: () => this.hooks.reveal?.(t.path) },
            { label: 'Copy path', run: () => navigator.clipboard?.writeText(t.path) },
            { label: 'Revert file', hidden: t.kind !== 'text', run: () => this.revert(t) },
          ]);
        },
      },
      el('span', { class: fileIcon(name) }),
      el('span', { class: 'tname', text: name }),
      names.get(name) > 1 && el('span', { class: 'tdir', text: basename(dirname(t.path)) }),
      el('button', {
        class: 'close codicon codicon-close',
        title: 'Close',
        onclick: (e) => {
          e.stopPropagation();
          this.close(t);
        },
      }));
      return node;
    }));
    this.tabsEl.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const empty = this.tabs.length === 0;
    this.welcome.hidden = !empty;
    this.editorEl.style.visibility = empty || this.active?.kind !== 'text' ? 'hidden' : 'visible';
    if (empty) {
      this.imageView.hidden = true;
      this.renderRecent();
    }
    this.hooks.onRender?.();
  }

  renderRecent() {
    const list = document.getElementById('recent');
    const items = this.recent();
    list.replaceChildren(...(items.length ? items.map((p) => el('li', {},
      el('a', { text: basename(p), onclick: () => this.open(p, { pin: true }) }),
      el('span', { class: 'dir', text: dirname(p) }))) : [el('li', { class: 'dir', text: 'Nothing yet - press Ctrl+P' })]));
  }
}
