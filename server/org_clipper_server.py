#!/usr/bin/env python3
"""org-clipper-server: receive web clips from the Org Web Clipper browser
extension, convert HTML to Org with local pandoc, and hand the result to a
running Emacs through emacsclient (no org-protocol).

Python standard library only (plus the `pandoc` binary).

Endpoints (all JSON):
  GET  /health      no auth, {"ok": true, "version": ...}
  GET  /templates   bearer token, capture templates exposed by Emacs
  GET  /tags        bearer token, tag suggestions (org-tag-alist + agenda files)
  GET  /destinations bearer token, Org files/folders under the allowed roots
  POST /convert     bearer token, HTML -> Org conversion only (debug/preview)
  POST /clip        bearer token, convert and run org-capture in Emacs
                    (a "clip_id" makes the call idempotent: a retry of a clip that was
                    already filed answers with the first result and "duplicate": true)

MIT License.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import http.client
import ipaddress
import socket
import ssl
from concurrent.futures import ThreadPoolExecutor
import hmac
import html
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from html.parser import HTMLParser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urljoin, urlsplit

VERSION = "0.11.3"
HERE = Path(__file__).resolve().parent
DEFAULT_ELISP = (HERE.parent / "emacs" / "org-clipper.el")
CONFIG_DIR = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "org-clipper"
STATE_DIR = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "org-clipper"
# Extension ID pinned by the "key" in extension/manifest.json.
PINNED_EXTENSION_ID = "kjdbnlhlippbdnfaepnohaikmpdidgoj"
MAX_BODY = 25 * 1024 * 1024
CLIP_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
LEDGER_MAX = 2000
LEDGER_TTL = 30 * 24 * 3600

log = logging.getLogger("org-clipper")

# --------------------------------------------------------------------------
# HTML cleaning
# --------------------------------------------------------------------------

DROP_WITH_CONTENT = {
    "script", "style", "noscript", "template", "iframe", "object", "embed",
    "svg", "canvas", "form", "button", "input", "select", "textarea", "dialog",
    "math", "head", "title", "meta", "link", "source", "track", "audio", "video",
    "map", "area", "nav", "aside",
}
UNWRAP = {
    "span", "div", "section", "article", "main", "header", "footer", "font",
    "center", "picture", "body", "html", "label", "small", "big", "abbr",
    "time", "data", "cite", "address", "details", "summary", "hgroup", "ins",
    "bdi", "bdo", "wbr", "u",
}
VOID = {"br", "hr", "img", "wbr", "meta", "link", "source", "track", "input",
        "area", "base", "col", "embed", "param"}
KEEP_ATTRS = {
    "a": {"href", "title"},
    "img": {"src", "alt", "title"},
    "td": {"colspan", "rowspan"},
    "th": {"colspan", "rowspan"},
    "ol": {"start"},
    "pre": {"class"},
    "code": {"class"},
}
LANG_RE = re.compile(r"(?:^|\s)(?:language|lang|highlight-source|brush:)[-:]?\s*([A-Za-z0-9_+#-]+)")


def _lang_of(classes: str | None) -> str | None:
    if not classes:
        return None
    m = LANG_RE.search(classes)
    return m.group(1).lower() if m else None


def _pick_srcset(srcset: str) -> str | None:
    best, best_w = None, -1.0
    for part in srcset.split(","):
        bits = part.strip().split()
        if not bits:
            continue
        w = 1.0
        if len(bits) > 1:
            try:
                w = float(bits[1].rstrip("wx"))
            except ValueError:
                w = 1.0
        if w > best_w:
            best, best_w = bits[0], w
    return best


class _Cleaner(HTMLParser):
    def __init__(self, base_url: str | None, mark_as: str):
        super().__init__(convert_charrefs=False)
        self.base = base_url or ""
        self.mark_as = mark_as  # "unwrap" | "strong" | "em" | "org"
        self.out: list[str] = []
        self.drop_depth = 0
        self.drop_tag: list[str] = []
        self.stack: list[str | None] = []  # emitted tag name or None if unwrapped

    def _abs(self, url: str) -> str:
        url = url.strip()
        if not url:
            return url
        try:
            return urljoin(self.base, url) if self.base else url
        except ValueError:
            return url

    def _start(self, tag: str, attrs, selfclosing: bool):
        tag = tag.lower()
        if self.drop_depth:
            if tag == self.drop_tag[-1] and tag not in VOID and not selfclosing:
                self.drop_depth += 1
            return
        if tag in DROP_WITH_CONTENT:
            if tag not in VOID and not selfclosing:
                self.drop_depth = 1
                self.drop_tag.append(tag)
            return
        a = {k.lower(): (v if v is not None else "") for k, v in attrs}
        if self.mark_as == "org" and tag in ("mark", "span") and a.get("data-hl"):
            # org-reader highlight: keep a bare span for the pandoc Lua filter
            color = re.sub(r"[^a-z]", "", a["data-hl"].lower())[:20] or "yellow"
            parts = ["span", f'data-hl="{color}"']
            hid = re.sub(r"[^\w-]", "", a.get("data-hl-id", ""))[:100]
            if hid:
                parts.append(f'data-hl-id="{hid}"')
            note = re.sub(r"\s+", " ", a.get("data-note", "")).strip()[:4000]
            if note:
                parts.append(f'data-note="{html.escape(note, quote=True)}"')
            self.out.append("<" + " ".join(parts) + ">")
            if not selfclosing:
                self.stack.append("span")
            return
        if tag == "mark":
            tag = {"strong": "strong", "em": "em"}.get(self.mark_as, "")
            if not tag:
                self.stack.append(None)
                return
        if tag in UNWRAP:
            if tag not in VOID and not selfclosing:
                self.stack.append(None)
            return
        if tag == "img":
            src = a.get("src", "")
            for alt in ("data-src", "data-original", "data-lazy-src", "data-url"):
                if a.get(alt) and (not src or src.startswith("data:")):
                    src = a[alt]
            if (not src or src.startswith("data:")) and (a.get("srcset") or a.get("data-srcset")):
                src = _pick_srcset(a.get("srcset") or a.get("data-srcset")) or src
            if not src or src.startswith("data:"):
                return
            a["src"] = self._abs(src)
        if tag == "a":
            href = a.get("href", "").strip()
            if not href or href.startswith("#") or href.lower().startswith(("javascript:", "data:")):
                self.stack.append(None)  # unwrap the link, keep the text
                return
            a["href"] = self._abs(href)
        lang = None
        if tag in ("pre", "code"):
            lang = _lang_of(a.get("class"))
        keep = KEEP_ATTRS.get(tag, set())
        parts = [tag]
        for k in sorted(keep):
            if k == "class":
                if lang:
                    parts.append(f'class="{html.escape(lang)}"')
                continue
            if k in a and a[k] != "":
                parts.append(f'{k}="{html.escape(a[k], quote=True)}"')
        self.out.append("<" + " ".join(parts) + ">")
        if tag not in VOID and not selfclosing:
            self.stack.append(tag)

    def handle_starttag(self, tag, attrs):
        self._start(tag, attrs, False)

    def handle_startendtag(self, tag, attrs):
        self._start(tag, attrs, True)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if self.drop_depth:
            if tag == self.drop_tag[-1]:
                self.drop_depth -= 1
                if self.drop_depth == 0:
                    self.drop_tag.pop()
            return
        if tag in VOID:
            return
        if not self.stack:
            return
        # pop up to the matching element (tolerate sloppy HTML)
        want = {"mark": {"strong", "em", "span", None}}.get(tag)
        for i in range(len(self.stack) - 1, -1, -1):
            name = self.stack[i]
            if name == tag or (want and name in want) or (name is None and (tag in UNWRAP or tag in ("a", "mark"))):
                for n in reversed(self.stack[i:]):
                    if n:
                        self.out.append(f"</{n}>")
                del self.stack[i:]
                return

    def handle_data(self, data):
        if not self.drop_depth:
            self.out.append(data)

    def handle_entityref(self, name):
        if not self.drop_depth:
            self.out.append(f"&{name};")

    def handle_charref(self, name):
        if not self.drop_depth:
            self.out.append(f"&#{name};")

    def handle_comment(self, data):
        pass

    def result(self) -> str:
        for n in reversed(self.stack):
            if n:
                self.out.append(f"</{n}>")
        self.stack.clear()
        return "".join(self.out)


def clean_html(fragment: str, base_url: str | None = None, mark_as: str = "unwrap") -> str:
    p = _Cleaner(base_url, mark_as)
    p.feed(fragment or "")
    p.close()
    return p.result()


# --------------------------------------------------------------------------
# pandoc
# --------------------------------------------------------------------------

class ConvertError(RuntimeError):
    pass


def pandoc_bin() -> str:
    exe = shutil.which("pandoc")
    if not exe:
        raise ConvertError("pandoc not found on PATH (apt install pandoc)")
    return exe


HL_FILTER = Path(__file__).resolve().with_name("hl-marks.lua")


def run_pandoc(html_text: str, wrap: str = "auto", columns: int = 80, timeout: int = 60,
               hl_marks: bool = False, hl_ids_out: str | None = None) -> str:
    # with hl_marks the cleaner has removed every span except the highlight ones,
    # which the Lua filter turns into [[hl:COLOR][text]][fn:: note]
    fmt = "html-native_divs" if hl_marks else "html-native_divs-native_spans"
    args = [pandoc_bin(), "-f", fmt, "-t", "org", f"--wrap={wrap}", f"--columns={columns}"]
    env = None
    if hl_marks:
        args.append(f"--lua-filter={HL_FILTER}")
        if hl_ids_out:
            env = {**os.environ, "ORG_CLIPPER_HL_IDS_OUT": hl_ids_out}
    try:
        r = subprocess.run(args, input=html_text.encode("utf-8"), capture_output=True, timeout=timeout, env=env)
    except subprocess.TimeoutExpired as e:
        raise ConvertError("pandoc timed out") from e
    if r.returncode != 0:
        raise ConvertError("pandoc failed: " + r.stderr.decode("utf-8", "replace")[:500])
    return r.stdout.decode("utf-8", "replace")


DRAWER_RE = re.compile(r"^[ \t]*:PROPERTIES:\n(?:[ \t]*:(?:CUSTOM_ID|ID):.*\n)+[ \t]*:END:\n?", re.M)
TARGET_RE = re.compile(r"<<[^<>\n]*>>")
HEADING_RE = re.compile(r"^(\*+)(\s)", re.M)
EMPTY_DESC_RE = re.compile(r"\[\[([^\]\n]+)\]\[\s*\]\]")
ZW_RE = re.compile("[\u200b\u200c\u200d\u2060\ufeff]")


BLOCK_BEGIN_RE = re.compile(r"^[ \t]*#\+begin_(src|example|export)\b", re.I)
BLOCK_END_RE = re.compile(r"^[ \t]*#\+end_(src|example|export)\b", re.I)
NEEDS_COMMA_RE = re.compile(r"^([ \t]*)(,*(?:\*|#\+))")


def escape_blocks(org: str) -> str:
    """Comma-escape lines starting with * or #+ inside src/example blocks, as Org does."""
    out, inside = [], False
    for line in org.split("\n"):
        if not inside and BLOCK_BEGIN_RE.match(line):
            inside = True
        elif inside and BLOCK_END_RE.match(line):
            inside = False
        elif inside:
            line = NEEDS_COMMA_RE.sub(r"\1,\2", line)
        out.append(line)
    return "\n".join(out)


