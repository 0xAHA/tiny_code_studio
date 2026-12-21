# Tiny Code Studio

A VS Code-style editor for your Home Assistant config. It's built on Monaco, the editor core
inside VS Code, and uses about 20 MB of RAM. The full VS Code server usually needs 400 MB or more.

## How it stays small

The heavy lifting (syntax highlighting, YAML checks, autocomplete) runs in your browser.
The app itself is a single Python file with no dependencies. It serves the editor, reads and
writes files, and passes a few requests on to Home Assistant. When nobody is editing, it uses
no CPU.

## What you get

- A menu bar (File, Edit, View, Go, Home Assistant, Help). On a phone it folds into one ☰ menu
- Tabs, a file tree, multi-cursor editing, find and replace, minimap, folding, sticky scroll
- YAML checking that understands `!include`, `!secret`, `!input` and the rest
- Autocomplete for entity IDs and actions, with friendly names and live states. Hover an entity to see its state
- `!secret` autocomplete that lists only the key names. Secret values never reach the browser
- Ctrl/Cmd+click on an `!include` to open that file
- Unknown entity IDs get a blue squiggle (for example `light.kitchn`)
- **Check config**, **Reload YAML** and **Restart** buttons. Restart runs a config check first
- If Home Assistant changes an open file (for example, saving an automation in the UI), the
  tab reloads. If you have unsaved changes, it warns you instead of overwriting them
- Upload files by dragging them onto the file tree. Images open in a preview tab

## Shortcuts

| Keys | Does |
| --- | --- |
| Ctrl+P | Quick open (`>` for commands, `:` for a line number) |
| Ctrl+Shift+P / F1 | Command palette |
| Ctrl+S / Ctrl+Alt+S | Save / save all |
| Ctrl+Shift+F | Search all files |
| Ctrl+Space | Suggestions (entities, actions, secrets) |
| Ctrl+B | Toggle the sidebar |
| Alt+W | Close the tab |
| Alt+Z | Toggle word wrap |
| F10 | Open the menu bar (then the arrow keys) |

## Folders

The app can see `homeassistant` (your config), `addon_configs`, `share` and `ssl`. It only
works through the Home Assistant sidebar and is limited to admins.

## Options

| Option | Default | |
| --- | --- | --- |
| `theme` | `auto` | `auto`, `dark` or `light` |
| `font_size` | `14` | Editor font size |
| `minimap` | `true` | Code overview strip (hidden on phones) |
| `word_wrap` | `false` | Wrap long lines |
| `tab_size` | `2` | Indent width for new files |
| `search_exclude` | see config | Globs skipped by quick open and search, e.g. `www/community/*` |
| `log_level` | `info` | |

## What it doesn't do

There's no terminal, Git integration or VS Code extension marketplace. If you need those,
use the full Studio Code Server.
