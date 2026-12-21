// File explorer: a lazy tree over the mapped folders.
import { api, dirname, joinPath } from './api.js';
import { invalidateFileList } from './quickopen.js';
import { confirm, contextMenu, copyText, el, fileIcon, prompt, toast } from './ui.js';

const EXPANDED_KEY = 'tcs.expanded';

export class Explorer {
  constructor(workspace) {
    this.ws = workspace;
    this.treeEl = document.getElementById('tree');
    this.uploadInput = document.getElementById('upload-input');
    this.nodes = new Map(); // path -> node
    this.roots = [];
    this.selected = null;
    this.dirty = new Set();
    try {
      this.expanded = new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) || '["homeassistant"]'));
    } catch {
      this.expanded = new Set(['homeassistant']);
    }
    this.bind();
  }

  async init(rootNames) {
    this.roots = rootNames.map((name) => this.node(name, name, true, null, true));
    if (rootNames.length === 1) this.expanded.add(rootNames[0]);
    await Promise.all(this.roots.filter((r) => this.expanded.has(r.path)).map((r) => this.expandDeep(r)));
    this.render();
  }

  node(path, name, dir, parent, root = false) {
    let n = this.nodes.get(path);
    if (!n) {
      n = { path, name, dir, parent, root, children: null, size: 0 };
      this.nodes.set(path, n);
    }
    n.dir = dir;
    n.parent = parent;
    return n;
  }

  async expandDeep(n) {
    await this.load(n);
    await Promise.all((n.children || []).filter((c) => c.dir && this.expanded.has(c.path)).map((c) => this.expandDeep(c)));
  }

  async load(n) {
    try {
      const { entries } = await api.list(n.path);
      n.children = entries.map((e) => {
        const c = this.node(joinPath(n.path, e.name), e.name, e.dir, n);
        c.size = e.size;
        c.link = e.link;
        return c;
      });
    } catch (err) {
      n.children = [];
      toast(`Can't list ${n.path}: ${err.message}`, 'error');
    }
  }

  saveExpanded() {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...this.expanded]));
  }

  async toggle(n, open = !this.expanded.has(n.path)) {
    if (!n.dir) return;
    if (open) {
      this.expanded.add(n.path);
      if (!n.children) await this.load(n);
    } else {
      this.expanded.delete(n.path);
    }
    this.saveExpanded();
    this.render();
  }

  async refresh(n = null) {
    const targets = n ? [n] : this.roots;
    await Promise.all(targets.map(async (t) => {
      if (this.expanded.has(t.path) || t === n) await this.expandDeep(t);
    }));
    this.render();
  }

  async reveal(path) {
    const parts = path.split('/');
    let cur = this.roots.find((r) => r.path === parts[0]);
    if (!cur) return;
    let changed = false;
    for (let i = 1; i < parts.length; i++) {
      if (!this.expanded.has(cur.path) || !cur.children) {
        changed = true;
        this.expanded.add(cur.path);
        if (!cur.children) await this.load(cur);
      }
      const next = cur.children.find((c) => c.name === parts[i]);
      if (!next) break;
      cur = next;
    }
    if (changed) {
      this.saveExpanded();
      this.selected = cur.path;
      this.render();
    } else {
      this.select(cur.path); // already visible: don't rebuild the tree under the user's mouse
    }
    this.treeEl.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
  }

  select(path) {
    this.selected = path;
    for (const row of this.treeEl.querySelectorAll('.row')) row.classList.toggle('selected', row.dataset.path === path);
  }

  setDirty(paths) {
    this.dirty = new Set(paths);
    for (const row of this.treeEl.querySelectorAll('.row')) row.classList.toggle('dirty', this.dirty.has(row.dataset.path));
  }

  // ------------------------------------------------------------ render

  visible() {
    const out = [];
    const walk = (n, depth) => {
      out.push({ n, depth });
      if (n.dir && this.expanded.has(n.path) && n.children) for (const c of n.children) walk(c, depth + 1);
    };
    for (const r of this.roots) walk(r, 0);
    return out;
  }

  render() {
    const rows = this.visible().map(({ n, depth }) => {
      const open = this.expanded.has(n.path);
      return el('div', {
        class: `row${n.root ? ' root' : ''}${n.path === this.selected ? ' selected' : ''}${this.dirty.has(n.path) ? ' dirty' : ''}`,
        role: 'treeitem',
        'data-path': n.path,
        title: n.root ? n.name : n.path,
        style: `padding-left:${4 + depth * 12}px`,
      },
      el('span', { class: n.dir ? `twisty codicon codicon-chevron-${open ? 'down' : 'right'}` : 'twisty' }),
      !n.root && el('span', { class: `ficon ${fileIcon(n.name, n.dir, open)}` }),
      el('span', { class: 'name', text: n.name }),
      n.link && el('span', { class: 'muted codicon codicon-link', title: 'Symlink' }));
    });
    this.treeEl.replaceChildren(...rows);
  }

  // ------------------------------------------------------------ actions

  targetDir(n = this.nodes.get(this.selected)) {
    if (!n) return this.roots[0]?.path || '';
    return n.dir ? n.path : dirname(n.path);
  }

  async newEntry(dir, isDir) {
    const name = await prompt(isDir ? `New folder in ${dir}` : `New file in ${dir}`, '');
    if (!name) return;
    const path = joinPath(dir, name.replace(/^\/+/, ''));
    try {
      await api.create(path, isDir);
      invalidateFileList();
      this.expanded.add(dir);
      await this.reveal(path);
      await this.refresh(this.nodes.get(dir));
      this.selected = path;
      this.render();
      if (!isDir) this.ws.open(path, { pin: true });
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async rename(n) {
    if (n.root) return;
    const dot = n.dir ? -1 : n.name.lastIndexOf('.');
    const name = await prompt('Rename', n.name, [0, dot > 0 ? dot : n.name.length]);
    if (!name || name === n.name) return;
    const to = joinPath(dirname(n.path), name);
    try {
      await api.rename(n.path, to);
      invalidateFileList();
      if (this.expanded.delete(n.path)) this.expanded.add(to);
      await this.ws.pathRenamed(n.path, to);
      this.nodes.delete(n.path);
      await this.refresh(n.parent);
      await this.reveal(to);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async remove(n) {
    if (n.root) return;
    const ok = await confirm(`Delete ${n.name}?`,
      n.dir ? 'The folder and everything inside it will be permanently deleted.' : 'This cannot be undone.', 'Delete', 'danger');
    if (!ok) return;
    try {
      await api.remove(n.path);
      invalidateFileList();
      this.ws.pathDeleted(n.path);
      this.nodes.delete(n.path);
      if (this.selected === n.path) this.selected = n.parent?.path || null;
      await this.refresh(n.parent);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async upload(dir, files) {
    let done = 0;
    for (const f of files) {
      try {
        await api.upload(dir, f);
        done++;
      } catch (err) {
        if (err.status === 409) {
          const ok = await confirm(`Replace ${f.name}?`, `${f.name} already exists in ${dir}.`, 'Replace', 'danger');
          if (ok) {
            await api.upload(dir, f, true);
            done++;
          }
        } else {
          toast(`Upload of ${f.name} failed: ${err.message}`, 'error');
        }
      }
    }
    invalidateFileList();
    if (done) toast(`Uploaded ${done} file${done > 1 ? 's' : ''} to ${dir}`, 'ok');
    this.expanded.add(dir);
    await this.refresh(this.nodes.get(dir));
  }

  menu(n, x, y) {
    const dir = this.targetDir(n);
    const rel = n.path.split('/').slice(1).join('/');
    contextMenu(x, y, [
      { label: 'Open', hidden: n.dir, run: () => this.ws.open(n.path, { pin: true }) },
      { label: 'New file…', run: () => this.newEntry(dir, false) },
      { label: 'New folder…', run: () => this.newEntry(dir, true) },
      { label: 'Upload here…', hidden: !n.dir, run: () => this.pickUpload(dir) },
      '-',
      { label: 'Rename…', kb: 'F2', hidden: n.root, run: () => this.rename(n) },
      { label: 'Delete', kb: 'Del', hidden: n.root, run: () => this.remove(n) },
      '-',
      { label: 'Copy relative path', hidden: n.root, run: () => copyText(rel) },
      { label: 'Open in Terminal', hidden: !this.openInTerminal, run: () => this.openInTerminal(dir) },
      { label: 'Download', hidden: n.dir, run: () => window.open(api.rawUrl(n.path, true), '_blank') },
      { label: 'Refresh', hidden: !n.dir, run: () => this.refresh(n) },
    ]);
  }

  pickUpload(dir) {
    this.uploadDir = dir;
    this.uploadInput.value = '';
    this.uploadInput.click();
  }

  // ------------------------------------------------------------ events

  bind() {
    const rowNode = (e) => this.nodes.get(e.target.closest('.row')?.dataset.path);

    this.treeEl.addEventListener('click', (e) => {
      const n = rowNode(e);
      if (!n) return;
      if (n.dir) {
        this.selected = n.path;
        this.toggle(n);
      } else {
        this.select(n.path); // no re-render, or the second click of a double-click misses
        this.ws.open(n.path, { pin: false, focus: false });
      }
    });
    this.treeEl.addEventListener('dblclick', (e) => {
      const n = rowNode(e);
      if (n && !n.dir) this.ws.open(n.path, { pin: true });
    });
    this.treeEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const n = rowNode(e) || this.roots[0];
      if (!n) return;
      this.selected = n.path;
      this.render();
      this.menu(n, e.clientX, e.clientY);
    });
    this.treeEl.addEventListener('keydown', (e) => this.onKey(e));

    // Drag & drop upload from the desktop.
    let hot = null;
    const dropDir = (e) => {
      const n = rowNode(e);
      return n ? (n.dir ? n.path : dirname(n.path)) : this.roots[0]?.path;
    };
    this.treeEl.addEventListener('dragover', (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      const d = dropDir(e);
      if (hot !== d) {
        hot = d;
        for (const r of this.treeEl.querySelectorAll('.row')) r.classList.toggle('drop-target', r.dataset.path === d);
      }
    });
    const clear = () => {
      hot = null;
      for (const r of this.treeEl.querySelectorAll('.drop-target')) r.classList.remove('drop-target');
    };
    this.treeEl.addEventListener('dragleave', (e) => !this.treeEl.contains(e.relatedTarget) && clear());
    this.treeEl.addEventListener('drop', (e) => {
      e.preventDefault();
      const d = dropDir(e);
      clear();
      if (e.dataTransfer.files.length && d) this.upload(d, [...e.dataTransfer.files]);
    });

    this.uploadInput.addEventListener('change', () => {
      if (this.uploadInput.files.length) this.upload(this.uploadDir || this.targetDir(), [...this.uploadInput.files]);
    });

    document.querySelector('#view-explorer .view-actions').addEventListener('click', (e) => {
      const act = e.target.closest('button')?.dataset.act;
      if (act === 'new-file') this.newEntry(this.targetDir(), false);
      if (act === 'new-folder') this.newEntry(this.targetDir(), true);
      if (act === 'upload') this.pickUpload(this.targetDir());
      if (act === 'refresh') this.refresh();
      if (act === 'collapse') {
        this.expanded.clear();
        this.saveExpanded();
        this.render();
      }
    });
  }

  onKey(e) {
    const rows = this.visible();
    let i = rows.findIndex((r) => r.n.path === this.selected);
    const n = rows[i]?.n;
    const select = (j) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, j))];
      if (!r) return;
      this.selected = r.n.path;
      this.render();
      this.treeEl.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
    };
    switch (e.key) {
      case 'ArrowDown': select(i + 1); break;
      case 'ArrowUp': select(i < 0 ? 0 : i - 1); break;
      case 'ArrowRight':
        if (n?.dir && !this.expanded.has(n.path)) this.toggle(n, true);
        else select(i + 1);
        break;
      case 'ArrowLeft':
        if (n?.dir && this.expanded.has(n.path)) this.toggle(n, false);
        else if (n?.parent) {
          i = rows.findIndex((r) => r.n === n.parent);
          select(i);
        }
        break;
      case 'Enter':
        if (n?.dir) this.toggle(n);
        else if (n) this.ws.open(n.path, { pin: true });
        break;
      case 'F2': if (n) this.rename(n); break;
      case 'Delete': if (n) this.remove(n); break;
      default: return;
    }
    e.preventDefault();
  }
}