def tidy_org(org: str, normalize_headings: bool = True) -> str:
    org = org.replace("\r\n", "\n")
    org = escape_blocks(org)
    org = DRAWER_RE.sub("", org)
    org = TARGET_RE.sub("", org)
    org = EMPTY_DESC_RE.sub(r"[[\1]]", org)
    org = org.replace("\u00a0", " ")
    org = ZW_RE.sub("", org)
    org = re.sub(r"[ \t]*[\u00b6\u00a7](?=[ \t]*$)", "", org, flags=re.M)  # pilcrow/section anchors at line end
    org = re.sub(r" ?\u00b6 ?", " ", org)
    # "[ [[link]] ]" written without spaces confuses the Org link parser
    org = org.replace("[[[", "[ [[").replace("]]]", "]] ]")
    # empty headings left behind by anchor-only <h*> elements
    org = re.sub(r"^\*+[ \t]*$\n?", "", org, flags=re.M)
    if normalize_headings:
        levels = [len(m.group(1)) for m in HEADING_RE.finditer(org)]
        if levels:
            shift = min(levels) - 1
            if shift:
                org = HEADING_RE.sub(lambda m: m.group(1)[shift:] + m.group(2), org)
    org = re.sub(r"[ \t]+$", "", org, flags=re.M)
    org = re.sub(r"\n{3,}", "\n\n", org)
    return org.strip("\n")


def html_to_org(fragment: str, base_url: str | None = None, *, mark_as: str = "unwrap",
                wrap: str = "auto", columns: int = 80, emitted_ids: set[str] | None = None) -> str:
    if not fragment or not fragment.strip():
        return ""
    if mark_as == "org" and not HL_FILTER.is_file():
        mark_as = "strong"  # filter not shipped: fall back to bold
    cleaned = clean_html(fragment, base_url, mark_as)
    if mark_as == "org" and emitted_ids is not None:
        tf = tempfile.NamedTemporaryFile(prefix="ocl-hl-", suffix=".txt", delete=False)
        tmp_path = tf.name
        tf.close()
        try:
            org = run_pandoc(cleaned, wrap, columns, hl_marks=True, hl_ids_out=tmp_path)
            try:
                for line in Path(tmp_path).read_text(encoding="utf-8").splitlines():
                    s_line = line.strip()
                    if s_line:
                        emitted_ids.add(s_line)
            except OSError:
                pass
            return tidy_org(org)
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    return tidy_org(run_pandoc(cleaned, wrap, columns, hl_marks=mark_as == "org"))


