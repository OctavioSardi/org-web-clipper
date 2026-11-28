"""0.7: images saved locally - SSRF guard, sniffing, caps, spool, cookie fallback (409)."""
import base64
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import org_clipper_server as s  # noqa: E402

PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
       b"\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82")
JPG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00" + b"\x00" * 64 + b"\xff\xd9"
GIF = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;"
WEBP = b"RIFF\x1a\x00\x00\x00WEBPVP8 " + b"\x00" * 14
AVIF = b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00" + b"\x00" * 16
SVG = b'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'


class ImgHandler(BaseHTTPRequestHandler):
    hits = {}

    def log_message(self, *a):
        pass

    def do_GET(self):
        ImgHandler.hits[self.path] = ImgHandler.hits.get(self.path, 0) + 1
        p = self.path.split("?")[0]
        if p == "/redirect-private":
            self.send_response(302); self.send_header("Location", "http://10.1.2.3/x.png"); self.end_headers(); return
        if p == "/redirect-ok":
            self.send_response(301); self.send_header("Location", "/a.png"); self.end_headers(); return
        if p == "/loop":
            self.send_response(302); self.send_header("Location", "/loop"); self.end_headers(); return
        if p == "/private.png":
            self.send_response(403); self.end_headers(); return
        if p == "/missing.png":
            self.send_response(404); self.end_headers(); return
        if p == "/slow.png":
            time.sleep(3)
        body = {"/a.png": PNG, "/same.png": PNG, "/b.jpg": JPG, "/c.gif": GIF, "/d.webp": WEBP, "/e.avif": AVIF,
                "/slow.png": PNG, "/logo.svg": SVG, "/fake.png": b"<html>not an image</html>",
                "/big.png": PNG + b"\x00" * 3000}.get(p)
        if body is None:
            self.send_response(404); self.end_headers(); return
        self.send_response(200)
        self.send_header("Content-Type", "image/png")   # lies on purpose for /fake.png: bytes decide
        if p != "/big.png":
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def start_img_server():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), ImgHandler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class Args:
    def __init__(self, **kw):
        self.image_max_count = kw.get("count", 20)
        self.image_max_bytes = kw.get("bytes", 2000)
        self.image_max_total = kw.get("total", 20000)
        self.image_timeout = kw.get("timeout", 5)
        self.image_allow_host = kw.get("allow", [])


class GuardTests(unittest.TestCase):
    def test_public_addresses(self):
        for ip in ("8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"):
            self.assertTrue(s.ip_is_public(ip), ip)
        for ip in ("127.0.0.1", "10.0.0.5", "172.16.3.4", "192.168.1.1", "169.254.169.254", "100.64.0.1",
                   "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1",
                   "::ffff:169.254.169.254", "64:ff9b::7f00:1", "2002:7f00:1::", "::", "garbage"):
            self.assertFalse(s.ip_is_public(ip), ip)

    def lim(self, **kw):
        return s.ImageLimits(Args(**kw))

    def skip_reason(self, url, lim=None):
        with self.assertRaises(s.ImageSkip) as cm:
            s.fetch_image(url, lim or self.lim(), time.monotonic() + 3)
        return cm.exception.reason

    def test_literal_private_hosts_blocked(self):
        for u in ("http://127.0.0.1/a.png", "http://localhost/a.png", "http://[::1]/a.png", "http://10.0.0.1/a.png",
                  "http://169.254.169.254/latest/meta-data", "http://0x7f000001/a.png", "http://2130706433/a.png",
                  "http://192.168.0.1:8080/a.png"):
            self.assertIn("blocked", self.skip_reason(u), u)

    def test_schemes_and_userinfo(self):
        for u in ("file:///etc/passwd", "data:image/png;base64,AAAA", "ftp://e.org/a.png", "gopher://e.org/",
                  "javascript:alert(1)"):
            self.assertEqual(self.skip_reason(u), "scheme not allowed", u)
        self.assertEqual(self.skip_reason("http://user:pw@e.org/a.png"), "credentials in URL")

    def test_dns_resolving_to_private_is_blocked(self):
        def fake(host, port, *a, **k):
            ips = {"rebind.example": ["93.184.216.34", "127.0.0.1"], "internal.example": ["10.9.8.7"]}[host]
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in ips]
        with mock.patch.object(s.socket, "getaddrinfo", side_effect=fake), \
             mock.patch.object(s.socket, "create_connection", side_effect=AssertionError("must not connect")):
            self.assertIn("blocked", self.skip_reason("http://internal.example/a.png"))
            self.assertIn("blocked", self.skip_reason("https://rebind.example/a.png"))   # any private answer -> refuse

    def test_connection_is_pinned_to_checked_address(self):
        """DNS rebinding: the socket goes to the address that passed the check, not a fresh lookup."""
        seen = []

        def fake_gai(host, port, *a, **k):
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

        def fake_conn(addr, timeout=None, *a, **k):
            seen.append(addr)
            raise OSError("stop here")
        with mock.patch.object(s.socket, "getaddrinfo", side_effect=fake_gai), \
             mock.patch.object(s.socket, "create_connection", side_effect=fake_conn):
            self.assertTrue(self.skip_reason("http://pinned.example/a.png").startswith("network error"))
        self.assertEqual(seen, [("93.184.216.34", 80)])

    def test_sniff(self):
        self.assertEqual([s.sniff_image(b) for b in (PNG, JPG, GIF, WEBP, AVIF, SVG, b"<html>", b"")],
                         ["png", "jpg", "gif", "webp", "avif", "svg", None, None])

    def test_candidates_follow_org_links(self):
        h = ('<img src="/a.png?x=1&amp;y=2"><img data-src="b.jpg" src="data:image/gif;base64,R0">'
             '<img srcset="s.jpg 1x, l.jpg 2x"><img src="javascript:x">')
        org = s.html_to_org(h, "https://ex.com/p/art.html")
        self.assertEqual(s.image_candidates(h, "https://ex.com/p/art.html", org),
                         ["https://ex.com/a.png?x=1&y=2", "https://ex.com/p/b.jpg", "https://ex.com/p/l.jpg"])

    def test_short_url_drops_query(self):
        self.assertEqual(s.short_url("https://cdn.e.org/a.png?sig=SECRET"), "https://cdn.e.org/a.png")


class FetchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = start_img_server()
        cls.hostport = f"127.0.0.1:{cls.srv.server_address[1]}"
        cls.base = f"http://{cls.hostport}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown(); cls.srv.server_close()

    def lim(self, **kw):
        kw.setdefault("allow", [self.hostport])
        return s.ImageLimits(Args(**kw))

    def run_fetch(self, paths, provided=None, **kw):
        spool = Path(tempfile.mkdtemp()) / "spool"
        return s.fetch_images([self.base + p for p in paths], self.lim(**kw), spool, provided), spool

    def reasons(self, res):
        return {sk["url"].rsplit("/", 1)[-1]: sk["reason"] for sk in res["skipped"]}

    def test_allow_host_is_exact(self):
        """The test escape hatch opens only that host:port - the receiver's own port stays blocked."""
        res, _ = self.run_fetch(["/a.png"], allow=["127.0.0.1:1"])
        self.assertIn("blocked", res["skipped"][0]["reason"])
        res, _ = self.run_fetch(["/a.png"])
        self.assertEqual(len(res["images"]), 1)

    def test_download_types_dedupe_and_modes(self):
        res, spool = self.run_fetch(["/a.png", "/b.jpg", "/c.gif", "/d.webp", "/e.avif", "/same.png"])
        self.assertEqual(res["skipped"], [])
        names = [i["name"] for i in res["images"]]
        self.assertEqual([n.rsplit(".", 1)[1] for n in names], ["png", "jpg", "gif", "webp", "avif", "png"])
        self.assertEqual(names[0], names[5])                       # same bytes -> same file
        self.assertEqual(len(set(i["file"] for i in res["images"])), 5)
        d = Path(res["dir"])
        self.assertTrue(d.is_relative_to(spool))
        self.assertEqual(d.stat().st_mode & 0o777, 0o700)
        f = Path(res["images"][0]["file"])
        self.assertEqual(f.read_bytes(), PNG)
        self.assertEqual(f.stat().st_mode & 0o777, 0o600)
        self.assertEqual(res["images"][0]["sha256"][:16], names[0].split(".")[0])

    def test_rejects(self):
        res, _ = self.run_fetch(["/fake.png", "/logo.svg", "/big.png", "/missing.png", "/private.png", "/loop",
                                 "/redirect-private"])
        r = self.reasons(res)
        self.assertEqual(res["images"], [])
        self.assertIsNone(res["dir"])                              # nothing saved -> no spool dir
        self.assertEqual(r["fake.png"], "not an image")
        self.assertIn("SVG", r["logo.svg"])
        self.assertEqual(r["big.png"], "too large")                # no Content-Length: stopped while reading
        self.assertEqual(r["missing.png"], "HTTP 404")
        self.assertIn("403", r["private.png"])
        self.assertEqual(r["loop"], "too many redirects")
        self.assertIn("blocked", r["redirect-private"])            # redirect to a private host re-checked

    def test_redirect_followed(self):
        res, _ = self.run_fetch(["/redirect-ok"])
        self.assertEqual(len(res["images"]), 1)
        self.assertEqual(res["images"][0]["url"], self.base + "/redirect-ok")   # keyed by the URL in the Org text

    def test_count_and_total_caps(self):
        res, _ = self.run_fetch(["/a.png", "/b.jpg", "/c.gif"], count=2)
        self.assertEqual(len(res["images"]), 2)
        self.assertEqual(self.reasons(res), {"c.gif": "count limit"})
        res, _ = self.run_fetch(["/a.png", "/b.jpg", "/same.png"], total=len(PNG) + 10)
        self.assertEqual([i["name"].rsplit(".")[1] for i in res["images"]], ["png", "png"])   # dupe costs nothing
        self.assertEqual(self.reasons(res), {"b.jpg": "total size limit"})

    def test_time_cap_does_not_stall(self):
        t = time.monotonic()
        res, _ = self.run_fetch(["/slow.png", "/a.png"], timeout=1)
        self.assertLess(time.monotonic() - t, 2.5)
        self.assertEqual(self.reasons(res), {"slow.png": "time limit"})
        self.assertEqual(len(res["images"]), 1)

    def test_provided_bytes(self):
        lim = self.lim()
        prov = s.decode_provided_images({self.base + "/private.png": base64.b64encode(JPG).decode(),
                                         "file:///etc/passwd": base64.b64encode(PNG).decode(),
                                         self.base + "/x": "!!notbase64"}, lim)
        self.assertEqual(list(prov), [self.base + "/private.png"])
        res, _ = self.run_fetch(["/private.png"], provided=prov)
        self.assertEqual(res["images"][0]["name"].rsplit(".")[1], "jpg")
        prov = {self.base + "/private.png": b"<html>login page</html>"}
        res, _ = self.run_fetch(["/private.png"], provided=prov)
        self.assertEqual(self.reasons(res), {"private.png": "not an image"})


