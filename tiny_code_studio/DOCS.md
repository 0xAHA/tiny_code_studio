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
- A terminal under the editor (see below)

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
| Ctrl+` | Show or hide the terminal |

## Terminal

Open it with Ctrl+`, the terminal button in the status bar, or the **Terminal** menu.

- It's a bash shell inside this app, starting in `/homeassistant` (the same files the
  editor shows). `ha`, `git`, `curl`, `jq`, `nano` and `python3` are installed, so
  `ha core check`, `ha core logs` or `ha apps restart <slug>` work as they do in the
  Terminal & SSH app.
- **Copy and paste:** select text and press Ctrl+C (or Ctrl+Shift+C) to copy. With no
  selection, Ctrl+C interrupts the running command as usual. Ctrl+V pastes. Right-click
  for Copy, Paste, Select All, Copy Text…, Clear and Kill.
- **It keeps running.** Hiding the panel, reloading the page or switching to another Home
  Assistant page doesn't stop the shell; coming back reconnects with the recent output. A
  terminal nobody has looked at for 30 minutes is closed. Restarting the app ends it.
- **Run Active File** (Terminal menu) runs the open `.py` file with `python3` or `.sh`
  file with `bash`. Right-click a folder in the file tree for **Open in Terminal**.
- On a phone there's an extra row of keys: Esc, Tab, Ctrl+C, the arrows, Copy and Paste.
  Swipe to scroll back through the output (in `less` or `nano` a swipe moves through the file).
  A terminal can't be selected by touch, so **Copy** shows its text in a plain box: long-press
  to select, then Copy (nothing selected copies it all). Long-press the terminal, the editor,
  a file or a tab for its menu. **Paste** opens a box to long-press
  and Paste into, because phones and the HA app don't let pages read the clipboard.
- Your home folder (`/data/home`: shell history, `.gitconfig`, `.ssh`) survives updates.
  Anything else you install with `apk` or `pip` is gone after an update or restart.
- The terminal needs the app's Supervisor role set to `manager` for the `ha` command, like
  the official Terminal & SSH app. If you'd rather not have a terminal, switch off the
  **Terminal** option.

## Folders

The app can see `homeassistant` (your config), `app_configs` (other apps' settings), `share`
and `ssl`. It only works through the Home Assistant sidebar and is limited to admins.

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

There's no Git panel, debugger or VS Code extension marketplace (`git` works in the
terminal). If you need those, use the full Studio Code Server.
