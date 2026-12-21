"""Tiny Code Studio - a featherweight config editor backend for Home Assistant.

Standard library only. Serves the static frontend, a small file API scoped to
the mapped folders, and a thin proxy to the Home Assistant Core API.
"""

from __future__ import annotations

import fnmatch
import json
import logging
import os
import re
import shutil
import stat
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import terminal

# s6-overlay (Home Assistant's base image init) wipes the environment before it
# starts CMD, keeping a copy here. Without this we'd never see SUPERVISOR_TOKEN.
S6_ENV_DIR = Path("/run/s6/container_environment")


def env(name: str, default: str | None = None) -> str | None:
    value = os.environ.get(name)
    if value is not None:
        return value
    try:
        return (S6_ENV_DIR / name).read_text(encoding="utf-8").rstrip("\n")
    except OSError:
        return default


VERSION = env("TCS_VERSION", "dev")
STATIC_DIR = Path(env("TCS_STATIC") or Path(__file__).parent / "static").resolve()
OPTIONS_FILE = Path(env("TCS_OPTIONS", "/data/options.json"))
PORT = int(env("TCS_PORT", "8099"))

# Folders the app may touch: "label=/path" pairs, comma separated. Missing ones are skipped:
# the Supervisor mounts app configs at /app_configs (older versions: /addon_configs).
DEFAULT_ROOTS = (
    "homeassistant=/homeassistant,app_configs=/app_configs,addon_configs=/addon_configs,"
    "share=/share,ssl=/ssl"
)

# Only the Supervisor ingress proxy may talk to us, unless told otherwise (dev).
INGRESS_IPS = {"172.30.32.2", "127.0.0.1", "::1"}
ALLOW_ALL_CLIENTS = env("TCS_ALLOW_ALL") == "1"

HA_URL = env("TCS_HA_URL", "http://supervisor/core/api").rstrip("/")
HA_TOKEN = env("TCS_HA_TOKEN") or env("SUPERVISOR_TOKEN") or env("HASSIO_TOKEN") or ""

# The terminal's home lives in /data so history, .gitconfig and .ssh survive updates.
TERM_HOME = env("TCS_HOME", "/data/home")

MAX_OPEN_BYTES = 5 * 1024 * 1024
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024
MAX_SEARCH_MATCHES = 2000
MAX_INDEX_FILES = 30000
SEARCH_TIME_BUDGET = 8.0

# Always skipped by quick-open and search (still browsable in the explorer).
HARD_EXCLUDES = {".git", "__pycache__", "node_modules", ".cache", "deps"}
BINARY_EXTS = {
    ".db", ".db-shm", ".db-wal", ".sqlite", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico",
    ".bmp", ".mp3", ".mp4", ".wav", ".ogg", ".flac", ".zip", ".gz", ".tar", ".tgz", ".7z",
    ".bin", ".so", ".pyc", ".woff", ".woff2", ".ttf", ".otf", ".pdf", ".mkv", ".avi", ".mov",
}

log = logging.getLogger("tiny_code_studio")


# --------------------------------------------------------------------------- options


def load_options() -> dict:
    opts = {
        "theme": "auto",
        "font_size": 14,
        "minimap": True,
        "word_wrap": False,
        "tab_size": 2,
        "search_exclude": [".storage", "tts", "*.log", "*.log.*", "home-assistant_v2.db*"],
        "log_level": "info",
        "terminal": True,
    }
    try:
        opts.update(json.loads(OPTIONS_FILE.read_text()))
    except FileNotFoundError:
        pass
    except (OSError, ValueError) as err:
        log.warning("Could not read %s: %s", OPTIONS_FILE, err)
    return opts


OPTIONS = load_options()


def load_roots() -> dict[str, Path]:
    roots: dict[str, Path] = {}
    for pair in env("TCS_ROOTS", DEFAULT_ROOTS).split(","):
        if "=" not in pair:
            continue
        label, path = (p.strip() for p in pair.split("=", 1))
        p = Path(path)
        if p.is_dir():
            roots[label] = p.resolve()
    return roots


ROOTS = load_roots()