class ClipImageTests(unittest.TestCase):
    """POST /clip with save_images: Emacs gets spool files; 401/403 -> 409 need_images; spool cleaned."""

    @classmethod
    def setUpClass(cls):
        cls.img = start_img_server()
        cls.hostport = f"127.0.0.1:{cls.img.server_address[1]}"
        cls.base = f"http://{cls.hostport}"
        cls.tmp = tempfile.mkdtemp()
        cls.seen = os.path.join(cls.tmp, "seen.json")
        fake = os.path.join(cls.tmp, "fake-emacsclient")
        with open(fake, "w") as f:
            f.write("#!/usr/bin/env python3\nimport sys,json,re,os\nform=sys.argv[-1]\n"
                    "if form=='(progn t)': print('t'); sys.exit(0)\n"
                    "req,resp=re.findall(r'\"([^\"]+\\.json)\"',form)[-2:]\n"
                    "r=json.load(open(req))\nd=r['data']\n"
                    "imgs=d.get('images') or []\n"
                    "info=[{'url':i['url'],'exists':os.path.exists(i['file']),'mode':oct(os.stat(i['file']).st_mode&0o777)} for i in imgs]\n"
                    f"json.dump({{'images':info,'save':d.get('save_images'),'content':d.get('content')}},open({cls.seen!r},'w'))\n"
                    "out={'ok':True,'file':'~/org/x.org','heading':d['title'],'images':{'saved':len({i['sha256'] for i in imgs}),'reused':0,'skipped':0,'reasons':[]}}\n"
                    "json.dump(out,open(resp,'w'))\n")
        os.chmod(fake, 0o755)

        class A:
            host = "127.0.0.1"; port = 0; token_file = os.path.join(cls.tmp, "token")
            allow_origin = ["chrome-extension://abc"]; no_pinned_origin = True; allow_any_extension_origin = False
            emacsclient = fake; socket = None; elisp = None; spool = os.path.join(cls.tmp, "spool")
            wrap = "auto"; columns = 80; base_path = "/clip"
            image_max_count = 20; image_max_bytes = 2000; image_max_total = 20000; image_timeout = 5
            image_allow_host = [cls.hostport]
        cfg = s.Config(A())
        cfg.clip_timeout = 5
        cls.cfg = cfg
        cls.srv = s.make_server(cfg)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown(); cls.img.shutdown(); cls.srv.server_close(); cls.img.server_close()

    def setUp(self):
        if os.path.exists(self.seen):
            os.unlink(self.seen)
        self.cfg.ledger.entries.clear()

    def post(self, body):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}/clip/clip", data=json.dumps(body).encode(),
                                   headers={"Content-Type": "application/json", "Authorization": "Bearer " + self.cfg.token})
        try:
            with urllib.request.urlopen(r, timeout=15) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def body(self, imgs, save=True, **kw):
        html = "<p>Text</p>" + "".join(f'<img src="{self.base}{p}">' for p in imgs)
        return dict({"template": "wa", "title": "T", "url": self.base + "/page.html", "content_html": html,
                     "options": {"save_images": save}}, **kw)

    def seen_data(self):
        with open(self.seen) as f:
            return json.load(f)

    def spool_dirs(self):
        sp = Path(self.cfg.spool)
        return [p for p in sp.glob("img-*")] if sp.exists() else []

    def test_off_by_default(self):
        ImgHandler.hits.clear()
        st, res = self.post(self.body(["/a.png"], save=False))
        self.assertEqual(st, 200)
        self.assertEqual(self.seen_data()["images"], [])
        self.assertFalse(self.seen_data()["save"])
        self.assertEqual(ImgHandler.hits, {})          # nothing fetched

    def test_saved_files_reach_emacs_then_spool_is_cleaned(self):
        st, res = self.post(self.body(["/a.png", "/b.jpg", "/fake.png", "/big.png"]))
        self.assertEqual(st, 200, res)
        d = self.seen_data()
        self.assertEqual([i["url"].rsplit("/", 1)[1] for i in d["images"]], ["a.png", "b.jpg"])
        self.assertTrue(all(i["exists"] and i["mode"] == "0o600" for i in d["images"]))
        self.assertIn(f"[[{self.base}/a.png]]", d["content"])   # Emacs rewrites the links, not the receiver
        self.assertEqual(res["images"]["saved"], 2)
        self.assertEqual(res["images"]["skipped"], 2)
        self.assertEqual(res["images"]["reasons"], {"not an image": 1, "too large": 1})
        self.assertEqual(self.spool_dirs(), [])

    def test_login_images_ask_the_browser(self):
        st, res = self.post(self.body(["/a.png", "/private.png"], image_fallback=True))
        self.assertEqual(st, 409)
        self.assertEqual(res["need_images"], [self.base + "/private.png"])
        self.assertFalse(os.path.exists(self.seen))   # Emacs not called
        self.assertEqual(self.spool_dirs(), [])
        b = self.body(["/a.png", "/private.png"], image_fallback=False,
                      image_data={self.base + "/private.png": base64.b64encode(GIF).decode()})
        st, res = self.post(b)
        self.assertEqual(st, 200, res)
        self.assertEqual(len(self.seen_data()["images"]), 2)
        self.assertEqual(res["images"]["saved"], 2)

    def test_login_images_without_fallback_keep_remote_link(self):
        st, res = self.post(self.body(["/a.png", "/private.png"]))
        self.assertEqual(st, 200)
        self.assertEqual(res["images"]["saved"], 1)
        self.assertEqual(res["images"]["skipped"], 1)

    def test_private_page_images_blocked_even_with_save(self):
        b = self.body([])
        b["content_html"] = '<img src="http://127.0.0.1:%d/health">' % self.port   # the receiver itself
        st, res = self.post(b)
        self.assertEqual(st, 200)
        self.assertEqual(self.seen_data()["images"], [])
        self.assertEqual(list(res["images"]["reasons"]), ["blocked address (private, loopback or link-local)"])

    def test_convert_does_not_fetch(self):
        ImgHandler.hits.clear()
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}/clip/convert", data=json.dumps(self.body(["/c.gif"])).encode(),
                                   headers={"Content-Type": "application/json", "Authorization": "Bearer " + self.cfg.token})
        with urllib.request.urlopen(r, timeout=10) as resp:
            out = json.loads(resp.read())
        self.assertEqual(ImgHandler.hits, {})
        self.assertEqual(out["payload"].get("image_candidates"), [self.base + "/c.gif"])


if __name__ == "__main__":
    unittest.main()
