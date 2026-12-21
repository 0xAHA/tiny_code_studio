import '@xterm/xterm/css/xterm.css';
import './style.css';
import { api } from './api.js';
import { Explorer } from './explorer.js';
import {
  checkConfig, haState, hintUnknownEntities, onHaChange, refresh as refreshHa, registerHaProviders, reloadYaml, restartHa,
} from './ha.js';
import { languageName, monaco } from './monaco.js';
import { quickOpen } from './quickopen.js';
import { SearchView } from './search.js';
import { menuBar } from './menubar.js';
import { contextMenu, copySheet, copyText, dialog, el, isTouch, longPressMenus, readClipboard, toast } from './ui.js';
import { Workspace } from './workspace.js';

const $ = (id) => document.getElementById(id);
const mobile = () => innerWidth <= 720;

// Monaco cancels its own pending work all the time (e.g. Safari's clipboard workaround on
// every tap); those rejections are expected, so keep them out of the console.
window.addEventListener('unhandledrejection', (e) => {
  if (e.reason?.name === 'Canceled' || e.reason?.message === 'Canceled') e.preventDefault();
});

async function boot() {
  let info;
  try {
    info = await api.info();
  } catch (err) {
    document.body.replaceChildren(el('p', { style: 'padding:2em', text: `Tiny Code Studio couldn't reach its backend: ${err.message}` }));
    return;
  }
  const opts = info.options;
  const termEnabled = !!info.terminal;
  let termView = null; // created the first time the terminal panel opens

  // ---------------------------------------------------------------- theme
  // Monaco's stock themes leave menus borderless; give them an edge so they don't melt into the page.
  monaco.editor.defineTheme('tcs-dark', { base: 'vs-dark', inherit: true, rules: [], colors: { 'menu.border': '#454545' } });
  monaco.editor.defineTheme('tcs-light', { base: 'vs', inherit: true, rules: [], colors: { 'menu.border': '#c8c8c8', 'menu.background': '#ffffff' } });
  const darkQuery = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => opts.theme === 'dark' || (opts.theme !== 'light' && darkQuery.matches);
  const applyTheme = () => {
    document.body.classList.toggle('theme-dark', isDark());
    document.body.classList.toggle('theme-light', !isDark());
    monaco.editor.setTheme(isDark() ? 'tcs-dark' : 'tcs-light');
    termView?.setTheme(isDark());
  };
  darkQuery.addEventListener('change', applyTheme);

  // ---------------------------------------------------------------- editor
  const editor = monaco.editor.create($('editor'), {
    model: null,
    theme: isDark() ? 'tcs-dark' : 'tcs-light',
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
    // With fixedOverflowWidgets, Monaco parks its context menu in a shadow root outside the
    // editor, where none of its theme colours reach: the menu came out see-through.
    useShadowDOM: false,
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
      $('title-path').textContent = ws.active ? ws.active.path : '';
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

  // ---------------------------------------------------------------- terminal panel
  const panel = $('panel');
  const panelSash = $('panel-sash');
  const panelOpen = () => !panel.hidden;
  let termLoading = null;
  const ensureTerminal = () => {
    if (termView) return Promise.resolve(termView);
    // A variable, so esbuild leaves it as a separate download. It carries main.js's build stamp
    // (?v=…), so an update can't pair new code with a cached old terminal.js.
    const file = `./terminal.js${new URL(import.meta.url).search}`;
    termLoading ||= import(file).then(({ TerminalView }) => {
      termView = new TerminalView($('term-host'), {
        fontSize: Math.max(10, opts.font_size - 1), dark: isDark(), ui: { contextMenu, copyText, copySheet, readClipboard, toast },
      });
      return termView;
    }).catch((err) => {
      termLoading = null;
      toast(`Couldn't load the terminal: ${err.message}`, 'error');
      throw err;
    });
    return termLoading;
  };
  async function showPanel(show = true, focus = true) {
    if (!termEnabled) return null;
    panel.hidden = !show;
    panelSash.hidden = !show;
    $('sb-term').classList.toggle('on', show);
    localStorage.setItem('tcs.panel', show ? '1' : '0');
    if (!show) {
      document.body.classList.remove('panel-max');
      if (hasText()) editor.focus();
      return null;
    }
    const t = await ensureTerminal().catch(() => null);
    if (!t) return null;
    if (focus) t.focus();
    else t.fitSoon();
    return t;
  }
  const togglePanel = () => showPanel(!panelOpen());
  const absPath = (vpath) => {
    const [label, ...rest] = vpath.split('/');
    const base = info.paths?.[label];
    return base ? [base.replace(/\/$/, ''), ...rest].join('/') : null;
  };
  const shq = (str) => `'${str.replace(/'/g, "'\\''")}'`;
  const RUNNERS = { py: 'python3', sh: 'bash' };
  const runner = () => ws.active?.kind === 'text' && RUNNERS[ws.active.path.split('.').pop().toLowerCase()];
  async function runActiveFile() {
    const cmd = runner();
    if (!cmd) return;
    if (ws.isDirty(ws.active)) await ws.save();
    if (ws.isDirty(ws.active)) return; // save was cancelled or failed
    const t = await showPanel(true);
    t?.run(`${cmd} ${shq(absPath(ws.active.path))}`);
  }
  async function openInTerminal(dir) {
    const t = await showPanel(true);
    const p = absPath(dir);
    if (t && p) t.run(`cd ${shq(p)}`);
  }
  if (termEnabled) {
    explorer.openInTerminal = openInTerminal;
    $('sb-term').hidden = false;
    $('sb-term').addEventListener('click', togglePanel);
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('[data-term]')?.dataset.term;
      if (act === 'close') showPanel(false);
      if (act === 'clear') termView?.clear();
      if (act === 'kill') termView?.kill();
      if (act === 'max') {
        const max = document.body.classList.toggle('panel-max');
        e.target.classList.toggle('codicon-chevron-up', !max);
        e.target.classList.toggle('codicon-chevron-down', max);
        termView?.focus();
      }
      const key = e.target.closest('[data-key]')?.dataset.key;
      if (key === 'paste') termView?.paste();
      else if (key === 'copy') termView?.copyText();
      else if (key) termView?.key(key);
    });
    // Phone keys must not steal focus from the terminal (that would close the keyboard).
    $('term-keys').addEventListener('mousedown', (e) => e.preventDefault());
    const savedPanel = parseInt(localStorage.getItem('tcs.panelHeight') || '', 10);
    if (savedPanel) panel.style.setProperty('--panel-h', `${savedPanel}px`);
    panelSash.addEventListener('pointerdown', (e) => {
      panelSash.setPointerCapture(e.pointerId);
      panelSash.classList.add('dragging');
      const box = $('main').getBoundingClientRect();
      const move = (ev) => {
        const h = Math.max(90, Math.min(box.height - 60, box.bottom - ev.clientY));
        panel.style.setProperty('--panel-h', `${h}px`);
      };
      panelSash.addEventListener('pointermove', move);
      panelSash.addEventListener('pointerup', () => {
        panelSash.classList.remove('dragging');
        panelSash.removeEventListener('pointermove', move);
        localStorage.setItem('tcs.panelHeight', String(Math.round(panel.getBoundingClientRect().height)));
      }, { once: true });
    });
    // Reopen (and reattach to the same shell) if it was open last time.
    if (localStorage.getItem('tcs.panel') === '1') setTimeout(() => showPanel(true, false), 0);
  }

  // ---------------------------------------------------------------- commands
  const hasText = () => ws.active?.kind === 'text';
  const commands = [
    { id: 'newFile', label: 'File: New File…', run: () => explorer.newEntry(explorer.targetDir(), false) },
    { id: 'newFolder', label: 'File: New Folder…', run: () => explorer.newEntry(explorer.targetDir(), true) },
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
    { id: 'terminal', label: 'View: Toggle Terminal', kb: 'Ctrl+`', hidden: () => !termEnabled, run: togglePanel },
    { id: 'termRun', label: 'Terminal: Run Active File', hidden: () => !termEnabled || !runner(), run: runActiveFile },
    { id: 'termClear', label: 'Terminal: Clear', hidden: () => !termEnabled || !termView, run: () => termView.clear() },
    { id: 'termKill', label: 'Terminal: Kill', hidden: () => !termEnabled || !termView, run: () => termView.kill() },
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
    else if (e.key === 'F10' && !mod && !e.shiftKey && !e.altKey) run = menus.focusFirst;
    else if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'Backquote' && termEnabled) run = togglePanel;
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  }, true);

  // ---------------------------------------------------------------- menu bar
  const dirtyTabs = () => ws.tabs.filter((t) => ws.isDirty(t));
  const inEditor = (action) => () => {
    editor.focus();
    editor.trigger('menu', action, null);
  };
  const cmd = (id, label, extra = {}) => ({ label, kb: byId[id].kb, run: byId[id].run, ...extra });
  const textItem = (label, action, kb) => ({ label, kb, enabled: hasText, run: inEditor(action) });

  // Clipboard for menus. Monaco's own menu Paste has to read the clipboard, which phones and the
  // HA app refuse, so ours falls back to a paste box. Copy with no selection takes the line.
  async function editorCopy(cut = false) {
    if (!hasText()) return;
    const model = editor.getModel();
    const sels = editor.getSelections().filter((s) => !s.isEmpty());
    const text = sels.length
      ? sels.map((s) => model.getValueInRange(s)).join(model.getEOL())
      : model.getLineContent(editor.getPosition().lineNumber) + model.getEOL();
    if (!(await copyText(text))) {
      toast('The browser blocked copying here', 'warn');
      return;
    }
    if (!cut || editor.getOption(monaco.editor.EditorOption.readOnly)) return;
    editor.focus();
    editor.pushUndoStop();
    if (sels.length) editor.executeEdits('cut', sels.map((range) => ({ range, text: '' })));
    else editor.trigger('menu', 'editor.action.deleteLines', null);
    editor.pushUndoStop();
  }
  async function editorPaste() {
    if (!hasText()) return;
    const text = await readClipboard('Paste into editor');
    if (!text) return;
    editor.focus();
    editor.trigger('menu', 'paste', { text, pasteOnNewLine: false, multicursorText: null });
  }
  const clipItems = () => [
    { label: 'Cut', kb: 'Ctrl+X', enabled: hasText, run: () => editorCopy(true) },
    { label: 'Copy', kb: 'Ctrl+C', enabled: hasText, run: () => editorCopy() },
    { label: 'Paste', kb: 'Ctrl+V', enabled: hasText, run: editorPaste },
  ];
  const ha = { enabled: () => info.ha };
  const DOCS = 'https://github.com/0xAHA/tiny_code_studio/blob/main/tiny_code_studio/DOCS.md';
  const menus = menuBar($('menubar'), [
    { label: 'File', items: [
      cmd('newFile', 'New File…'),
      cmd('newFolder', 'New Folder…'),
      { label: 'Upload Files…', run: () => explorer.pickUpload(explorer.targetDir()) },
      '-',
      cmd('quickOpen', 'Open File…'),
      '-',
      cmd('save', 'Save', { enabled: () => !!ws.active }),
      cmd('saveAll', 'Save All', { enabled: () => dirtyTabs().length > 0 }),
      cmd('revert', 'Revert File', { enabled: () => hasText() && ws.isDirty(ws.active) }),
      '-',
      { label: 'Download File', enabled: () => !!ws.active, run: () => window.open(api.rawUrl(ws.active.path, true), '_blank') },
      cmd('reveal', 'Reveal in Explorer', { enabled: () => !!ws.active }),
      '-',
      cmd('close', 'Close Editor', { enabled: () => !!ws.active }),
      cmd('closeAll', 'Close All Editors', { enabled: () => ws.tabs.length > 0 }),
    ] },
    { label: 'Edit', items: [
      textItem('Undo', 'undo', 'Ctrl+Z'),
      textItem('Redo', 'redo', 'Ctrl+Y'),
      '-',
      ...clipItems(),
      '-',
      textItem('Find', 'actions.find', 'Ctrl+F'),
      textItem('Replace', 'editor.action.startFindReplaceAction', 'Ctrl+H'),
      cmd('findInFiles', 'Find in Files'),
      '-',
      textItem('Toggle Line Comment', 'editor.action.commentLine', 'Ctrl+/'),
      textItem('Select All', 'editor.action.selectAll', 'Ctrl+A'),
      textItem('Expand Selection', 'editor.action.smartSelect.expand', 'Shift+Alt+→'),
      textItem('Shrink Selection', 'editor.action.smartSelect.shrink', 'Shift+Alt+←'),
    ] },
    { label: 'View', items: [
      { label: 'Command Palette…', kb: 'Ctrl+Shift+P', run: palette },
      '-',
      cmd('explorer', 'Explorer'),
      cmd('findInFiles', 'Search'),
      cmd('toggleSidebar', 'Sidebar', { checked: sidebarVisible }),
      cmd('terminal', 'Terminal', { checked: panelOpen, hidden: !termEnabled }),
      '-',
      cmd('wrap', 'Word Wrap', { checked: () => editor.getOption(monaco.editor.EditorOption.wordWrap) !== 'off' }),
      cmd('minimap', 'Minimap', { checked: () => editor.getOption(monaco.editor.EditorOption.minimap).enabled }),
      '-',
      textItem('Zoom In', 'editor.action.fontZoomIn', 'Ctrl+Wheel'),
      textItem('Zoom Out', 'editor.action.fontZoomOut'),
      textItem('Reset Zoom', 'editor.action.fontZoomReset'),
    ] },
    { label: 'Go', items: [
      cmd('quickOpen', 'Go to File…'),
      cmd('gotoLine', 'Go to Line…', { enabled: hasText }),
      '-',
      textItem('Next Problem', 'editor.action.marker.next', 'F8'),
      textItem('Previous Problem', 'editor.action.marker.prev', 'Shift+F8'),
    ] },
    ...(termEnabled ? [{ label: 'Terminal', items: [
      cmd('terminal', 'Show Terminal', { checked: panelOpen }),
      '-',
      cmd('termRun', 'Run Active File', { enabled: () => !!runner() }),
      { label: 'Open Active File\'s Folder', enabled: () => !!ws.active, run: () => openInTerminal(ws.active.path.split('/').slice(0, -1).join('/')) },
      '-',
      { label: 'Clear', enabled: () => !!termView && panelOpen(), run: () => termView.clear() },
      { label: 'Kill Terminal', enabled: () => !!termView, run: () => termView.kill() },
    ] }] : []),
    { label: 'Home Assistant', items: [
      cmd('haCheck', 'Check Configuration', ha),
      cmd('haReload', 'Reload All YAML', ha),
      cmd('haRestart', 'Restart Home Assistant…', ha),
      '-',
      cmd('haRefresh', 'Refresh Entities & Actions', ha),
    ] },
    { label: 'Help', items: [
      { label: 'Keyboard Shortcuts', run: showShortcuts },
      { label: 'Documentation', run: () => window.open(DOCS, '_blank', 'noopener') },
      { label: 'Report an Issue', run: () => window.open('https://github.com/0xAHA/tiny_code_studio/issues', '_blank', 'noopener') },
      '-',
      { label: 'About', run: showAbout },
    ] },
  ]);

  // Phones: a long-press in the editor gets our menu, whose Paste works without clipboard
  // access (Monaco's doesn't). Double-tap a word, then Expand Selection to grow it.
  if (isTouch()) {
    longPressMenus(); // iOS never sends contextmenu on its own
    editor.updateOptions({ contextmenu: false });
    editor.onContextMenu(({ event }) => contextMenu(event.posx, event.posy, [
      ...clipItems(),
      '-',
      textItem('Select All', 'editor.action.selectAll'),
      textItem('Expand Selection', 'editor.action.smartSelect.expand'),
      textItem('Shrink Selection', 'editor.action.smartSelect.shrink'),
      '-',
      { label: 'Command Palette', run: palette },
    ]));
  }

  function showShortcuts() {
    const rows = [
      ['Ctrl+S', 'Save'], ['Ctrl+Alt+S', 'Save all'], ['Alt+W', 'Close tab'],
      ['Ctrl+P', 'Quick open a file'], ['Ctrl+Shift+P, F1', 'Command palette'], ['Ctrl+G', 'Go to line'],
      ['Ctrl+F / Ctrl+H', 'Find / replace'], ['Ctrl+Shift+F', 'Search all files'],
      ['Ctrl+Space', 'Entity & action suggestions'], ['Ctrl+/', 'Toggle comment'],
      ['F8', 'Next problem'], ['Ctrl+B', 'Toggle sidebar'], ['Alt+Z', 'Toggle word wrap'], ['F10', 'Open the menu bar'],
      ['Ctrl+`', 'Show / hide the terminal'], ['Ctrl+C / Ctrl+V', 'In the terminal: copy (with a selection) / paste'],
    ];
    dialog({
      title: 'Keyboard shortcuts',
      message: rows.map(([k, d]) => `${k.padEnd(18)}${d}`).join('\n'),
      mono: true,
      buttons: [{ label: 'Close', value: null, kind: 'primary' }],
    });
  }

  function showAbout() {
    const ent = haState.ok ? `connected, ${haState.entities.length} entities` : info.ha ? 'not reachable right now' : 'no Supervisor token';
    dialog({
      title: 'Tiny Code Studio',
      message: `Version ${info.version}\nHome Assistant: ${ent}`,
      buttons: [{ label: 'Close', value: null, kind: 'primary' }],
    });
  }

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

  // ---------------------------------------------------------------- keep the page drawn
  // HA's panel fades the app's frame in once it has loaded, and some phone browsers don't paint
  // what was laid out while it was invisible until something nudges them (opening HA's menu
  // did). So nudge: lay out and repaint after the fade-in, and whenever the page comes back.
  let wasMobile = mobile();
  const relayout = (repaint = false) => {
    for (const node of [document.documentElement, document.body, $('app'), $('workbench')]) {
      node.scrollTop = 0; // a focused field can scroll even an overflow:hidden box
      node.scrollLeft = 0;
    }
    if (mobile() !== wasMobile) {
      wasMobile = mobile();
      if (wasMobile) setSidebar(false); // turned narrow: the sidebar would cover everything
    }
    editor.layout();
    editor.render(true);
    termView?.fitSoon();
    if (!repaint) return;
    const app = $('app');
    app.style.transform = 'translateZ(0)';
    setTimeout(() => { app.style.transform = ''; }, 50);
  };
  for (const ms of [300, 900, 2000]) setTimeout(() => relayout(true), ms);
  window.addEventListener('pageshow', () => relayout(true));
  window.addEventListener('focus', () => relayout(true));
  document.addEventListener('visibilitychange', () => document.hidden || relayout(true));
  window.addEventListener('resize', () => relayout());
  window.addEventListener('orientationchange', () => setTimeout(() => relayout(true), 300));

  // ---------------------------------------------------------------- go
  await explorer.init(info.roots);
  await ws.restore();
  ws.render();
  if (info.ha) refreshHa();
}

boot();