def shell_setup() -> tuple[list[str], str, dict[str, str]]:
    """argv, starting folder and environment for a terminal session."""
    env: dict[str, str] = {}
    # Hand the shell the real container environment (s6 hid it from us): the `ha` CLI
    # needs SUPERVISOR_TOKEN, and scripts expect the usual variables.
    if S6_ENV_DIR.is_dir():
        for f in S6_ENV_DIR.iterdir():
            try:
                env[f.name] = f.read_text(encoding="utf-8")
            except OSError:
                pass
    env.update(os.environ)
    for k in [k for k in env if k.startswith("TCS_")]:
        del env[k]
    home = TERM_HOME
    try:
        Path(home).mkdir(parents=True, exist_ok=True)
    except OSError:
        home = env.get("HOME") or "/root"
    shell = next((s for s in ("/bin/bash", "/bin/sh") if os.access(s, os.X_OK)), "/bin/sh")
    env.update(HOME=home, SHELL=shell, TERM="xterm-256color", COLORTERM="truecolor",
               LANG=env.get("LANG") or "C.UTF-8", TINY_CODE_STUDIO=VERSION)
    cwd = str(ROOTS.get("homeassistant") or next(iter(ROOTS.values()), home))
    return [shell, "-l"], cwd, env


# --------------------------------------------------------------------------- paths


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def resolve(vpath: str, *, must_exist: bool = True) -> Path:
    """Turn a virtual path like 'homeassistant/scripts.yaml' into a real, jailed Path."""
    vpath = (vpath or "").strip("/")
    if not vpath:
        raise ApiError(400, "Path required")
    label, _, rest = vpath.partition("/")
    base = ROOTS.get(label)
    if base is None:
        raise ApiError(404, f"Unknown folder '{label}'")
    rest = rest.strip("/")
    if any(part == ".." for part in rest.split("/")):
        raise ApiError(400, "Nice try")
    if not rest:
        return base
    # The parent must be real and inside the jail; the leaf stays unresolved so a
    # symlink is renamed/deleted as a link, but whatever it points at must also be
    # inside one of the mapped folders.
    leaf = (base / rest).parent.resolve() / Path(rest).name
    for check in (leaf.parent, leaf.resolve()):
        if not any(check == b or b in check.parents for b in ROOTS.values()):
            raise ApiError(403, "Path escapes the allowed folders")
    if must_exist and not (leaf.exists() or leaf.is_symlink()):
        raise ApiError(404, f"Not found: {vpath}")
    return leaf


def to_vpath(real: Path) -> str:
    for label, base in ROOTS.items():
        if real == base:
            return label
        if base in real.parents:
            return f"{label}/{real.relative_to(base).as_posix()}"
    raise ApiError(403, "Outside the allowed folders")


def entry_info(p: Path) -> dict | None:
    try:
        st = p.stat()
    except OSError:
        return None
    return {
        "name": p.name,
        "dir": stat.S_ISDIR(st.st_mode),
        "size": st.st_size,
        "mtime": str(st.st_mtime_ns),  # string: ns timestamps overflow JS numbers
        "link": p.is_symlink(),
    }


def looks_binary(chunk: bytes) -> bool:
    return b"\x00" in chunk


def excluded(name: str, rel: str, vpath: str, patterns: list[str]) -> bool:
    """Patterns match the bare name, the path inside its folder, or the full 'share/x' path."""
    if name in HARD_EXCLUDES:
        return True
    return any(fnmatch.fnmatch(name, pat) or fnmatch.fnmatch(rel, pat) or fnmatch.fnmatch(vpath, pat)
               for pat in patterns)


def walk_files(patterns: list[str]):
    """Yield (vpath, Path) for every candidate text file, skipping excluded dirs."""
    for label, base in ROOTS.items():
        stack = [base]
        while stack:
            d = stack.pop()
            try:
                with os.scandir(d) as it:
                    entries = sorted(it, key=lambda e: e.name)
            except OSError:
                continue
            for e in entries:
                rel = Path(os.path.relpath(e.path, base)).as_posix()
                if excluded(e.name, rel, f"{label}/{rel}", patterns):
                    continue
                try:
                    if e.is_dir(follow_symlinks=False):
                        stack.append(Path(e.path))
                    elif e.is_file(follow_symlinks=False):
                        yield f"{label}/{rel}", Path(e.path)
                except OSError:
                    continue


