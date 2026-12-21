# Changelog

## 0.3.4

- **New:** swipe to scroll the terminal on phones and tablets, with flicks that coast like
  the editor's. In full-screen programs such as `less` or `nano`, a swipe moves through
  the file instead (it sends arrow keys, as a mouse wheel does there).
- **Fixed:** on phones the app could stay half-drawn until HA's ☰ menu was opened. Once
  HA has faded the app in, it now lays itself out and repaints, and again whenever you come
  back to it. Turning the window narrow also folds the sidebar away.

## 0.3.3

- **Fixed:** after an update, phones could keep running the previous version's code for up
  to a week (the app's JavaScript was cached for 7 days under the same name), so new
  buttons like the terminal's Copy key did nothing. Each build now gets its own file
  addresses, and anything else is checked with the server on every load.
- **Fixed:** long-press did nothing on iPhones and iPads (iOS never tells web pages about
  it). A press held still for half a second now opens the editor, terminal, file and tab
  menus there. Android was already fine and doesn't get a second menu.
- **Fixed:** copying on iOS. The copy now happens during the tap itself, which iOS insists
  on; before, it ran a moment later and could be refused.

## 0.3.2

- **Fixed:** copy and paste on phones. The terminal gets a **Copy** key that shows its text in a
  plain box you can long-press select, and **Paste** opens a box to paste into, since phones
  and the HA app don't let pages read the clipboard. The editor's Edit menu Cut, Copy and
  Paste work the same way, and a long-press in the editor opens a menu with them.
- **Fixed:** commands in the terminal inherited signals the server ignores, so `cmd | head`
  could print "Broken pipe" errors. They now start with the normal defaults.
- **New:** Edit → Expand Selection / Shrink Selection, handy on a phone: double-tap a word,
  then grow the selection to the line, the block and so on.
- **Changed:** app configs are now mapped with `all_app_configs` (shown as `app_configs`),
  replacing the deprecated `all_addon_configs` the Supervisor warned about.

## 0.3.1

- **Fixed:** `ha` commands in the terminal failed with "no such file or directory". The
  Supervisor tells every app to use its private socket, but the socket file can be
  missing (seen after an app update), and `ha` doesn't fall back by itself. A small
  wrapper now uses the socket only when it exists, and the normal network route with
  the app's token otherwise.

## 0.3.0

- **New:** a terminal panel under the editor (Ctrl+`, the status bar button, or the
  Terminal menu). It opens in your config folder and has the `ha` command, git, curl,
  jq, nano and Python.
  - Copy and paste the way you'd expect: Ctrl+C copies when text is selected (and
    interrupts when nothing is), Ctrl+V pastes, and there's a right-click menu.
  - The shell keeps running when you hide the panel, reload the page or switch away in
    Home Assistant. Coming back reattaches with the recent output.
  - Run the open `.py` or `.sh` file from the Terminal menu, or right-click a folder and
    pick Open in Terminal.
  - Phones get an extra row of keys: Esc, Tab, Ctrl+C, arrows and Paste.
  - Home folder and shell history live in the app's data, so they survive updates.
  - The terminal code downloads only the first time you open it.
- The app now asks for Supervisor access with the `manager` role, which the `ha`
  command needs (the same role as the official Terminal & SSH app). Turn the terminal
  off with the new `terminal` option if you don't want it.
- "Copy path" menu items now work inside Home Assistant's sidebar too.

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