SEP = "ORGCLIPSEP{}XEND"
SEP_RE = re.compile(r"^ORGCLIPSEP(\d+)XEND$", re.M)


def html_list_to_org(fragments: list[str], base_url: str | None = None, *, wrap: str = "auto",
                     columns: int = 80) -> list[str]:
    """Convert many small fragments with one pandoc run."""
    if not fragments:
        return []
    doc = []
    for i, frag in enumerate(fragments):
        doc.append(f"<p>{SEP.format(i)}</p>")
        doc.append("<div>" + clean_html(frag or "", base_url) + "</div>")
    out = run_pandoc("\n".join(doc), wrap, columns)
    parts = SEP_RE.split(out)
    res = [""] * len(fragments)
    # parts = [pre, idx0, body0, idx1, body1, ...]
    for j in range(1, len(parts) - 1, 2):
        idx = int(parts[j])
        if 0 <= idx < len(res):
            res[idx] = tidy_org(parts[j + 1], normalize_headings=False)
    return res


# --------------------------------------------------------------------------
# clip payload
# --------------------------------------------------------------------------

STR_FIELDS = ("url", "title", "author", "published", "site", "description", "image",
              "lang", "note", "mode", "favicon", "domain")
COLORS = {"yellow", "orange", "green", "aqua", "blue", "purple", "red", "pink"}
CONTENT_CHOICES = ("full", "selection", "none")
STYLE_CHOICES = ("quote", "subheading", "list")
BOOL_OPTIONS = ("include_highlights", "include_colors", "color_as_tags", "reader_tag", "save_images")


def clean_options(raw) -> dict | None:
    """Per-clip overrides of the template's clip options (popup toggles)."""
    if not isinstance(raw, dict):
        return None
    out = {}
    ic = raw.get("include_content")
    if ic in CONTENT_CHOICES:
        out["include_content"] = ic
    hs = raw.get("highlight_style")
    if hs in STYLE_CHOICES:
        out["highlight_style"] = hs
    for k in BOOL_OPTIONS:
        if isinstance(raw.get(k), bool):
            out[k] = raw[k]
    return out


def clean_destination(raw) -> dict | None:
    """Destination override; paths are checked against the allowed roots in Emacs."""
    if not isinstance(raw, dict) or raw.get("type") not in ("file", "directory"):
        return None
    path = _s(raw.get("path"), 1000).strip()
    if not path or "\0" in path or "\n" in path:
        raise ValueError("destination path missing or invalid")
    if raw["type"] == "file" and not path.endswith(".org"):
        raise ValueError("destination file must end in .org")
    out = {"type": raw["type"], "path": path}
    if raw["type"] == "file":
        h = re.sub(r"\s+", " ", _s(raw.get("headline"), 300)).strip()
        if h:
            out["headline"] = h
        if raw.get("datetree") is True:
            out["datetree"] = True
    return out


def clean_clip_id(v) -> str:
    """The extension's idempotency key (a UUID); anything else means "no key"."""
    return v if isinstance(v, str) and CLIP_ID_RE.match(v) else ""


class ClipLedger:
    """Clips already filed, by clip_id (a small JSON file next to the template cache,
    mode 600).  A retry whose first attempt filed the clip but lost its HTTP response
    is answered from here, without calling Emacs again, even if Emacs is down."""

    KEEP = ("file", "heading", "line", "message", "template")

    def __init__(self, path: Path | None, max_entries: int = LEDGER_MAX, ttl: float = LEDGER_TTL):
        self.path, self.max_entries, self.ttl = path, max_entries, ttl
        self.lock = threading.Lock()
        self.entries: dict[str, dict] = {}
        if path:
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    self.entries = {k: v for k, v in raw.items()
                                    if isinstance(v, dict) and isinstance(v.get("result"), dict)}
            except (OSError, ValueError):
                pass

    def get(self, clip_id: str) -> dict | None:
        with self.lock:
            e = self.entries.get(clip_id)
            if e and time.time() - float(e.get("at", 0)) <= self.ttl:
                return dict(e["result"])
        return None

    def put(self, clip_id: str, res: dict) -> None:
        keep = {k: res[k] for k in self.KEEP if k in res}
        with self.lock:
            now = time.time()
            self.entries[clip_id] = {"at": now, "result": keep}
            for k in [k for k, v in self.entries.items() if now - float(v.get("at", 0)) > self.ttl]:
                del self.entries[k]
            if len(self.entries) > self.max_entries:
                for k, _ in sorted(self.entries.items(), key=lambda kv: kv[1].get("at", 0))[:len(self.entries) - self.max_entries]:
                    del self.entries[k]
            self._save()

    def _save(self) -> None:
        if not self.path:
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            tmp = self.path.with_suffix(".tmp")
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(self.entries, f, ensure_ascii=False)
            tmp.replace(self.path)
        except OSError as e:
            log.warning("could not write clip ledger: %s", e)


def _s(v, limit=20000) -> str:
    if v is None:
        return ""
    if not isinstance(v, str):
        v = str(v)
    return v[:limit]


FIELD_ID_RE = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,39}\Z")
FIELD_VALUE_LIMIT = 4000
FIELDS_MAX = 30


def clean_fields(raw) -> dict:
    """Template field values from the browser: {id: text}.

    Ids and values are data, never Lisp: ids must look like identifiers, values
    are plain strings (no NULs, capped), anything else is dropped.  Whether an
    id belongs to the template is Emacs's call (it knows the template)."""
    out = {}
    if not isinstance(raw, dict):
        return out
    for k, v in raw.items():
        if len(out) >= FIELDS_MAX:
            break
        if not isinstance(k, str) or not FIELD_ID_RE.match(k):
            continue
        if isinstance(v, bool) or not isinstance(v, (str, int, float)):
            continue
        out[k] = _s(v, FIELD_VALUE_LIMIT).replace("\x00", "")
    return out


# --------------------------------------------------------------------------
# images saved locally (0.7): download, SSRF guard, sniff, spool
# --------------------------------------------------------------------------
# The receiver fetches the article's images (http/https only, public addresses only, also after DNS
# resolution and on every redirect; the socket connects to the address that was checked, so a DNS
# answer cannot change between the check and the connection), keeps the ones whose bytes really are
# an image, under count / size / time caps, in a mode-600 spool.  Emacs then places them under the
# allowed roots (org-attach or an attachments/ folder) and rewrites the links.  Anything that fails
# keeps its remote link; an image never fails a clip.

IMAGE_EXTS = ("jpg", "png", "gif", "webp", "avif")
IMAGE_UA = "org-web-clipper/" + "{version} (+https://github.com/OctavioSardi/org-web-clipper)"


