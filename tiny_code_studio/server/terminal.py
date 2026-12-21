"""Terminal sessions over WebSockets, standard library only.

Each session is a login shell on a PTY. It outlives the browser tab: when the page
reconnects (reload, phone app back from the background, the HA sidebar switching
panels) it gets the same shell back plus recent output. Sessions nobody is looking
at are closed after IDLE_TIMEOUT.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import pty
import secrets
import signal
import struct
import threading
import time
import warnings

import fcntl
import termios

log = logging.getLogger("tiny_code_studio")

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
SCROLLBACK = 256 * 1024  # bytes of output replayed on reconnect
IDLE_TIMEOUT = 30 * 60  # seconds a session may sit with no browser attached
MAX_SESSIONS = 4
MAX_FRAME = 4 * 1024 * 1024

OP_CONT, OP_TEXT, OP_BIN, OP_CLOSE, OP_PING, OP_PONG = 0x0, 0x1, 0x2, 0x8, 0x9, 0xA


# --------------------------------------------------------------------------- WebSocket


class WebSocket:
    """Just enough RFC 6455 for one browser talking to us through the ingress proxy."""

    def __init__(self, rfile, wfile):
        self.rfile = rfile
        self.wfile = wfile
        self.lock = threading.Lock()
        self.closed = False

    @staticmethod
    def accept_key(key: str) -> str:
        return base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()

    def _read(self, n: int) -> bytes:
        data = self.rfile.read(n)
        if len(data) < n:
            raise ConnectionError("socket closed")
        return data

    def recv(self) -> tuple[int, bytes]:
        """Next whole message as (opcode, payload). Answers pings; raises on close."""
        message = bytearray()
        opcode = None
        while True:
            b1, b2 = self._read(2)
            fin, op = b1 & 0x80, b1 & 0x0F
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack(">H", self._read(2))[0]
            elif length == 127:
                length = struct.unpack(">Q", self._read(8))[0]
            if length > MAX_FRAME:
                raise ConnectionError("frame too large")
            mask = self._read(4) if b2 & 0x80 else None
            data = self._read(length)
            if mask and length:
                key = (mask * (length // 4 + 1))[:length]
                data = (int.from_bytes(data, "big") ^ int.from_bytes(key, "big")).to_bytes(length, "big")
            if op == OP_CLOSE:
                self.close()
                raise ConnectionError("closed by peer")
            if op == OP_PING:
                self.send(data, OP_PONG)
                continue
            if op == OP_PONG:
                continue
            if op != OP_CONT:
                opcode = op
            message += data
            if len(message) > MAX_FRAME:
                raise ConnectionError("message too large")
            if fin:
                return opcode or OP_BIN, bytes(message)

    def send(self, data: bytes, op: int = OP_BIN) -> None:
        n = len(data)
        if n < 126:
            header = struct.pack(">BB", 0x80 | op, n)
        elif n < 65536:
            header = struct.pack(">BBH", 0x80 | op, 126, n)
        else:
            header = struct.pack(">BBQ", 0x80 | op, 127, n)
        with self.lock:
            if self.closed and op != OP_CLOSE:
                raise ConnectionError("closed")
            self.wfile.write(header + data)

    def send_json(self, obj) -> None:
        self.send(json.dumps(obj).encode(), OP_TEXT)

    def close(self, code: int = 1000, reason: str = "") -> None:
        if self.closed:
            return
        try:
            self.send(struct.pack(">H", code) + reason.encode()[:120], OP_CLOSE)
        except OSError:
            pass
        self.closed = True


# --------------------------------------------------------------------------- sessions


class Session:
    def __init__(self, argv: list[str], cwd: str, env: dict[str, str], cols: int, rows: int):
        self.id = secrets.token_urlsafe(16)
        self.lock = threading.Lock()
        self.buf = bytearray()
        self.ws: WebSocket | None = None
        self.idle_since = time.monotonic()
        self.exit_code: int | None = None
        # The server has threads, so Python warns about fork(); the child execs straight away.
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            pid, fd = pty.fork()
        if pid == 0:  # child: become the shell, never return into the server
            try:
                os.chdir(cwd)
            except OSError:
                pass
            # Python ignores SIGPIPE ("cmd | head" would then print "Broken pipe"), and a server
            # started in the background ignores Ctrl+C. The shell and its commands inherit what
            # is ignored, so hand them the defaults.
            for sig in (signal.SIGPIPE, signal.SIGINT, signal.SIGQUIT, signal.SIGXFSZ):
                try:
                    signal.signal(sig, signal.SIG_DFL)
                except (OSError, ValueError):
                    pass
            try:
                os.execvpe(argv[0], argv, env)
            finally:
                os._exit(127)
        self.pid, self.fd = pid, fd
        self.resize(cols, rows)
        threading.Thread(target=self._pump, name=f"term-{self.id[:6]}", daemon=True).start()
        log.info("Terminal %s started (%s, pid %d)", self.id[:6], argv[0], pid)

    @property
    def alive(self) -> bool:
        return self.exit_code is None

    def resize(self, cols: int, rows: int) -> None:
        cols, rows = max(2, min(int(cols), 1000)), max(1, min(int(rows), 500))
        try:
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        except OSError:
            pass

    def write(self, data: bytes) -> None:
        while data and self.alive:
            try:
                n = os.write(self.fd, data)
            except OSError:
                return
            data = data[n:]

    def attach(self, ws: WebSocket) -> None:
        with self.lock:
            old, self.ws = self.ws, ws
            ws.send_json({"type": "session", "id": self.id})
            if self.buf:
                ws.send(bytes(self.buf))
        if old:  # same shell opened somewhere else (another tab or device): hand it over
            try:
                old.send_json({"type": "taken"})
                old.close(4001, "opened elsewhere")
            except OSError:
                pass

    def detach(self, ws: WebSocket) -> None:
        with self.lock:
            if self.ws is ws:
                self.ws = None
                self.idle_since = time.monotonic()

    def kill(self) -> None:
        for sig in (signal.SIGHUP, signal.SIGKILL):
            try:
                os.killpg(self.pid, sig)
            except OSError:
                return
            for _ in range(20):
                if not self.alive:
                    return
                time.sleep(0.05)

    def _pump(self) -> None:
        while True:
            try:
                data = os.read(self.fd, 65536)
            except OSError:  # EIO once the shell has gone
                data = b""
            if not data:
                break
            with self.lock:
                self.buf += data
                if len(self.buf) > SCROLLBACK:
                    del self.buf[: len(self.buf) - SCROLLBACK]
                ws = self.ws
            if ws:
                try:
                    ws.send(data)
                except OSError:
                    self.detach(ws)
        try:
            _, status = os.waitpid(self.pid, 0)
            code = os.waitstatus_to_exitcode(status)
        except ChildProcessError:
            code = -1
        os.close(self.fd)
        with SESSIONS_LOCK:
            SESSIONS.pop(self.id, None)
        with self.lock:
            self.exit_code = code
            ws = self.ws
        log.info("Terminal %s ended (exit %s)", self.id[:6], code)
        if ws:
            try:
                ws.send_json({"type": "exit", "code": code})
                ws.close(1000, "shell exited")
            except OSError:
                pass


SESSIONS: dict[str, Session] = {}
SESSIONS_LOCK = threading.Lock()


def _reaper() -> None:
    while True:
        time.sleep(60)
        now = time.monotonic()
        with SESSIONS_LOCK:
            stale = [s for s in SESSIONS.values() if s.ws is None and now - s.idle_since > IDLE_TIMEOUT]
        for s in stale:
            log.info("Terminal %s closed after %d idle minutes", s.id[:6], IDLE_TIMEOUT // 60)
            s.kill()


threading.Thread(target=_reaper, name="term-reaper", daemon=True).start()


def _new_session(argv, cwd, env, cols, rows) -> Session:
    with SESSIONS_LOCK:
        if len(SESSIONS) >= MAX_SESSIONS:
            idle = sorted((s for s in SESSIONS.values() if s.ws is None), key=lambda s: s.idle_since)
            victim = idle[0] if idle else None
        else:
            victim = None
    if victim:
        victim.kill()
    with SESSIONS_LOCK:
        if len(SESSIONS) >= MAX_SESSIONS:
            raise RuntimeError(f"Already {MAX_SESSIONS} terminals open - close one first")
        s = Session(argv, cwd, env, cols, rows)
        SESSIONS[s.id] = s
    return s


def serve(handler, q: dict, argv: list[str], cwd: str, env: dict[str, str]) -> None:
    """Upgrade an HTTP request to a WebSocket and run a terminal over it until it closes."""
    key = handler.headers.get("Sec-WebSocket-Key", "")
    handler.send_response(101, "Switching Protocols")
    handler.send_header("Upgrade", "websocket")
    handler.send_header("Connection", "Upgrade")
    handler.send_header("Sec-WebSocket-Accept", WebSocket.accept_key(key))
    handler.end_headers()
    handler.close_connection = True
    ws = WebSocket(handler.rfile, handler.wfile)

    cols, rows = int(q.get("cols") or 80), int(q.get("rows") or 24)
    with SESSIONS_LOCK:
        session = SESSIONS.get(q.get("session") or "")
    try:
        if session is None or not session.alive:
            session = _new_session(argv, cwd, env, cols, rows)
        else:
            session.resize(cols, rows)
        session.attach(ws)
    except (RuntimeError, OSError) as err:
        try:
            ws.send_json({"type": "error", "message": str(err)})
            ws.close(1011, "no terminal")
        except OSError:
            pass
        return

    try:
        while True:
            op, data = ws.recv()
            if op == OP_BIN:
                session.write(data)
                continue
            text = data.decode("utf-8", "replace")
            kind, body = text[:1], text[1:]
            if kind == "0":  # keystrokes / paste
                session.write(body.encode())
            elif kind == "1":  # resize "cols,rows"
                c, _, r = body.partition(",")
                if c.isdigit() and r.isdigit():
                    session.resize(int(c), int(r))
            elif kind == "3":  # kill
                session.kill()
            # "2" is a keep-alive ping from the page: nothing to do
    except (ConnectionError, OSError):
        pass
    finally:
        session.detach(ws)
        ws.close()
