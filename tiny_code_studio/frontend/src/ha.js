// Home Assistant smarts: entity/action completion, hovers, !secret names, !include links,
// unknown-entity hints, and the check/reload/restart buttons.
import { api, dirname, normalize } from './api.js';
import { monaco } from './monaco.js';
import { dialog, toast } from './ui.js';

const LANGS = ['yaml', 'twig'];
const TOKEN_CH = /[a-z0-9_.]/i;
const ENTITY_RE = /\b([a-z_][a-z0-9_]*)\.([a-z0-9_]+)\b/g;
const HINT_OWNER = 'ha-entities';
const FILE_EXTS = new Set(['yaml', 'yml', 'json', 'py', 'js', 'txt', 'md', 'log', 'db', 'png', 'jpg', 'jpeg', 'svg', 'css', 'html', 'mp3', 'wav']);

const state = {
  entities: [], byId: new Map(), domains: new Set(),
  services: [], svcById: new Map(),
  secrets: [],
  loadedAt: 0, loading: null, ok: null, error: '',
};
const listeners = new Set();
export const onHaChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn(state));
export const haState = state;

export async function refresh(force = false) {
  if (state.loading) return state.loading;
  if (!force && Date.now() - state.loadedAt < 30000) return state;
  state.loading = (async () => {
    try {
      const [entities, services, secrets] = await Promise.all([
        api.ha.entities(force), state.services.length && !force ? state.services : api.ha.services(), api.ha.secrets(),
      ]);
      state.entities = entities;
      state.byId = new Map(entities.map((e) => [e.id, e]));
      state.domains = new Set(entities.map((e) => e.id.split('.')[0]));
      state.services = services;
      state.svcById = new Map(services.map((s) => [s.id, s]));
      state.secrets = secrets;
      state.ok = true;
      state.error = '';
    } catch (err) {
      state.ok = false;
      state.error = err.message;
    } finally {
      state.loadedAt = Date.now();
      state.loading = null;
      emit();
    }
    return state;
  })();
  return state.loading;
}

function tokenAt(model, position) {
  const line = model.getLineContent(position.lineNumber);
  let s = position.column - 1;
  let e = s;
  while (s > 0 && TOKEN_CH.test(line[s - 1])) s--;
  while (e < line.length && TOKEN_CH.test(line[e])) e++;
  return { text: line.slice(s, e), start: s + 1, end: e + 1 };
}

const fmtState = (e) => `${e.state}${e.unit ? ` ${e.unit}` : ''}`;

function entityItems(range) {
  const K = monaco.languages.CompletionItemKind;
  return state.entities.map((e) => ({
    label: { label: e.id, description: e.name },
    kind: K.Variable,
    insertText: e.id,
    filterText: e.id,
    detail: `${e.name || e.id} — ${fmtState(e)}`,
    range,
  }));
}

function serviceItems(range) {
  const K = monaco.languages.CompletionItemKind;
  return state.services.map((s) => ({
    label: { label: s.id, description: s.name },
    kind: K.Function,
    insertText: s.id,
    filterText: s.id,
    detail: s.name || s.id,
    documentation: [s.description, s.fields.length ? `Fields: ${s.fields.join(', ')}` : ''].filter(Boolean).join('\n\n'),
    range,
  }));
}