class ImageSkip(Exception):
    def __init__(self, reason: str, status: int = 0):
        super().__init__(reason)
        self.reason = reason
        self.status = status


def sniff_image(head: bytes) -> str | None:
    """Image type from the first bytes ('jpg', 'png', ...), 'svg', or None."""
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    if head[4:8] == b"ftyp" and head[8:12] in (b"avif", b"avis"):
        return "avif"
    t = head.lstrip()[:600].lower()
    if t.startswith(b"<svg") or (t.startswith(b"<?xml") and b"<svg" in t) or (t.startswith(b"<!doctype svg")):
        return "svg"
    return None


def ip_is_public(ip: str) -> bool:
    try:
        a = ipaddress.ip_address(ip.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(a, ipaddress.IPv6Address):
        if a.ipv4_mapped:
            a = a.ipv4_mapped
        elif a.sixtofour or a.teredo:
            return False
        elif a in ipaddress.ip_network("64:ff9b::/96"):   # NAT64: judge the embedded IPv4
            a = ipaddress.IPv4Address(int(a) & 0xFFFFFFFF)
    return a.is_global and not (a.is_multicast or a.is_reserved or a.is_loopback or a.is_link_local
                                or a.is_private or a.is_unspecified)


def resolve_public(host: str, port: int, allow: frozenset = frozenset()) -> list[str]:
    """Addresses for host:port, refusing the lot if any of them is not public (SSRF guard).
    `allow` holds "host:port" entries the operator trusts anyway (tests, a LAN image server)."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError, OSError) as e:
        raise ImageSkip("DNS lookup failed") from e
    ips = list(dict.fromkeys(i[4][0] for i in infos))
    if not ips:
        raise ImageSkip("DNS lookup failed")
    if f"{host.lower()}:{port}" in allow:
        return ips
    if not all(ip_is_public(ip) for ip in ips):
        raise ImageSkip("blocked address (private, loopback or link-local)")
    return ips


class _PinnedHTTP(http.client.HTTPConnection):
    def __init__(self, host, port, ip, timeout):
        super().__init__(host, port, timeout=timeout)
        self._ip = ip

    def connect(self):
        self.sock = socket.create_connection((self._ip, self.port), self.timeout)


class _PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host, port, ip, timeout, context):
        super().__init__(host, port, timeout=timeout, context=context)
        self._ip = ip

    def connect(self):
        sock = socket.create_connection((self._ip, self.port), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


def short_url(u: str, n: int = 80) -> str:
    """For logs and reports: no query string (signed URLs), capped."""
    p = urlsplit(u)
    out = f"{p.scheme}://{p.hostname or ''}{p.path}"
    return out if len(out) <= n else out[: n - 1] + "…"


def fetch_image(url: str, lim: "ImageLimits", deadline: float) -> tuple[bytes, str]:
    """GET one image under the SSRF and size rules. Returns (bytes, ext) or raises ImageSkip."""
    for _hop in range(lim.max_redirects + 1):
        p = urlsplit(url)
        if p.scheme not in ("http", "https"):
            raise ImageSkip("scheme not allowed")
        if p.username or p.password:
            raise ImageSkip("credentials in URL")
        host = p.hostname
        if not host:
            raise ImageSkip("no host")
        try:
            port = p.port or (443 if p.scheme == "https" else 80)
        except ValueError as e:
            raise ImageSkip("bad port") from e
        ips = resolve_public(host, port, lim.allow)
        left = deadline - time.monotonic()
        if left <= 0.05:
            raise ImageSkip("time limit")
        tmo = min(lim.request_timeout, left)
        conn = (_PinnedHTTPS(host, port, ips[0], tmo, lim.ssl_context) if p.scheme == "https"
                else _PinnedHTTP(host, port, ips[0], tmo))
        try:
            path = (p.path or "/") + (("?" + p.query) if p.query else "")
            conn.request("GET", path, headers={"User-Agent": lim.user_agent, "Accept-Encoding": "identity",
                                               "Accept": "image/avif,image/webp,image/png,image/*;q=0.8"})
            r = conn.getresponse()
            if r.status in (301, 302, 303, 307, 308):
                loc = r.getheader("Location")
                if not loc:
                    raise ImageSkip(f"HTTP {r.status} without Location")
                url = urljoin(url, loc)
                continue
            if r.status in (401, 403):
                raise ImageSkip(f"HTTP {r.status} (needs a login)", r.status)
            if r.status != 200:
                raise ImageSkip(f"HTTP {r.status}", r.status)
            cl = r.getheader("Content-Length")
            if cl and cl.isdigit() and int(cl) > lim.max_bytes:
                raise ImageSkip("too large")
            buf = bytearray()
            while True:
                left = deadline - time.monotonic()
                if left <= 0:
                    raise ImageSkip("time limit")
                if conn.sock:
                    conn.sock.settimeout(min(lim.request_timeout, left))
                chunk = r.read(65536)
                if not chunk:
                    break
                buf += chunk
                if len(buf) > lim.max_bytes:
                    raise ImageSkip("too large")
            data = bytes(buf)
        except ImageSkip:
            raise
        except socket.timeout as e:
            raise ImageSkip("time limit") from e
        except (OSError, http.client.HTTPException, ssl.SSLError) as e:
            raise ImageSkip("network error: " + type(e).__name__) from e
        finally:
            conn.close()
        return data, check_image_bytes(data)
    raise ImageSkip("too many redirects")


def check_image_bytes(data: bytes) -> str:
    kind = sniff_image(data[:1024])
    if kind == "svg":
        raise ImageSkip("SVG (kept as a remote link)")
    if kind not in IMAGE_EXTS:
        raise ImageSkip("not an image")
    return kind


class ImageLimits:
    def __init__(self, a=None):
        g = (lambda k, d: getattr(a, k, None) if a is not None and getattr(a, k, None) is not None else d)
        self.max_count = int(g("image_max_count", 20))
        self.max_bytes = int(g("image_max_bytes", 5 * 1024 * 1024))
        self.max_total = int(g("image_max_total", 20 * 1024 * 1024))
        self.timeout = float(g("image_timeout", 20.0))
        self.request_timeout = 8.0
        self.max_redirects = 3
        self.workers = 4
        self.allow = frozenset(x.strip().lower() for x in (g("image_allow_host", None) or []) if x.strip())
        self.user_agent = IMAGE_UA.format(version=VERSION)
        self.ssl_context = ssl.create_default_context()


class _ImgCollector(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.urls = []

    def handle_starttag(self, tag, attrs):
        if tag not in ("img", "source"):
            return
        a = dict(attrs)
        for k in ("src", "data-src", "data-original", "data-lazy-src"):
            if a.get(k):
                self.urls.append(a[k].strip())
        for k in ("srcset", "data-srcset"):
            for part in (a.get(k) or "").split(","):
                u = part.strip().split(" ")[0]
                if u:
                    self.urls.append(u)


def image_candidates(html_text: str, base: str, org_text: str) -> list[str]:
    """Absolute image URLs of the HTML that the Org output links as [[URL]] (in document order)."""
    c = _ImgCollector()
    try:
        c.feed(html_text or "")
    except Exception:  # noqa: BLE001 - a broken page only means no images
        return []
    out = []
    for u in c.urls:
        if u.startswith("data:"):
            continue
        full = urljoin(base or "", u)
        if full.startswith(("http://", "https://")) and ("[[" + full + "]") in org_text and full not in out:
            out.append(full)
    return out


def fetch_images(urls: list[str], lim: ImageLimits, spool: Path, provided: dict | None = None) -> dict:
    """Download urls -> {"images": [{url,file,name,sha256,bytes}], "skipped": [{url,reason,status}],
    "dir": spool dir or None}.  `provided` maps url -> bytes the browser fetched (cookie fallback)."""
    provided = provided or {}
    skipped, results = [], {}
    todo = urls[: lim.max_count]
    for u in urls[lim.max_count:]:
        skipped.append({"url": u, "reason": "count limit"})
    deadline = time.monotonic() + lim.timeout

    def one(u):
        try:
            if u in provided:
                data = provided[u]
                if len(data) > lim.max_bytes:
                    raise ImageSkip("too large")
                return u, data, check_image_bytes(data), None
            data, ext = fetch_image(u, lim, deadline)
            return u, data, ext, None
        except ImageSkip as e:
            return u, None, None, e

    if todo:
        with ThreadPoolExecutor(max_workers=min(lim.workers, len(todo))) as ex:
            for u, data, ext, err in ex.map(one, todo):
                results[u] = (data, ext, err)
    images, total, by_hash = [], 0, {}
    out_dir = None
    for u in todo:
        data, ext, err = results[u]
        if err is not None:
            skipped.append({"url": u, "reason": err.reason, "status": err.status})
            log.info("image skipped %s: %s", short_url(u), err.reason)
            continue
        h = hashlib.sha256(data).hexdigest()
        if h not in by_hash:
            if total + len(data) > lim.max_total:
                skipped.append({"url": u, "reason": "total size limit"})
                continue
            total += len(data)
            if out_dir is None:
                spool.mkdir(parents=True, exist_ok=True, mode=0o700)
                out_dir = Path(tempfile.mkdtemp(prefix="img-", dir=spool))
            name = f"{h[:16]}.{ext}"
            f = out_dir / name
            fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
            by_hash[h] = {"file": str(f), "name": name, "sha256": h, "bytes": len(data)}
        images.append({"url": u, **by_hash[h]})
    return {"images": images, "skipped": skipped, "dir": str(out_dir) if out_dir else None}


def decode_provided_images(raw, lim: ImageLimits) -> dict:
    """image_data from the extension: {url: base64}.  Capped like downloads; junk dropped."""
    out, total = {}, 0
    if not isinstance(raw, dict):
        return out
    for u, b in list(raw.items())[: lim.max_count]:
        if not isinstance(u, str) or not isinstance(b, str) or not u.startswith(("http://", "https://")):
            continue
        if len(b) > (lim.max_bytes * 4) // 3 + 8:
            continue
        try:
            data = base64.b64decode(b, validate=True)
        except (ValueError, TypeError):
            continue
        if total + len(data) > lim.max_total:
            break
        total += len(data)
        out[u] = data
    return out


def images_report(fetched: dict, emacs_res: dict | None = None) -> dict:
    """What the extension shows: saved / reused / skipped and why (receiver + Emacs side)."""
    em = (emacs_res or {}).get("images") or {}
    reasons = {}
    for sk in fetched.get("skipped", []):
        reasons[sk["reason"]] = reasons.get(sk["reason"], 0) + 1
    for r in em.get("reasons") or []:
        reasons[str(r)] = reasons.get(str(r), 0) + 1
    skipped = len(fetched.get("skipped", [])) + int(em.get("skipped") or 0)
    if not em and fetched.get("images"):   # Emacs did not report (older org-clipper.el): count unique files
        saved = len({i["sha256"] for i in fetched["images"]})
        reused = 0
    else:
        saved, reused = int(em.get("saved") or 0), int(em.get("reused") or 0)
    return {"saved": saved, "reused": reused, "skipped": skipped, "reasons": reasons}


def build_payload(body: dict, cfg: "Config") -> dict:
    url = _s(body.get("url"), 4000)
    if url and urlsplit(url).scheme not in ("http", "https", "file"):
        url = ""
    out = {k: _s(body.get(k), 4000).strip() for k in STR_FIELDS}
    out["url"] = url
    out["note"] = _s(body.get("note"), 200000).strip()
    if not out["domain"] and url:
        out["domain"] = urlsplit(url).hostname or ""
    tags = body.get("tags") or []
    if isinstance(tags, str):
        tags = re.split(r"[\s,:]+", tags)
    out["tags"] = [re.sub(r"[^\w@#%-]", "_", t.strip().lstrip("#"))
                   for t in tags if isinstance(t, str) and t.strip()][:50]
    out["template"] = _s(body.get("template"), 100)
    out["clip_id"] = clean_clip_id(body.get("clip_id"))
    fields = clean_fields(body.get("fields"))
    if fields:
        out["fields"] = fields
    ih = body.get("inline_highlights")
    mark_as = "org" if ih == "org" else ("strong" if ih in (True, "bold", "strong") else "unwrap")
    out["inline_highlights"] = mark_as
    opts = clean_options(body.get("options"))
    if opts is not None:
        out["options"] = opts
    dest = clean_destination(body.get("destination"))
    if dest:
        out["destination"] = dest
    content_html = _s(body.get("content_html"), MAX_BODY)
    sel_html = _s(body.get("selection_html"), MAX_BODY)
    ic = (opts or {}).get("include_content")
    if ic == "none":
        content_html = sel_html = ""
    elif ic == "selection" and sel_html.strip():
        content_html = ""
    content_hl_ids: set[str] = set()
    sel_hl_ids: set[str] = set()
    out["content"] = html_to_org(content_html, url, mark_as=mark_as, wrap=cfg.wrap, columns=cfg.columns,
                                 emitted_ids=content_hl_ids if mark_as == "org" else None)
    out["selection"] = html_to_org(sel_html, url, mark_as=mark_as, wrap=cfg.wrap, columns=cfg.columns,
                                   emitted_ids=sel_hl_ids if mark_as == "org" else None)
    out["save_images"] = bool((opts or {}).get("save_images"))
    if out["save_images"]:
        org_all = out["content"] + "\n" + out["selection"]
        cands = image_candidates(content_html, url, org_all)
        for u in image_candidates(sel_html, url, org_all):
            if u not in cands:
                cands.append(u)
        out["image_candidates"] = cands
    out["selection_text"] = _s(body.get("selection_text"), 200000)
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", content_html or sel_html))
    out["words"] = len(text.split())
    hls = []
    raw = body.get("highlights") or []
    if (opts or {}).get("include_highlights") is False:
        raw = []
    if isinstance(raw, list):
        raw = [h for h in raw if isinstance(h, dict)][:1000]
        # highlights stay one line per paragraph: quotes read better unwrapped
        orgs = html_list_to_org([_s(h.get("html")) or html.escape(_s(h.get("text"))) for h in raw],
                                url, wrap="none", columns=cfg.columns)
        for h, org in zip(raw, orgs):
            hid = _s(h.get("id"), 100)
            color = _s(h.get("color"), 20).lower()
            hls.append({
                "id": hid,
                "text": _s(h.get("text")).strip(),
                "org": org or _s(h.get("text")).strip(),
                "color": color if color in COLORS else "yellow",
                "note": _s(h.get("note"), 100000).strip(),
                "created": _s(h.get("created"), 40),
                "link": _s(h.get("link"), 6000),
                "in_content": bool(hid and hid in content_hl_ids),
                "in_selection": bool(hid and hid in sel_hl_ids),
            })
    out["highlights"] = hls
    out["clipped_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    return out


# --------------------------------------------------------------------------
# Emacs bridge
# --------------------------------------------------------------------------

class EmacsError(RuntimeError):
    state = "down"        # down: no Emacs server; busy: Emacs did not answer in time


class EmacsBusy(EmacsError):
    state = "busy"


BUSY_HINT = ("Emacs is not answering: it is probably waiting for you in the minibuffer "
             "(e.g. 'changed on disk; really edit?', a save or lock question, or an open "
             "debugger). Answer it in Emacs (or press C-g there) and retry.")


def _emacsclient_cmd(cfg: "Config", form: str) -> list:
    cmd = [cfg.emacsclient]
    if cfg.socket:
        cmd += ["-s", cfg.socket]
    return cmd + ["--eval", form]


def emacs_ping(cfg: "Config", timeout: float = 2.5) -> str:
    """'ok', 'busy' (server socket there but Emacs does not evaluate) or 'down'."""
    try:
        r = subprocess.run(_emacsclient_cmd(cfg, "(progn t)"), capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return "busy"
    except FileNotFoundError:
        return "down"
    return "ok" if r.returncode == 0 else "down"


def _lisp_str(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def emacs_call(cfg: "Config", request: dict, timeout: float = 45.0) -> dict:
    cfg.spool.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, req_path = tempfile.mkstemp(prefix="req-", suffix=".json", dir=cfg.spool)
    resp_path = req_path[:-len(".json")] + ".resp.json"
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(request, f, ensure_ascii=False)
        load = ""
        if cfg.elisp and Path(cfg.elisp).exists():
            load = f"(unless (fboundp 'org-clipper-server-call) (load {_lisp_str(str(cfg.elisp))} nil t)) "
        form = f"(progn {load}(org-clipper-server-call {_lisp_str(req_path)} {_lisp_str(resp_path)}))"
        try:
            r = subprocess.run(_emacsclient_cmd(cfg, form), capture_output=True, timeout=timeout)
        except subprocess.TimeoutExpired as e:
            raise EmacsBusy(f"Emacs did not answer within {timeout:.0f}s. " + BUSY_HINT) from e
        except FileNotFoundError as e:
            raise EmacsError(f"emacsclient not found: {cfg.emacsclient}") from e
        if r.returncode != 0:
            msg = (r.stderr or r.stdout).decode("utf-8", "replace").strip()
            raise EmacsError("emacsclient failed: " + msg[-600:])
        try:
            with open(resp_path, encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError as e:
            raise EmacsError("Emacs returned no response: " + r.stdout.decode("utf-8", "replace")[-300:]) from e
    finally:
        for p in (req_path, resp_path):
            try:
                os.unlink(p)
            except FileNotFoundError:
                pass


# --------------------------------------------------------------------------
# config + HTTP
# --------------------------------------------------------------------------

class Config:
    def __init__(self, a: argparse.Namespace):
        self.host = a.host
        self.port = a.port
        self.token_file = Path(a.token_file).expanduser()
        self.token = load_or_create_token(self.token_file)
        origins = list(a.allow_origin or [])
        if not a.no_pinned_origin:
            origins.append(f"chrome-extension://{PINNED_EXTENSION_ID}")
        self.allowed_origins = set(o.rstrip("/") for o in origins)
        self.any_extension = bool(getattr(a, "allow_any_extension_origin", False))
        self.emacsclient = a.emacsclient
        self.socket = a.socket
        self.elisp = Path(a.elisp).expanduser() if a.elisp else None
        self.spool = Path(a.spool).expanduser()
        self.wrap = a.wrap
        self.columns = a.columns
        self.base_path = "/" + a.base_path.strip("/") if a.base_path.strip("/") else ""
        self.lock = threading.Lock()  # one Emacs call at a time
        self.cache_file = self.spool.parent / "templates-cache.json"
        self.tags_cache_file = self.spool.parent / "tags-cache.json"
        self.ledger = ClipLedger(self.spool.parent / "clip-ids.json")
        self.clip_timeout = float(getattr(a, "clip_timeout", 30) or 30)
        self.templates_timeout = 3.0
        self.ping_timeout = 2.5
        self.images = ImageLimits(a)

    def load_cache(self, path: Path | None = None) -> dict | None:
        p = path or self.cache_file
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def save_cache(self, res: dict, path: Path | None = None) -> None:
        p = path or self.cache_file
        try:
            p.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            tmp = p.with_suffix(".tmp")
            tmp.write_text(json.dumps({**res, "cached_at": time.time()}, ensure_ascii=False), encoding="utf-8")
            os.chmod(tmp, 0o600)
            tmp.replace(p)
        except OSError as e:
            log.warning("could not write cache %s: %s", p.name, e)


def load_or_create_token(path: Path) -> str:
    if path.exists():
        tok = path.read_text().strip()
        if tok:
            return tok
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tok = secrets.token_urlsafe(32)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(tok + "\n")
    os.chmod(path, 0o600)
    log.warning("generated a new token in %s (mode 600)", path)
    return tok


class Handler(BaseHTTPRequestHandler):
    server_version = "org-clipper/" + VERSION
    cfg: Config  # set on the class by make_server

    def log_message(self, fmt, *args):  # never logs headers (token)
        log.info("%s %s", self.address_string(), fmt % args)

    # -- helpers
    def _origin_ok(self) -> tuple[bool, str | None]:
        origin = self.headers.get("Origin")
        if origin is None:
            return True, None  # non-browser client (curl, tests); token still required
        origin = origin.rstrip("/")
        if self.cfg.any_extension and re.match(r"^(chrome|moz)-extension://[A-Za-z0-9-]+$", origin):
            return True, origin
        return origin in self.cfg.allowed_origins, origin

    def _send(self, status: int, obj: dict, origin: str | None = None):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            log.info("client went away before the response was sent (status %s)", status)

    def _path(self) -> str:
        p = urlsplit(self.path).path
        if self.cfg.base_path and p.startswith(self.cfg.base_path + "/"):
            p = p[len(self.cfg.base_path):]
        return p.rstrip("/") or "/"

    def _authed(self) -> bool:
        h = self.headers.get("Authorization", "")
        if not h.startswith("Bearer "):
            return False
        return hmac.compare_digest(h[7:].strip().encode(), self.cfg.token.encode())

    def _read_json(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BODY:
            raise ValueError("body missing or too large")
        body = json.loads(self.rfile.read(n).decode("utf-8"))
        if not isinstance(body, dict):
            raise ValueError("body must be a JSON object")
        return body

    # -- verbs
    def do_OPTIONS(self):
        ok, origin = self._origin_ok()
        if not ok or not origin:
            self.send_response(HTTPStatus.FORBIDDEN)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Vary", "Origin")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        ok, origin = self._origin_ok()
        if not ok:
            return self._send(403, {"ok": False, "error": "origin not allowed"})
        path = self._path()
        if path == "/health":
            out = {"ok": True, "version": VERSION, "idempotent_clips": True}
            if "deep=1" in (urlsplit(self.path).query or "") and self._authed():
                out["emacs_state"] = emacs_ping(self.cfg, self.cfg.ping_timeout)
                if out["emacs_state"] == "busy":
                    out["hint"] = BUSY_HINT
            return self._send(200, out, origin)
        if not self._authed():
            return self._send(401, {"ok": False, "error": "bad or missing token"}, origin)
        if path == "/templates":
            return self._templates(origin)
        if path == "/tags":
            return self._tags(origin)
        if path == "/destinations":
            if not self.cfg.lock.acquire(timeout=2):
                return self._send(503, {"ok": False, "emacs_state": "busy", "error": "Emacs is busy with a clip; retry in a moment"}, origin)
            try:
                res = emacs_call(self.cfg, {"op": "destinations"}, timeout=self.cfg.templates_timeout)
            except EmacsError as e:
                return self._send(503, {"ok": False, "emacs_state": e.state, "error": str(e)}, origin)
            finally:
                self.cfg.lock.release()
            return self._send(200 if res.get("ok") else 500, res, origin)
        return self._send(404, {"ok": False, "error": "not found"}, origin)

    def _duplicate(self, hit: dict, clip_id: str, origin):
        log.info("clip %s… already filed: answering the retry from the ledger", clip_id[:8])
        return self._send(200, _duplicate_response(hit), origin)

    def _templates(self, origin):
        """Live list when Emacs answers quickly, else the last good list (never blocks long)."""
        err: EmacsError
        if self.cfg.lock.acquire(timeout=1.0):
            try:
                res = emacs_call(self.cfg, {"op": "templates"}, timeout=self.cfg.templates_timeout)
                if res.get("ok"):
                    self.cfg.save_cache(res)
                    return self._send(200, {**res, "emacs_state": "ok", "cached": False}, origin)
                err = EmacsError(res.get("error") or "Emacs refused the template request")
            except EmacsError as e:
                err = e
            finally:
                self.cfg.lock.release()
        else:
            err = EmacsBusy("Emacs is still filing another clip. " + BUSY_HINT)
        cached = self.cfg.load_cache()
        if cached and cached.get("templates"):
            return self._send(200, {**cached, "ok": True, "cached": True, "stale": True,
                                    "emacs_state": err.state, "warning": str(err), "error": str(err)}, origin)
        return self._send(503, {"ok": False, "emacs_state": err.state, "error": str(err)}, origin)

    def _tags(self, origin):
        """Live suggestions when Emacs answers quickly, else the last good list or [].

        Never blanks the clip UI: a miss is 200 with an empty list, not 503.
        Uses the same short lock as /templates so a clip cannot stall this, and
        this cannot stall /templates for long.
        """
        err: EmacsError | None = None
        if self.cfg.lock.acquire(timeout=1.0):
            try:
                res = emacs_call(self.cfg, {"op": "tags"}, timeout=self.cfg.templates_timeout)
                if res.get("ok"):
                    tags = res.get("tags") if isinstance(res.get("tags"), list) else []
                    res = {**res, "tags": [str(x) for x in tags if str(x).strip()][:500]}
                    self.cfg.save_cache(res, self.cfg.tags_cache_file)
                    return self._send(200, {**res, "emacs_state": "ok", "cached": False}, origin)
                err = EmacsError(res.get("error") or "Emacs refused the tags request")
            except EmacsError as e:
                err = e
            finally:
                self.cfg.lock.release()
        else:
            err = EmacsBusy("Emacs is still filing another clip. " + BUSY_HINT)
        cached = self.cfg.load_cache(self.cfg.tags_cache_file)
        if cached and isinstance(cached.get("tags"), list):
            return self._send(200, {**cached, "ok": True, "cached": True, "stale": True,
                                    "emacs_state": err.state, "warning": str(err)}, origin)
        return self._send(200, {"ok": True, "tags": [], "cached": True, "stale": True,
                                "emacs_state": err.state, "warning": str(err)}, origin)

    def do_POST(self):
        ok, origin = self._origin_ok()
        if not ok:
            return self._send(403, {"ok": False, "error": "origin not allowed"})
        if not self._authed():
            return self._send(401, {"ok": False, "error": "bad or missing token"}, origin)
        path = self._path()
        if path not in ("/clip", "/convert"):
            return self._send(404, {"ok": False, "error": "not found"}, origin)
        try:
            body = self._read_json()
            cid = clean_clip_id(body.get("clip_id")) if path == "/clip" else ""
            if cid:
                hit = self.cfg.ledger.get(cid)
                if hit:
                    return self._duplicate(hit, cid, origin)
            payload = build_payload(body, self.cfg)
        except (ValueError, json.JSONDecodeError) as e:
            return self._send(400, {"ok": False, "error": f"bad request: {e}"}, origin)
        except ConvertError as e:
            return self._send(500, {"ok": False, "error": str(e)}, origin)
        if path == "/convert":
            return self._send(200, {"ok": True, "payload": payload}, origin)
        if not payload["template"]:
            return self._send(400, {"ok": False, "error": "template key missing"}, origin)
        fetched = {"images": [], "skipped": [], "dir": None}
        cands = payload.pop("image_candidates", None) or []
        if cands:   # before the Emacs lock: a slow CDN must not block other clips
            provided = decode_provided_images(body.get("image_data"), self.cfg.images)
            fetched = fetch_images(cands, self.cfg.images, self.cfg.spool, provided)
            need = [sk["url"] for sk in fetched["skipped"] if sk.get("status") in (401, 403) and sk["url"] not in provided]
            if need and body.get("image_fallback") is True:
                # the browser has the cookies: ask it to fetch these and send the same clip again
                _rm_tree(fetched["dir"])
                return self._send(409, {"ok": False, "need_images": need[: self.cfg.images.max_count],
                                        "error": f"{len(need)} image(s) need the browser's login; retry with image_data"}, origin)
            payload["images"] = fetched["images"]
        try:
            return self._clip_locked(payload, fetched, origin)
        finally:
            _rm_tree(fetched["dir"])

    def _clip_locked(self, payload: dict, fetched: dict, origin):
        def send(status, obj):   # the spooled images are gone before the answer leaves
            _rm_tree(fetched["dir"])
            return self._send(status, obj, origin)

        if not self.cfg.lock.acquire(timeout=3):
            return send(503, {"ok": False, "emacs_state": "busy",
                              "error": "Emacs is still filing the previous clip. " + BUSY_HINT})
        try:  # one capture at a time; fail fast when Emacs is stuck instead of queueing
            if payload["clip_id"]:  # the first attempt may have finished while we waited for the lock
                hit = self.cfg.ledger.get(payload["clip_id"])
                if hit:
                    _rm_tree(fetched["dir"])
                    return self._duplicate(hit, payload["clip_id"], origin)
            state = emacs_ping(self.cfg, self.cfg.ping_timeout)
            if state != "ok":
                msg = BUSY_HINT if state == "busy" else "Emacs server not reachable (is Emacs running with (server-start)?)"
                return send(503, {"ok": False, "emacs_state": state, "error": msg})
            res = emacs_call(self.cfg, {"op": "clip", "template": payload["template"], "data": payload},
                             timeout=self.cfg.clip_timeout)
            if payload.get("save_images") and res.get("ok"):
                res = {**res, "images": images_report(fetched, res)}
            # remember it before answering: if the answer is lost, the retry finds it here
            if payload["clip_id"] and res.get("ok") and not res.get("interactive"):
                self.cfg.ledger.put(payload["clip_id"], res)
        except EmacsError as e:
            return send(503 if e.state == "busy" else 502, {"ok": False, "emacs_state": e.state, "error": str(e)})
        finally:
            self.cfg.lock.release()
        return send(200 if res.get("ok") else 422, res)


def _rm_tree(d) -> None:
    if d:
        shutil.rmtree(d, ignore_errors=True)


def _duplicate_response(hit: dict) -> dict:
    return {**hit, "ok": True, "interactive": False, "duplicate": True,
            "message": "Already filed (a retry of a clip that went through)"}


def make_server(cfg: Config) -> ThreadingHTTPServer:
    Handler.cfg = cfg
    srv = ThreadingHTTPServer((cfg.host, cfg.port), Handler)
    srv.daemon_threads = True
    return srv


def parse_args(argv=None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Org Web Clipper receiver")
    ap.add_argument("--host", default=os.environ.get("ORG_CLIPPER_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("ORG_CLIPPER_PORT", "14580")))
    ap.add_argument("--token-file", default=str(CONFIG_DIR / "token"))
    ap.add_argument("--allow-origin", action="append",
                    help="extra allowed Origin, e.g. moz-extension://<uuid> (repeatable)")
    ap.add_argument("--allow-any-extension-origin", action="store_true",
                    help="accept any chrome-extension:// or moz-extension:// Origin (token still required)")
    ap.add_argument("--no-pinned-origin", action="store_true",
                    help="do not allow the pinned Chrome extension ID by default")
    ap.add_argument("--emacsclient", default=os.environ.get("ORG_CLIPPER_EMACSCLIENT", "emacsclient"))
    ap.add_argument("--socket", default=os.environ.get("ORG_CLIPPER_SOCKET"),
                    help="Emacs server socket name/path (emacsclient -s)")
    ap.add_argument("--elisp", default=str(DEFAULT_ELISP) if DEFAULT_ELISP.exists() else None,
                    help="org-clipper.el to load into Emacs if it is not loaded yet")
    ap.add_argument("--spool", default=str(STATE_DIR / "spool"))
    ap.add_argument("--wrap", choices=["auto", "none", "preserve"], default="auto")
    ap.add_argument("--columns", type=int, default=80)
    ap.add_argument("--base-path", default=os.environ.get("ORG_CLIPPER_BASE_PATH", ""),
                    help="URL prefix to strip when behind a reverse proxy, e.g. /clip")
    ap.add_argument("--clip-timeout", type=float, default=30,
                   help="seconds to wait for Emacs to file a clip (default 30)")
    ap.add_argument("--image-max-count", type=int, default=20, help="images saved per clip (default 20)")
    ap.add_argument("--image-max-bytes", type=int, default=5 * 1024 * 1024, help="bytes per image (default 5 MiB)")
    ap.add_argument("--image-max-total", type=int, default=20 * 1024 * 1024, help="bytes per clip (default 20 MiB)")
    ap.add_argument("--image-timeout", type=float, default=20, help="seconds for all of a clip's images (default 20)")
    ap.add_argument("--image-allow-host", action="append",
                    help="HOST:PORT whose images may be fetched even on a private/loopback address "
                         "(tests, a LAN image server); repeatable. Everything else must be public")
    ap.add_argument("--print-token-path", action="store_true")
    ap.add_argument("-v", "--verbose", action="store_true")
    return ap.parse_args(argv)


def bind_problems(host: str, token: str, token_file: Path | None = None) -> list[tuple[bool, str]]:
    """Safety check before listening (0.10.1). [(fatal, message)]. The receiver speaks plain HTTP and the token is the only
    gate: on a public address it must sit behind a TLS reverse proxy, with a long random token."""
    out: list[tuple[bool, str]] = []
    try:
        loopback = host == "localhost" or ipaddress.ip_address(host).is_loopback
    except ValueError:
        loopback = False
    if not loopback:
        if len(token) < 24:
            out.append((True, f"refusing to listen on {host}: the token is too short for a network-facing receiver "
                              "(delete the token file and restart to generate a 256-bit one)"))
        out.append((False, f"listening on {host}, not loopback: this is plain HTTP. Put a reverse proxy with TLS "
                           "(Caddy, nginx) in front and let only the proxy reach this port; every request needs the bearer token "
                           "(README: Server mode on a VPS)"))
    if token_file is not None:
        try:
            if token_file.stat().st_mode & 0o077:
                out.append((False, f"the token file {token_file} is readable by other users: chmod 600 it"))
        except OSError:
            pass
    return out


def main(argv=None):
    a = parse_args(argv)
    logging.basicConfig(level=logging.INFO if a.verbose else logging.WARNING,
                        format="%(asctime)s %(name)s %(levelname)s %(message)s")
    cfg = Config(a)
    if a.print_token_path:
        print(cfg.token_file)
        return 0
    problems = bind_problems(cfg.host, cfg.token, cfg.token_file)
    for fatal, msg in problems:
        print(("error: " if fatal else "warning: ") + msg, file=sys.stderr, flush=True)
    if any(f for f, _ in problems):
        return 2
    pandoc_bin()
    srv = make_server(cfg)
    print(f"org-clipper-server {VERSION} on http://{cfg.host}:{cfg.port}{cfg.base_path} "
          f"(token file {cfg.token_file})", file=sys.stderr, flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
