// The terminal panel's insides: xterm.js on a WebSocket to the app's shell.
// Built as its own file and loaded on demand, so people who never open a terminal never
// download it. It gets ui.js helpers handed in (a second copy would have its own menu state).
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';

const THEMES = {
  dark: {
    background: '#1e1e1e', foreground: '#cccccc', cursor: '#aeafad', selectionBackground: '#264f78',
    black: '#000000', red: '#cd3131', green: '#0dbc79', yellow: '#e5e510', blue: '#2472c8', magenta: '#bc3fbc', cyan: '#11a8cd', white: '#e5e5e5',
    brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b', brightYellow: '#f5f543', brightBlue: '#3b8eea', brightMagenta: '#d670d6', brightCyan: '#29b8db', brightWhite: '#e5e5e5',
  },
  light: {
    background: '#ffffff', foreground: '#3b3b3b', cursor: '#000000', selectionBackground: '#add6ff',
    black: '#000000', red: '#cd3131', green: '#00bc00', yellow: '#949800', blue: '#0451a5', magenta: '#bc05bc', cyan: '#0598bc', white: '#555555',
    brightBlack: '#666666', brightRed: '#cd3131', brightGreen: '#14ce14', brightYellow: '#b5ba00', brightBlue: '#0451a5', brightMagenta: '#bc05bc', brightCyan: '#0598bc', brightWhite: '#a5a5a5',
  },
};

const SESSION_KEY = 'tcs.termSession';

