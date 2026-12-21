import './style.css';
import { api } from './api.js';
import { Explorer } from './explorer.js';
import {
  checkConfig, haState, hintUnknownEntities, onHaChange, refresh as refreshHa, registerHaProviders, reloadYaml, restartHa,
} from './ha.js';
import { languageName, monaco } from './monaco.js';
import { quickOpen } from './quickopen.js';
import { SearchView } from './search.js';
import { el, toast } from './ui.js';
import { Workspace } from './workspace.js';

const $ = (id) => document.getElementById(id);
const mobile = () => innerWidth <= 720;

async function boot() {
  let info;
  try {
    info = await api.info();
  } catch (err) {
    document.body.replaceChildren(el('p', { style: 'padding:2em', text: `Tiny Code Studio couldn't reach its backend: ${err.message}` }));
    return;
  }
  const opts = info.options;

  // ---------------------------------------------------------------- theme
  const darkQuery = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => opts.theme === 'dark' || (opts.theme !== 'light' && darkQuery.matches);
  const applyTheme = () => {
    document.body.classList.toggle('theme-dark', isDark());
    document.body.classList.toggle('theme-light', !isDark());
    monaco.editor.setTheme(isDark() ? 'vs-dark' : 'vs');
  };
  darkQuery.addEventListener('change', applyTheme);

  // ---------------------------------------------------------------- editor
  const editor = monaco.editor.create($('editor'), {
    model: null,
    theme: isDark() ? 'vs-dark' : 'vs',
    automaticLayout: true,
    fontSize: opts.font_size,
    minimap: { enabled: opts.minimap && !mobile() },
    wordWrap: opts.word_wrap ? 'on' : 'off',
    tabSize: opts.tab_size,
    insertSpaces: true,
    detectIndentation: true,
    stickyScroll: { enabled: true },
    renderWhitespace: 'selection',
    bracketPairColorization: { enabled: true },
    guides: { indentation: true, bracketPairs: 'active' },
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    quickSuggestions: { other: true, comments: false, strings: true },
    fixedOverflowWidgets: true,
    mouseWheelZoom: true,
  });
  applyTheme();

  let explorer;
  const ws = new Workspace(editor, {
    onActive: (tab) => {
      if (!ws.restoring && !mobile()) explorer?.reveal(tab.path);
      updateStatus();
    },
    onChange: () => updateProblems(),
    onRender: () => {
      explorer?.setDirty(ws.tabs.filter((t) => ws.isDirty(t)).map((t) => t.path));
      $('title-path').textContent = ws.active ? `— ${ws.active.path}` : '';
      document.title = ws.active ? `${ws.isDirty(ws.active) ? '● ' : ''}${ws.active.path.split('/').pop()} — Tiny Code Studio` : 'Tiny Code Studio';
      updateStatus();
    },
    reveal: (path) => {
      showView('explorer');
      explorer.reveal(path);
    },
  });
  explorer = new Explorer(ws);
  const search = new SearchView(ws);
  registerHaProviders((path, isDir) => (isDir ? (showView('explorer'), explorer.reveal(path)) : ws.open(path, { pin: true })));

  // ---------------------------------------------------------------- sidebar
  const sidebar = $('sidebar');
  let currentView = 'explorer';
  const setSidebar = (visible) => document.body.classList.toggle('sidebar-hidden', !visible);
  const sidebarVisible = () => !document.body.classList.contains('sidebar-hidden');
  function showView(view, toggle = false) {
    if (toggle && view === currentView && sidebarVisible()) {
      setSidebar(false);
      return;
    }
    currentView = view;
    setSidebar(true);
    for (const b of document.querySelectorAll('#activitybar button')) b.classList.toggle('active', b.dataset.view === view);
    $('view-explorer').hidden = view !== 'explorer';
    $('view-search').hidden = view !== 'search';
    if (view === 'search') search.focus(editor.getModel() && editor.getModel().getValueInRange(editor.getSelection()).split('\n')[0]);
  }
  $('activitybar').addEventListener('click', (e) => {
    const v = e.target.closest('button')?.dataset.view;
    if (v) showView(v, true);
  });
  $('toggle-sidebar').addEventListener('click', () => setSidebar(!sidebarVisible()));
  if (mobile()) setSidebar(false);
  $('tree').addEventListener('click', (e) => {
    if (mobile() && e.target.closest('.row') && !explorer.nodes.get(e.target.closest('.row').dataset.path)?.dir) setSidebar(false);
  });

  const savedWidth = parseInt(localStorage.getItem('tcs.sidebarWidth') || '', 10);
  if (savedWidth) sidebar.style.setProperty('--sidebar-w', `${savedWidth}px`);
  $('sash').addEventListener('pointerdown', (e) => {
    const sash = e.currentTarget;
    sash.setPointerCapture(e.pointerId);
    sash.classList.add('dragging');
    const left = sidebar.getBoundingClientRect().left;
    const move = (ev) => {
      const w = Math.max(160, Math.min(innerWidth * 0.6, ev.clientX - left));
      sidebar.style.setProperty('--sidebar-w', `${w}px`);
    };
    const up = () => {
      sash.classList.remove('dragging');
      sash.removeEventListener('pointermove', move);
      localStorage.setItem('tcs.sidebarWidth', String(Math.round(sidebar.getBoundingClientRect().width)));
    };
    sash.addEventListener('pointermove', move);
    sash.addEventListener('pointerup', up, { once: true });
  });

  // ---------------------------------------------------------------- commands
  const hasText = () => ws.active?.kind === 'text';
  const commands = [
    { id: 'save', label: 'File: Save', kb: 'Ctrl+S', keys: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS], run: () => ws.save() },
    { id: 'saveAll', label: 'File: Save All', kb: 'Ctrl+Alt+S', run: () => ws.saveAll() },
    { id: 'revert', label: 'File: Revert to Saved', hidden: () => !hasText(), run: () => ws.revert() },
    { id: 'close', label: 'View: Close Editor', kb: 'Alt+W', run: () => ws.close() },
    { id: 'closeAll', label: 'View: Close All Editors', run: () => ws.closeMany(ws.tabs) },
    { id: 'quickOpen', label: 'Go to File…', kb: 'Ctrl+P', run: () => openQuick('') },
    { id: 'gotoLine', label: 'Go to Line…', kb: 'Ctrl+G', hidden: () => !hasText(), run: () => editor.trigger('tcs', 'editor.action.gotoLine') },
    { id: 'findInFiles', label: 'Search: Find in Files', kb: 'Ctrl+Shift+F', run: () => showView('search') },
    { id: 'explorer', label: 'View: Show Explorer', kb: 'Ctrl+Shift+E', run: () => showView('explorer') },
    { id: 'toggleSidebar', label: 'View: Toggle Sidebar', kb: 'Ctrl+B', run: () => setSidebar(!sidebarVisible()) },
    { id: 'reveal', label: 'File: Reveal Active File in Explorer', hidden: () => !ws.active, run: () => { showView('explorer'); explorer.reveal(ws.active.path); } },
    { id: 'wrap', label: 'View: Toggle Word Wrap', kb: 'Alt+Z', run: () => editor.updateOptions({ wordWrap: editor.getOption(monaco.editor.EditorOption.wordWrap) === 'off' ? 'on' : 'off' }) },
    { id: 'minimap', label: 'View: Toggle Minimap', run: () => editor.updateOptions({ minimap: { enabled: !editor.getOption(monaco.editor.EditorOption.minimap).enabled } }) },
    { id: 'editorCmds', label: 'Editor: Show All Editor Commands', kb: 'F1', hidden: () => !hasText(), run: () => { editor.focus(); editor.trigger('tcs', 'editor.action.quickCommand'); } },
    { id: 'haCheck', label: 'Home Assistant: Check Configuration', run: () => checkConfig() },
    { id: 'haReload', label: 'Home Assistant: Reload All YAML', run: () => reloadYaml() },
    { id: 'haRestart', label: 'Home Assistant: Restart', run: () => restartHa() },
    { id: 'haRefresh', label: 'Home Assistant: Refresh Entities & Actions', run: () => refreshHa(true).then(() => toast(haState.ok ? `Loaded ${haState.entities.length} entities` : haState.error, haState.ok ? 'ok' : 'error')) },
  ];
  const byId = Object.fromEntries(commands.map((c) => [c.id, c]));
  // Also expose them inside Monaco's own F1 palette.
  for (const c of commands) {
    if (c.id === 'editorCmds') continue;
    editor.addAction({ id: `tcs.${c.id}`, label: c.label, keybindings: c.keys, run: () => c.run() });
  }

  function openQuick(initial) {
    quickOpen({
      initial,
      commands,
      open: (path) => ws.open(path, { pin: true }),
      gotoLine: (n) => {
        if (!hasText() || !n) return;
        editor.setPosition({ lineNumber: n, column: 1 });
        editor.revealLineInCenter(n);
        editor.focus();
      },
    });
  }
  const palette = () => openQuick('>');

  window.addEventListener('keydown', (e) => {
    if (document.querySelector('#overlay-root .backdrop')) return; // a dialog owns the keyboard
    const mod = e.ctrlKey || e.metaKey;
    let run = null;
    if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyS') run = byId.save.run;
    else if (mod && e.altKey && e.code === 'KeyS') run = byId.saveAll.run;
    else if (mod && !e.shiftKey && e.code === 'KeyP') run = byId.quickOpen.run;
    else if (mod && e.shiftKey && e.code === 'KeyP') run = palette;
    else if (mod && e.shiftKey && e.code === 'KeyF') run = byId.findInFiles.run;
    else if (mod && e.shiftKey && e.code === 'KeyE') run = byId.explorer.run;
    else if (mod && !e.shiftKey && e.code === 'KeyB') run = byId.toggleSidebar.run;
    else if (e.altKey && !mod && e.code === 'KeyW') run = byId.close.run;
    else if (e.altKey && !mod && e.code === 'KeyZ') run = byId.wrap.run;
    else if (e.key === 'F1' && !editor.hasTextFocus()) run = palette;
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  }, true);

  // ---------------------------------------------------------------- HA buttons
  $('ha-actions').hidden = !info.ha;
  $('ha-actions').addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.ha;
    if (act === 'check') checkConfig();
    if (act === 'reload') reloadYaml();
    if (act === 'restart') restartHa();
  });

  // ---------------------------------------------------------------- status bar
  const sbHa = $('sb-ha');
  const sbProblems = $('sb-problems');
  sbHa.classList.add('clickable');
  sbHa.addEventListener('click', () => byId.haRefresh.run());
  sbProblems.addEventListener('click', () => {
    if (!hasText()) return;
    editor.focus();
    editor.trigger('tcs', 'editor.action.marker.next');
  });
  $('sb-version').textContent = `v${info.version}`;

  function updateHa() {
    if (!info.ha) {
      sbHa.replaceChildren(el('span', { class: 'codicon codicon-debug-disconnect' }), 'No Home Assistant');
      return;
    }
    if (haState.ok === null) sbHa.replaceChildren(el('span', { class: 'codicon codicon-sync' }), 'Connecting…');
    else if (haState.ok) sbHa.replaceChildren(el('span', { class: 'codicon codicon-home' }), `${haState.entities.length} entities`);
    else {
      sbHa.replaceChildren(el('span', { class: 'codicon codicon-warning' }), 'HA offline');
      sbHa.title = haState.error;
    }
  }

  function updateProblems() {
    const model = editor.getModel();
    if (!model) {
      sbProblems.replaceChildren();
      return;
    }
    const counts = { [monaco.MarkerSeverity.Error]: 0, [monaco.MarkerSeverity.Warning]: 0, [monaco.MarkerSeverity.Info]: 0 };
    for (const m of monaco.editor.getModelMarkers({ resource: model.uri })) counts[m.severity] = (counts[m.severity] || 0) + 1;
    sbProblems.replaceChildren(
      el('span', { class: 'codicon codicon-error' }), String(counts[monaco.MarkerSeverity.Error]),
      el('span', { class: 'codicon codicon-warning' }), String(counts[monaco.MarkerSeverity.Warning]),
      ...(counts[monaco.MarkerSeverity.Info] ? [el('span', { class: 'codicon codicon-info' }), String(counts[monaco.MarkerSeverity.Info])] : []),
    );
  }

  function updateStatus() {
    const model = editor.getModel();
    const pos = editor.getPosition();
    if (!model || !hasText()) {
      for (const id of ['sb-pos', 'sb-indent', 'sb-lang']) $(id).textContent = '';
      updateProblems();
      return;
    }
    const sel = editor.getSelection();
    const selLen = sel && !sel.isEmpty() ? model.getValueLengthInRange(sel) : 0;
    $('sb-pos').textContent = `Ln ${pos.lineNumber}, Col ${pos.column}${selLen ? ` (${selLen} selected)` : ''}`;
    const o = model.getOptions();
    $('sb-indent').textContent = o.insertSpaces ? `Spaces: ${o.tabSize}` : `Tab Size: ${o.tabSize}`;
    $('sb-lang').textContent = languageName(model.getLanguageId());
    updateProblems();
  }
  editor.onDidChangeCursorSelection(updateStatus);
  monaco.editor.onDidChangeMarkers((uris) => {
    const m = editor.getModel();
    if (m && uris.some((u) => u.toString() === m.uri.toString())) updateProblems();
  });

  onHaChange(() => {
    updateHa();
    for (const t of ws.tabs) if (t.kind === 'text') hintUnknownEntities(t.model);
  });
  updateHa();

  // ---------------------------------------------------------------- go
  await explorer.init(info.roots);
  await ws.restore();
  ws.render();
  if (info.ha) refreshHa();
}

boot();