# --------------------------------------------------------------------------- Home Assistant


class HomeAssistant:
    """Tiny cached client for the Core REST API (via the Supervisor proxy)."""

    def __init__(self) -> None:
        self._cache: dict[str, tuple[float, object]] = {}
        self._lock = threading.Lock()

    @property
    def available(self) -> bool:
        return bool(HA_TOKEN)

    def request(self, method: str, path: str, body: dict | None = None, timeout: float = 15):
        if not self.available:
            raise ApiError(503, "No Home Assistant token (running outside Home Assistant?)")
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            f"{HA_URL}{path}",
            data=data,
            method=method,
            headers={"Authorization": f"Bearer {HA_TOKEN}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
        except urllib.error.HTTPError as err:
            raise ApiError(502, f"Home Assistant said {err.code}: {err.read()[:300].decode(errors='replace')}") from err
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            raise ApiError(502, f"Home Assistant unreachable: {err}") from err
        return json.loads(raw) if raw else None

    def cached(self, key: str, ttl: float, loader):
        now = time.monotonic()
        with self._lock:
            hit = self._cache.get(key)
            if hit and now - hit[0] < ttl:
                return hit[1]
        value = loader()
        with self._lock:
            self._cache[key] = (now, value)
        return value

    def entities(self, refresh: bool = False):
        def load():
            out = []
            for s in self.request("GET", "/states") or []:
                attrs = s.get("attributes") or {}
                out.append({
                    "id": s.get("entity_id"),
                    "name": attrs.get("friendly_name") or "",
                    "state": s.get("state"),
                    "unit": attrs.get("unit_of_measurement") or "",
                })
            out.sort(key=lambda e: e["id"] or "")
            return out
        if refresh:
            self._cache.pop("entities", None)
        return self.cached("entities", 20, load)

    def services(self):
        def load():
            out = []
            for dom in self.request("GET", "/services") or []:
                domain = dom.get("domain")
                for name, spec in (dom.get("services") or {}).items():
                    spec = spec or {}
                    out.append({
                        "id": f"{domain}.{name}",
                        "name": spec.get("name") or "",
                        "description": spec.get("description") or "",
                        "fields": sorted((spec.get("fields") or {}).keys()),
                    })
            out.sort(key=lambda s: s["id"])
            return out
        return self.cached("services", 300, load)


HA = HomeAssistant()

SECRET_KEY_RE = re.compile(r"^([A-Za-z0-9_][A-Za-z0-9_\-]*)\s*:", re.M)


def secret_keys() -> list[str]:
    """Only the *names* in secrets.yaml - values never leave the server."""
    base = ROOTS.get("homeassistant")
    if not base:
        return []
    try:
        text = (base / "secrets.yaml").read_text(errors="replace")
    except OSError:
        return []
    return sorted(set(SECRET_KEY_RE.findall(text)))


# --------------------------------------------------------------------------- HTTP


class Handler(BaseHTTPRequestHandler):
    server_version = f"TinyCodeStudio/{VERSION}"
    protocol_version = "HTTP/1.1"

    # ---- plumbing

    def log_message(self, fmt, *args):  # route to logging, quieter than stderr spam
        log.debug("%s - %s", self.client_address[0], fmt % args)

    def _client_ok(self) -> bool:
        if ALLOW_ALL_CLIENTS or self.client_address[0] in INGRESS_IPS:
            return True
        self._send_json({"error": "Use the Home Assistant sidebar (ingress) to open this app"}, 403)
        return False

    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, obj, status: int = 200):
        self._send(status, json.dumps(obj, separators=(",", ":")).encode(), "application/json",
                   {"Cache-Control": "no-store"})

    def _body(self, limit: int = MAX_OPEN_BYTES + 1024 * 1024) -> bytes:
        length = int(self.headers.get("Content-Length") or 0)
        if length > limit:
            raise ApiError(413, "Too large")
        return self.rfile.read(length) if length else b""

    def _json_body(self) -> dict:
        try:
            return json.loads(self._body() or b"{}")
        except ValueError as err:
            raise ApiError(400, "Bad JSON") from err

    def _dispatch(self, method: str):
        if not self._client_ok():
            return
        url = urlparse(self.path)
        q = {k: v[-1] for k, v in parse_qs(url.query).items()}
        route = url.path
        try:
            if route.startswith("/api/"):
                fn = getattr(self, f"api_{method}_{route[5:].replace('/', '_')}", None)
                if fn is None:
                    raise ApiError(404, "No such endpoint")
                fn(q)
            elif method == "get":
                self._static(route, q)
            else:
                raise ApiError(405, "Method not allowed")
        except ApiError as err:
            self._send_json({"error": err.message}, err.status)
        except PermissionError as err:
            self._send_json({"error": f"Permission denied: {err.filename or ''}"}, 403)
        except BrokenPipeError:
            pass
        except Exception as err:  # noqa: BLE001 - last line of defence, keep serving
            log.exception("Unhandled error on %s %s", method.upper(), route)
            self._send_json({"error": f"{type(err).__name__}: {err}"}, 500)

    def do_GET(self):
        self._dispatch("get")

    def do_HEAD(self):
        self._dispatch("get")

    def do_POST(self):
        self._dispatch("post")

    def do_PUT(self):
        self._dispatch("put")

    # ---- static frontend

    CTYPES = {
        ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".ttf": "font/ttf", ".svg": "image/svg+xml",
        ".png": "image/png", ".json": "application/json", ".map": "application/json",
    }

    @staticmethod
    def _asset_tag() -> str:
        """Changes with every build, so a new version means new URLs for the page's files."""
        try:
            return f"{(STATIC_DIR / 'main.js').stat().st_mtime_ns:x}"
        except OSError:
            return VERSION

    def _static(self, route: str, q: dict):
        rel = route.lstrip("/") or "index.html"
        target = (STATIC_DIR / rel).resolve()
        if STATIC_DIR not in target.parents or not target.is_file():
            target = STATIC_DIR / "index.html"  # single page app
        ctype = self.CTYPES.get(target.suffix, "application/octet-stream")
        tag = self._asset_tag()
        if target.name == "index.html":
            # Stamp the build on the page's files. Without it, a phone could keep running last
            # week's JavaScript after an update (the page itself is never cached).
            body = target.read_bytes()
            for name in (b"main.js", b"main.css"):
                body = body.replace(b'"' + name + b'"', b'"' + name + b"?v=" + tag.encode() + b'"')
            self._send(200, body, ctype, {"Cache-Control": "no-cache"})
            return
        extra = {"Vary": "Accept-Encoding"}
        gz = target.with_name(target.name + ".gz")
        if gz.is_file() and "gzip" in (self.headers.get("Accept-Encoding") or ""):
            extra["Content-Encoding"] = "gzip"
            target = gz
        st = target.stat()
        etag = f'"{st.st_size:x}-{st.st_mtime_ns:x}"'
        # Stamped URLs never change. Anything else (fonts, an old tab) checks back each time.
        extra["Cache-Control"] = "public, max-age=31536000, immutable" if q.get("v") == tag else "no-cache"
        extra["ETag"] = etag
        if etag in (self.headers.get("If-None-Match") or ""):
            self.send_response(304)
            for k, v in extra.items():
                if k != "Content-Encoding":
                    self.send_header(k, v)
            self.end_headers()
            return
        self._send(200, target.read_bytes(), ctype, extra)

    # ---- info

    def api_get_info(self, q):
        self._send_json({
            "version": VERSION,
            "roots": list(ROOTS.keys()),
            "options": {k: OPTIONS[k] for k in ("theme", "font_size", "minimap", "word_wrap", "tab_size")},
            "ha": HA.available,
            "terminal": bool(OPTIONS.get("terminal", True)),
            "paths": {k: str(v) for k, v in ROOTS.items()},
        })

    # ---- terminal

    def api_get_term(self, q):
        if not OPTIONS.get("terminal", True):
            raise ApiError(403, "The terminal is switched off in the app options")
        if self.headers.get("Upgrade", "").lower() != "websocket" or not self.headers.get("Sec-WebSocket-Key"):
            raise ApiError(400, "This endpoint speaks WebSocket only")
        argv, cwd, env_ = shell_setup()
        terminal.serve(self, q, argv, cwd, env_)

    # ---- files

    def api_get_list(self, q):
        if not q.get("path"):
            self._send_json({"entries": [{"name": n, "dir": True, "root": True} for n in ROOTS]})
            return
        d = resolve(q["path"])
        if not d.is_dir():
            raise ApiError(400, "Not a folder")
        entries = [info for c in d.iterdir() if (info := entry_info(c))]
        entries.sort(key=lambda e: (not e["dir"], e["name"].lower()))
        self._send_json({"entries": entries})

    def api_post_stat(self, q):
        out = {}
        for vp in self._json_body().get("paths", [])[:200]:
            try:
                out[vp] = str(resolve(vp).stat().st_mtime_ns)
            except (ApiError, OSError):
                out[vp] = None
        self._send_json(out)

    def api_get_file(self, q):
        p = resolve(q.get("path", ""))
        if p.is_dir():
            raise ApiError(400, "That's a folder")
        st = p.stat()
        if st.st_size > MAX_OPEN_BYTES:
            raise ApiError(413, f"File is {st.st_size // 1024} KiB - too big to edit here")
        raw = p.read_bytes()
        if looks_binary(raw[:8192]):
            raise ApiError(415, "Binary file")
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as err:
            raise ApiError(415, "Not UTF-8 text") from err
        self._send_json({"content": text, "mtime": str(st.st_mtime_ns), "size": st.st_size})

    def api_get_raw(self, q):
        p = resolve(q.get("path", ""))
        if not p.is_file():
            raise ApiError(400, "Not a file")
        ctype = {
            ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
            ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".bmp": "image/bmp",
        }.get(p.suffix.lower(), "application/octet-stream")
        extra = {"Cache-Control": "no-store"}
        if q.get("download") or ctype == "image/svg+xml":
            # SVG can carry script, so never render it inline from our origin.
            extra["Content-Disposition"] = f'attachment; filename="{p.name}"'
            extra["Content-Security-Policy"] = "sandbox"
        self._send(200, p.read_bytes(), ctype, extra)

    def api_put_file(self, q):
        body = self._json_body()
        p = resolve(body.get("path", ""), must_exist=False)
        content = body.get("content")
        if not isinstance(content, str):
            raise ApiError(400, "content must be text")
        expected = body.get("mtime")
        if p.exists():
            if p.is_dir():
                raise ApiError(400, "That's a folder")
            current = p.stat()
            if expected is not None and not body.get("force") and str(current.st_mtime_ns) != str(expected):
                raise ApiError(409, "File changed on disk since you opened it")
            mode = stat.S_IMODE(current.st_mode)
        else:
            mode = 0o644
        atomic_write(p, content.encode("utf-8"), mode)
        self._send_json({"mtime": str(p.stat().st_mtime_ns)})

    def api_post_create(self, q):
        body = self._json_body()
        p = resolve(body.get("path", ""), must_exist=False)
        if p.exists():
            raise ApiError(409, f"'{p.name}' already exists")
        if body.get("dir"):
            p.mkdir(parents=True)
        else:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.touch()
        self._send_json({"ok": True})

    def api_post_rename(self, q):
        body = self._json_body()
        src = resolve(body.get("from", ""))
        dst = resolve(body.get("to", ""), must_exist=False)
        if src in ROOTS.values():
            raise ApiError(400, "Can't rename a top-level folder")
        if dst.exists():
            raise ApiError(409, f"'{dst.name}' already exists")
        src.rename(dst)
        self._send_json({"ok": True})

    def api_post_delete(self, q):
        p = resolve(self._json_body().get("path", ""))
        if p in ROOTS.values():
            raise ApiError(400, "Can't delete a top-level folder")
        if p.is_dir() and not p.is_symlink():
            shutil.rmtree(p)
        else:
            p.unlink()
        self._send_json({"ok": True})

    def api_post_upload(self, q):
        folder = resolve(q.get("path", ""))
        name = os.path.basename(q.get("name", ""))
        if not folder.is_dir() or not name or name in (".", ".."):
            raise ApiError(400, "Bad upload target")
        target = resolve(f"{to_vpath(folder)}/{name}", must_exist=False)
        if target.exists() and q.get("overwrite") != "1":
            raise ApiError(409, f"'{name}' already exists")
        atomic_write(target, self._body(MAX_UPLOAD_BYTES), 0o644)
        self._send_json({"ok": True})

    # ---- quick open + search

    def api_get_files(self, q):
        patterns = list(OPTIONS.get("search_exclude") or [])
        files = []
        for vp, p in walk_files(patterns):
            if p.suffix.lower() in BINARY_EXTS:
                continue
            files.append(vp)
            if len(files) >= MAX_INDEX_FILES:
                break
        self._send_json({"files": files, "truncated": len(files) >= MAX_INDEX_FILES})

    def api_get_search(self, q):
        needle = q.get("q", "")
        if not needle:
            raise ApiError(400, "Nothing to search for")
        flags = 0 if q.get("case") == "1" else re.IGNORECASE
        try:
            pattern = re.compile(needle if q.get("regex") == "1" else re.escape(needle), flags)
        except re.error as err:
            raise ApiError(400, f"Bad regex: {err}") from err
        include = q.get("include", "").strip()
        patterns = list(OPTIONS.get("search_exclude") or [])
        results, total, started, truncated = [], 0, time.monotonic(), False
        for vp, p in walk_files(patterns):
            if include and not fnmatch.fnmatch(vp, include) and not fnmatch.fnmatch(p.name, include):
                continue
            if p.suffix.lower() in BINARY_EXTS:
                continue
            if time.monotonic() - started > SEARCH_TIME_BUDGET:
                truncated = True
                break
            try:
                if p.stat().st_size > MAX_SEARCH_FILE_BYTES:
                    continue
                raw = p.read_bytes()
            except OSError:
                continue
            if looks_binary(raw[:8192]):
                continue
            hits = []
            for n, line in enumerate(raw.decode("utf-8", errors="replace").splitlines(), 1):
                m = pattern.search(line)
                if m:
                    hits.append({"line": n, "col": m.start() + 1, "len": max(1, m.end() - m.start()),
                                 "text": line[:300]})
                    total += 1
                    if total >= MAX_SEARCH_MATCHES:
                        break
            if hits:
                results.append({"path": vp, "matches": hits})
            if total >= MAX_SEARCH_MATCHES:
                truncated = True
                break
        self._send_json({"results": results, "total": total, "truncated": truncated})

    # ---- Home Assistant

    def api_get_ha_entities(self, q):
        self._send_json(HA.entities(refresh=q.get("refresh") == "1"))

    def api_get_ha_services(self, q):
        self._send_json(HA.services())

    def api_get_ha_secrets(self, q):
        self._send_json(secret_keys())

    def api_post_ha_check(self, q):
        self._send_json(HA.request("POST", "/config/core/check_config", timeout=120))

    def api_post_ha_restart(self, q):
        HA.request("POST", "/services/homeassistant/restart", {}, timeout=10)
        self._send_json({"ok": True})

    def api_post_ha_reload(self, q):
        HA.request("POST", "/services/homeassistant/reload_all", {}, timeout=120)
        self._send_json({"ok": True})


def atomic_write(p: Path, data: bytes, mode: int) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{p.name}.", suffix=".tcs", dir=p.parent)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, p)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def main() -> None:
    level = str(OPTIONS.get("log_level", "info")).upper()
    logging.basicConfig(level=getattr(logging, level, logging.INFO),
                        format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    if not ROOTS:
        log.error("No folders mapped - nothing to edit. Check the app configuration.")
    log.info("Tiny Code Studio %s on :%d - folders: %s", VERSION, PORT,
             ", ".join(f"{k}={v}" for k, v in ROOTS.items()) or "none")
    if HA_TOKEN:
        log.info("Home Assistant API: token found, talking to %s", HA_URL)
    else:
        log.warning("Home Assistant API: no Supervisor token - entity hints, check config and restart are off")
    ThreadingHTTPServer.daemon_threads = True
    httpd = ThreadingHTTPServer(("", PORT), Handler)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
