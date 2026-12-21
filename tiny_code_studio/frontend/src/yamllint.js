// YAML syntax checking in the browser, using HA's custom tags so !include & co. aren't flagged.
import { load, Schema, YAML11_SCHEMA, defineScalarTag } from 'js-yaml';
import { monaco } from './monaco.js';

const HA_TAGS = [
  '!include', '!include_dir_list', '!include_dir_named', '!include_dir_merge_list',
  '!include_dir_merge_named', '!secret', '!env_var', '!input',
];

const schema = new Schema([
  ...YAML11_SCHEMA.tags, // HA uses PyYAML, which speaks YAML 1.1 (on/off/yes/no are booleans)
  ...HA_TAGS.map((t) => defineScalarTag(t, { resolve: (s) => s, identify: () => false })),
]);

const OWNER = 'yaml-lint';

export function lintYaml(model) {
  const text = model.getValue();
  const markers = [];
  try {
    load(text, { schema });
  } catch (err) {
    const line = (err.mark?.line ?? 0) + 1;
    const col = (err.mark?.column ?? 0) + 1;
    const lineLen = model.getLineMaxColumn(Math.min(line, model.getLineCount()));
    markers.push({
      severity: monaco.MarkerSeverity.Error,
      message: err.reason || String(err.message || err),
      source: 'YAML',
      startLineNumber: line,
      startColumn: col,
      endLineNumber: line,
      endColumn: Math.max(col + 1, lineLen),
    });
  }
  monaco.editor.setModelMarkers(model, OWNER, markers);
  return markers.length;
}

export function clearLint(model) {
  monaco.editor.setModelMarkers(model, OWNER, []);
}
