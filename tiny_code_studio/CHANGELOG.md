# Changelog

## 0.2.0

- **Fixed:** the app couldn't reach Home Assistant ("No Home Assistant" in the status bar), so
  entity hints, Check config, Reload YAML and Restart were missing. The base image's init
  clears environment variables before starting the app; the server now reads them from
  where s6 keeps them. The status bar also shows the real version instead of `vdev`.
- **New:** a menu bar (File, Edit, View, Go, Home Assistant, Help), so saving and friends no
  longer need a keyboard. On phones it folds into one ☰ menu. F10 opens it from the keyboard.
- **Fixed:** the editor's right-click menu was see-through. Menus now have a proper
  background, border and shadow in both themes.
- Menus show disabled items, checkmarks (word wrap, minimap, sidebar) and work with the arrow keys.

## 0.1.1

- Removed the deprecated `build.yaml`. The Dockerfile now builds on Home Assistant's
  multi-arch `base-python` image and sets its own labels, which clears the Supervisor's
  deprecation warning. No change to the app itself.

## 0.1.0

- First release.
- Monaco editor (0.58) with tabs, a file tree, quick open, command palette and search across files.
- Home Assistant support: YAML checking with HA's custom tags, entity, action and `!secret`
  autocomplete, entity hovers, hints for unknown entities and clickable `!include` links.
- Check config, Reload YAML and Restart (which checks the config first).
- Safe saves: files are written atomically, a save is blocked if the file changed on disk,
  and open tabs pick up changes made outside the editor.
- Python standard library backend, about 18 MB of RAM, ingress only.
