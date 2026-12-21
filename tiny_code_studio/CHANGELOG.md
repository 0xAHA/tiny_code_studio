# Changelog

## 0.1.0

- First release.
- Monaco editor (0.58) with tabs, a file tree, quick open, command palette and search across files.
- Home Assistant support: YAML checking with HA's custom tags, entity, action and `!secret`
  autocomplete, entity hovers, hints for unknown entities and clickable `!include` links.
- Check config, Reload YAML and Restart (which checks the config first).
- Safe saves: files are written atomically, a save is blocked if the file changed on disk,
  and open tabs pick up changes made outside the editor.
- Python standard library backend, about 18 MB of RAM, ingress only.
