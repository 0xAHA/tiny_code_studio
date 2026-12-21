// Find in files (server-side grep, results rendered VS Code style).
import { api, basename, dirname } from './api.js';
import { el, fileIcon, toast } from './ui.js';

export class SearchView {
  constructor(workspace) {
    this.ws = workspace;
    this.q = document.getElementById('search-q');
    this.include = document.getElementById('search-include');
    this.caseBtn = document.getElementById('search-case');
    this.regexBtn = document.getElementById('search-regex');
    this.summary = document.getElementById('search-summary');
    this.results = document.getElementById('search-results');
    this.collapsed = new Set();
    this.seq = 0;
    for (const b of [this.caseBtn, this.regexBtn]) {
      b.addEventListener('click', () => {
        b.classList.toggle('on');
        if (this.q.value) this.run();
      });
    }
    for (const input of [this.q, this.include]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.run();
      });
    }
  }

  focus(prefill) {
    if (prefill) this.q.value = prefill;
    this.q.focus();
    this.q.select();
  }

  async run() {
    const q = this.q.value;
    if (!q) return;
    const seq = ++this.seq;
    this.summary.textContent = 'Searching…';
    this.results.replaceChildren();
    try {
      const res = await api.search({
        q,
        case: this.caseBtn.classList.contains('on') ? '1' : '0',
        regex: this.regexBtn.classList.contains('on') ? '1' : '0',
        include: this.include.value.trim(),
      });
      if (seq !== this.seq) return;
      this.collapsed.clear();
      this.render(res, q);
    } catch (err) {
      if (seq !== this.seq) return;
      this.summary.textContent = '';
      toast(err.message, 'error');
    }
  }

  render(res, q) {
    const files = res.results.length;
    this.summary.textContent = res.total
      ? `${res.total} result${res.total > 1 ? 's' : ''} in ${files} file${files > 1 ? 's' : ''}${res.truncated ? ' (stopped early - narrow it down)' : ''}`
      : `No results for "${q}"`;
    const out = [];
    for (const r of res.results) {
      const head = el('div', { class: 'sr-file', title: r.path },
        el('span', { class: 'twisty codicon codicon-chevron-down' }),
        el('span', { class: fileIcon(basename(r.path)) }),
        el('span', { text: basename(r.path) }),
        el('span', { class: 'dir', text: dirname(r.path) }),
        el('span', { class: 'count', text: String(r.matches.length) }));
      const hits = el('div', {}, r.matches.map((m) => {
        const text = m.text;
        const s = m.col - 1;
        const lead = Math.max(0, s - 30);
        return el('div', {
          class: 'sr-hit',
          title: text.trim(),
          onclick: () => this.ws.open(r.path, { pin: true, line: m.line, col: m.col, len: m.len }),
        },
        el('span', { class: 'ln', text: String(m.line) }),
        (lead ? '…' : '') + text.slice(lead, s).trimStart(),
        el('mark', { text: text.slice(s, s + m.len) }),
        text.slice(s + m.len));
      }));
      head.addEventListener('click', () => {
        hits.hidden = !hits.hidden;
        head.firstChild.className = `twisty codicon codicon-chevron-${hits.hidden ? 'right' : 'down'}`;
      });
      out.push(head, hits);
    }
    this.results.replaceChildren(...out);
  }
}