export class TerminalView {
  constructor(host, { fontSize = 13, dark = true, ui }) {
    this.host = host;
    this.ui = ui; // { contextMenu, copyText, copySheet, readClipboard, toast }
    this.term = new Terminal({
      fontFamily: getComputedStyle(document.body).getPropertyValue('--mono').trim() || 'monospace',
      fontSize,
      cursorBlink: true,
      scrollback: 5000,
      macOptionIsMeta: true,
      theme: THEMES[dark ? 'dark' : 'light'],
    });
    this.fit = new FitAddon();
    this.term.loadAddon(this.fit);
    this.term.loadAddon(new WebLinksAddon((e, uri) => window.open(uri, '_blank', 'noopener')));
    this.term.open(host);
    this.term.attachCustomKeyEventHandler((e) => this.keys(e));
    this.term.onData((d) => this.send(`0${d}`));
    this.term.onResize(({ cols, rows }) => this.send(`1${cols},${rows}`));
    host.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.menu(e.clientX, e.clientY);
    });
    this.resizer = new ResizeObserver(() => this.fitSoon());
    this.resizer.observe(host);
    this.touchScroll();
    this.retry = 0;
    this.ended = false;
    this.fitNow();
    this.connect();
    this.keepalive = setInterval(() => this.send('2'), 25000);
  }

  // ------------------------------------------------------------ connection

  connect(fresh = false) {
    if (fresh) localStorage.removeItem(SESSION_KEY);
    const params = new URLSearchParams({
      session: localStorage.getItem(SESSION_KEY) || '',
      cols: this.term.cols,
      rows: this.term.rows,
    });
    const url = new URL(`api/term?${params}`, location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.ended = false;
    let replaying = true;
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') {
        this.term.write(new Uint8Array(e.data));
        return;
      }
      const msg = JSON.parse(e.data);
      if (msg.type === 'session') {
        this.retry = 0;
        localStorage.setItem(SESSION_KEY, msg.id);
        // The server replays recent output next; start from a clean screen so nothing doubles up.
        if (replaying) this.term.reset();
        replaying = false;
        // Resizes made while connecting were dropped: tell the shell the real size now.
        this.fitNow();
        this.send(`1${this.term.cols},${this.term.rows}`);
      } else if (msg.type === 'exit') {
        this.end(msg.code === 0 ? 'Shell exited' : 'Terminal closed');
      } else if (msg.type === 'taken') {
        this.end('This terminal was opened in another tab or device');
      } else if (msg.type === 'error') {
        this.end(msg.message);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.disposed || this.ended) return;
      // Dropped (network, HA restarting the proxy, phone asleep): keep the shell, reconnect.
      const delay = Math.min(10000, 500 * 2 ** this.retry++);
      this.term.write(`\r\n\x1b[2m[connection lost, reconnecting…]\x1b[0m`);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }

  end(reason) {
    this.ended = true;
    localStorage.removeItem(SESSION_KEY);
    this.term.write(`\r\n\x1b[2m[${reason}. Press Enter for a new terminal.]\x1b[0m\r\n`);
  }

  send(data) {
    if (this.ended) {
      if (data === '0\r') this.connect(true);
      return;
    }
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(data);
  }

  // ------------------------------------------------------------ actions

  input(text) {
    if (this.ended) this.connect(true);
    this.term.focus();
    // Give a fresh connection a moment before typing into it.
    const go = () => this.send(`0${text}`);
    if (this.ws?.readyState === WebSocket.OPEN) go();
    else this.ws?.addEventListener('open', () => setTimeout(go, 150), { once: true });
  }

  run(command) {
    this.input(`${command}\r`);
  }

  kill() {
    if (this.ended) this.connect(true);
    else this.send('3');
  }

  clear() {
    this.term.clear();
    this.term.focus();
  }

  async copy() {
    const text = this.term.getSelection();
    if (!text) return;
    if (!(await this.ui.copyText(text))) this.ui.toast('The browser blocked copying here', 'warn');
    this.term.clearSelection();
    this.term.focus();
  }

  /** Scrollback and screen as plain text, with wrapped lines joined back up. */
  text() {
    const buf = this.term.buffer.active;
    const lines = [];
    let cur = null;
    for (let i = 0; i < buf.length; i++) {
      const line = buf.getLine(i);
      if (!line) continue;
      const part = line.translateToString(false);
      if (line.isWrapped && cur !== null) {
        cur += part;
      } else {
        if (cur !== null) lines.push(cur.trimEnd());
        cur = part;
      }
    }
    if (cur !== null) lines.push(cur.trimEnd());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join('\n');
  }

  /** Copying for fingers: xterm can't be selected by touch, a plain text box can. */
  copyText() {
    this.ui.copySheet('Copy from terminal', this.text());
  }

  async paste() {
    const text = await this.ui.readClipboard('Paste into terminal');
    if (text) this.term.paste(text);
    this.term.focus();
  }

  menu(x, y) {
    this.ui.contextMenu(x, y, [
      { label: 'Copy', kb: 'Ctrl+C', enabled: () => this.term.hasSelection(), run: () => this.copy() },
      { label: 'Paste', kb: 'Ctrl+V', run: () => this.paste() },
      { label: 'Select All', run: () => this.term.selectAll() },
      { label: 'Copy Text…', run: () => this.copyText() },
      '-',
      { label: 'Clear', run: () => this.clear() },
      { label: this.ended ? 'New Terminal' : 'Kill Terminal', run: () => this.kill() },
    ]);
  }

  /** Ctrl+C copies when text is selected, Ctrl+V pastes. Everything else goes to the shell. */
  keys(e) {
    if (e.type !== 'keydown') return true;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyC' && (e.shiftKey || this.term.hasSelection())) {
      e.preventDefault();
      this.copy();
      return false;
    }
    if (mod && e.code === 'KeyV') return false; // let the browser deliver a real paste event
    if (mod && e.shiftKey && e.code === 'KeyA') {
      this.term.selectAll();
      return false;
    }
    return true;
  }

  /** Keys a phone keyboard doesn't have. */
  key(name) {
    const app = this.term.modes.applicationCursorKeysMode;
    const arrows = { up: 'A', down: 'B', right: 'C', left: 'D' };
    const seq = arrows[name] ? `\x1b${app ? 'O' : '['}${arrows[name]}`
      : { esc: '\x1b', tab: '\t', ctrlc: '\x03', ctrld: '\x04' }[name];
    if (seq) this.send(`0${seq}`);
    this.term.focus();
  }

  // ------------------------------------------------------------ touch

  /**
   * Swipe to scroll. xterm 6 has no touch scrolling (and ignores wheel events made by script),
   * so finger drags are turned into lines here: scrollback normally, arrow keys in full-screen
   * apps such as less or nano, the way a mouse wheel works there. A flick coasts, like the editor.
   */
  touchScroll() {
    const host = this.host;
    let drag = null; // { y, moving } from the first finger down
    let lastY = 0;
    let lastT = 0;
    let speed = 0; // px per ms, positive = towards newer output
    let carry = 0; // pixels not yet worth a whole line
    let fling = 0;
    const scroll = (dy) => {
      const screen = host.querySelector('.xterm-screen');
      const cell = (screen?.getBoundingClientRect().height || 0) / this.term.rows || 17;
      carry += dy;
      const lines = Math.trunc(carry / cell);
      if (!lines) return;
      carry -= lines * cell;
      if (this.term.buffer.active.type === 'alternate') {
        const arrow = `\x1b${this.term.modes.applicationCursorKeysMode ? 'O' : '['}${lines < 0 ? 'A' : 'B'}`;
        this.send(`0${arrow.repeat(Math.min(Math.abs(lines), 40))}`);
      } else {
        this.term.scrollLines(lines);
      }
    };
    const stopFling = () => {
      cancelAnimationFrame(fling);
      fling = 0;
    };
    host.addEventListener('touchstart', (e) => {
      stopFling();
      carry = 0;
      drag = e.touches.length === 1 ? { y: e.touches[0].clientY, moving: false } : null;
    }, { passive: true });
    host.addEventListener('touchmove', (e) => {
      if (!drag || e.touches.length !== 1) return;
      const y = e.touches[0].clientY;
      if (!drag.moving) {
        if (Math.abs(y - drag.y) < 8) return; // still a tap or a long-press
        drag.moving = true;
        lastY = y;
        lastT = e.timeStamp;
        speed = 0;
      }
      if (e.cancelable) e.preventDefault();
      const dy = lastY - y;
      const dt = Math.max(1, e.timeStamp - lastT);
      speed = 0.8 * (dy / dt) + 0.2 * speed;
      lastY = y;
      lastT = e.timeStamp;
      if (dy) scroll(dy);
    }, { passive: false });
    host.addEventListener('touchend', (e) => {
      const flick = drag?.moving && e.timeStamp - lastT < 80 && Math.abs(speed) > 0.3;
      drag = null;
      if (!flick) return;
      let v = speed;
      let prev = performance.now();
      const step = (now) => {
        const dt = Math.min(50, now - prev);
        prev = now;
        v *= 0.996 ** dt; // about half the speed every 170 ms
        if (Math.abs(v) < 0.05) {
          fling = 0;
          return;
        }
        scroll(v * dt);
        fling = requestAnimationFrame(step);
      };
      fling = requestAnimationFrame(step);
    });
    host.addEventListener('touchcancel', () => {
      drag = null;
    });
  }

  // ------------------------------------------------------------ looks

  setTheme(dark) {
    this.term.options.theme = THEMES[dark ? 'dark' : 'light'];
  }

  fitNow() {
    if (!this.host.offsetParent) return; // hidden: keep the last size
    try {
      this.fit.fit();
    } catch {
      // not laid out yet
    }
  }

  fitSoon() {
    cancelAnimationFrame(this.fitFrame);
    this.fitFrame = requestAnimationFrame(() => this.fitNow());
  }

  focus() {
    this.fitNow();
    this.term.focus();
  }
}