export function registerHaProviders(openPath) {
  for (const lang of LANGS) {
    monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['.'],
      async provideCompletionItems(model, position) {
        if (state.ok === null || Date.now() - state.loadedAt > 60000) await refresh();
        if (!state.ok) return { suggestions: [] };
        const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
        if (/(^|\s)#/.test(before) && !/["'].*#/.test(before)) return { suggestions: [] };

        const secret = before.match(/!secret\s+([\w-]*)$/);
        if (secret) {
          const range = new monaco.Range(position.lineNumber, position.column - secret[1].length, position.lineNumber, position.column);
          return {
            suggestions: state.secrets.map((k) => ({
              label: k, kind: monaco.languages.CompletionItemKind.Constant, insertText: k, detail: 'secrets.yaml', range,
            })),
          };
        }

        const typed = before.match(/[a-z0-9_.]*$/i)[0];
        const range = new monaco.Range(position.lineNumber, position.column - typed.length, position.lineNumber, position.column);
        if (/^\s*-?\s*(action|service)\s*:\s*["']?[a-z0-9_.]*$/i.test(before)) {
          return { suggestions: serviceItems(range) };
        }
        // Looks like we're typing a key: let the normal word suggestions handle it.
        if (lang === 'yaml' && !before.includes(':') && !/^\s*-\s/.test(before) && !typed.includes('.')) {
          return { suggestions: [] };
        }
        return { suggestions: entityItems(range) };
      },
    });

    monaco.languages.registerHoverProvider(lang, {
      provideHover(model, position) {
        const t = tokenAt(model, position);
        const range = new monaco.Range(position.lineNumber, t.start, position.lineNumber, t.end);
        const e = state.byId.get(t.text);
        if (e) {
          return {
            range,
            contents: [
              { value: `**${e.name || e.id}**` },
              { value: `\`${e.id}\`  \nstate: **${fmtState(e)}**` },
            ],
          };
        }
        const s = state.svcById.get(t.text);
        if (s) {
          return {
            range,
            contents: [
              { value: `**${s.name || s.id}** \`${s.id}\`` },
              ...(s.description ? [{ value: s.description }] : []),
              ...(s.fields.length ? [{ value: `Fields: ${s.fields.map((f) => `\`${f}\``).join(', ')}` }] : []),
            ],
          };
        }
        return null;
      },
    });
  }

  // Ctrl/Cmd+click on `!include foo.yaml` (and the dir variants) opens the target.
  monaco.languages.registerLinkProvider('yaml', {
    provideLinks(model) {
      const links = [];
      const base = dirname(model.uri.path.slice(1));
      const re = /!(include(?:_dir_\w+)?)\s+["']?([^\s"'#]+)/g;
      for (let n = 1; n <= model.getLineCount(); n++) {
        const line = model.getLineContent(n);
        if (!line.includes('!include')) continue;
        let m;
        re.lastIndex = 0;
        while ((m = re.exec(line))) {
          const start = m.index + m[0].length - m[2].length + 1;
          const target = normalize(`${base}/${m[2]}`);
          links.push({
            range: new monaco.Range(n, start, n, start + m[2].length),
            url: monaco.Uri.from({ scheme: 'tcs-open', path: `/${target}`, query: m[1] === 'include' ? 'file' : 'dir' }),
            tooltip: m[1] === 'include' ? 'Open file' : 'Reveal folder',
          });
        }
      }
      return { links };
    },
  });
  monaco.editor.registerLinkOpener({
    open(uri) {
      if (uri.scheme !== 'tcs-open') return false;
      openPath(uri.path.slice(1), uri.query === 'dir');
      return true;
    },
  });
}

/** Gentle blue squiggles under entity IDs that don't exist (only for domains HA knows). */
export function hintUnknownEntities(model) {
  if (!state.ok || !LANGS.includes(model.getLanguageId())) {
    monaco.editor.setModelMarkers(model, HINT_OWNER, []);
    return;
  }
  const markers = [];
  const lines = model.getLinesContent();
  for (let i = 0; i < lines.length && markers.length < 200; i++) {
    const line = lines[i];
    if (!line.includes('.')) continue;
    const hash = line.search(/(^|\s)#/);
    ENTITY_RE.lastIndex = 0;
    let m;
    while ((m = ENTITY_RE.exec(line))) {
      if (hash >= 0 && m.index > hash) break;
      const id = m[0];
      if (!state.domains.has(m[1]) || state.byId.has(id) || state.svcById.has(id)) continue;
      if (line[m.index + id.length] === '.' || line[m.index - 1] === '.') continue; // attr paths
      if (FILE_EXTS.has(m[2]) || line[m.index - 1] === '/') continue; // sensor.yaml, www/light.png
      markers.push({
        severity: monaco.MarkerSeverity.Info,
        message: `Unknown entity: ${id}`,
        source: 'Home Assistant',
        startLineNumber: i + 1, startColumn: m.index + 1,
        endLineNumber: i + 1, endColumn: m.index + id.length + 1,
      });
    }
  }
  monaco.editor.setModelMarkers(model, HINT_OWNER, markers);
}

// ---------------------------------------------------------------- actions

async function busy(btn, fn) {
  btn?.classList.add('busy');
  try {
    return await fn();
  } finally {
    btn?.classList.remove('busy');
  }
}

const btn = (name) => document.querySelector(`#ha-actions [data-ha="${name}"]`);

export async function checkConfig({ quietIfValid = false } = {}) {
  return busy(btn('check'), async () => {
    try {
      const res = await api.ha.check();
      if (res?.result === 'valid') {
        if (!quietIfValid) toast(res.warnings ? `Configuration valid, with warnings:\n${res.warnings}` : 'Configuration valid ✓', res.warnings ? 'warn' : 'ok');
        return true;
      }
      await dialog({
        title: 'Configuration invalid',
        message: res?.errors || 'Home Assistant reported the configuration as invalid.',
        mono: true,
        buttons: [{ label: 'Close', value: true, kind: 'primary' }],
      });
      return false;
    } catch (err) {
      toast(`Config check failed: ${err.message}`, 'error', 6000);
      return false;
    }
  });
}

export async function reloadYaml() {
  return busy(btn('reload'), async () => {
    try {
      await api.ha.reload();
      toast('Reloaded all YAML configuration', 'ok');
      refresh(true);
    } catch (err) {
      toast(`Reload failed: ${err.message}`, 'error', 6000);
    }
  });
}

export async function restartHa() {
  const valid = await checkConfig({ quietIfValid: true });
  const choice = await dialog({
    title: 'Restart Home Assistant?',
    message: valid
      ? 'Configuration checks out. Home Assistant will be unavailable for a moment.'
      : 'The configuration check did not pass. Restarting now may leave Home Assistant in safe mode.',
    buttons: [
      { label: 'Cancel', value: false },
      { label: valid ? 'Restart' : 'Restart anyway', value: true, kind: 'danger' },
    ],
  });
  if (!choice) return;
  await busy(btn('restart'), async () => {
    try {
      await api.ha.restart();
      toast('Restarting Home Assistant…', 'info', 6000);
    } catch (err) {
      // The connection often drops mid-restart; that's success in disguise.
      toast(err.status === 502 ? 'Restart requested' : `Restart failed: ${err.message}`, err.status === 502 ? 'info' : 'error');
    }
  });
}
