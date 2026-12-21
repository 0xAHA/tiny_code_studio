// Monaco, trimmed to what a Home Assistant config folder actually contains.
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/yaml/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/javascript/register';
import 'monaco-editor/languages/definitions/typescript/register';
import 'monaco-editor/languages/definitions/css/register';
import 'monaco-editor/languages/definitions/html/register';
import 'monaco-editor/languages/definitions/markdown/register';
import 'monaco-editor/languages/definitions/shell/register';
import 'monaco-editor/languages/definitions/ini/register';
import 'monaco-editor/languages/definitions/xml/register';
import 'monaco-editor/languages/definitions/dockerfile/register';
import 'monaco-editor/languages/definitions/twig/register'; // close enough to Jinja
import 'monaco-editor/languages/features/json/register';

self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    const file = label === 'json' ? './json.worker.js' : './editor.worker.js';
    const url = new URL(file, import.meta.url);
    url.search = new URL(import.meta.url).search; // same build stamp as main.js
    return new Worker(url, { type: 'module' });
  },
};

const BY_EXT = {
  yaml: 'yaml', yml: 'yaml', json: 'json', py: 'python', js: 'javascript', mjs: 'javascript',
  cjs: 'javascript', ts: 'typescript', css: 'css', html: 'html', htm: 'html', md: 'markdown',
  sh: 'shell', bash: 'shell', ini: 'ini', conf: 'ini', cfg: 'ini', toml: 'ini', properties: 'ini',
  xml: 'xml', svg: 'xml', jinja: 'twig', jinja2: 'twig', j2: 'twig',
};

export function languageFor(path, content = '') {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (/^dockerfile$/i.test(name)) return 'dockerfile';
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  if (BY_EXT[ext]) return BY_EXT[ext];
  // HA's .storage files are JSON without an extension.
  if (path.includes('/.storage/') || /^\s*[{[]/.test(content.slice(0, 200))) return 'json';
  return 'plaintext';
}

export function languageName(id) {
  const lang = monaco.languages.getLanguages().find((l) => l.id === id);
  if (id === 'twig') return 'Jinja';
  return lang?.aliases?.[0] || id;
}

export { monaco };
