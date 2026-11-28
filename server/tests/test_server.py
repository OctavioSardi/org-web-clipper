import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import org_clipper_server as s  # noqa: E402

BASE = "https://example.org/wiki/Page"


class CleanHtmlTests(unittest.TestCase):
    def test_drops_scripts_and_noise(self):
        out = s.clean_html('<div class="a"><script>x()</script><p style="c">Hi <span>there</span></p><button>no</button></div>')
        self.assertEqual(out, "<p>Hi there</p>")

    def test_absolutizes_links_and_images(self):
        out = s.clean_html('<a href="/x">x</a><img src="i.png" alt="A">', BASE)
        self.assertIn('href="https://example.org/x"', out)
        self.assertIn('src="https://example.org/wiki/i.png"', out)

    def test_lazy_images_and_data_uris(self):
        self.assertIn('src="https://example.org/real.png"', s.clean_html('<img src="data:image/gif;base64,AA" data-src="/real.png">', BASE))
        self.assertEqual(s.clean_html('<img src="data:image/gif;base64,AA">', BASE), "")
        self.assertIn("big.png", s.clean_html('<img srcset="small.png 300w, big.png 900w">', BASE))

    def test_js_and_fragment_links_unwrapped(self):
        self.assertEqual(s.clean_html('<a href="javascript:void(0)">a</a> <a href="#n">b</a>'), "a b")

    def test_code_language(self):
        self.assertIn('<pre class="python">', s.clean_html('<pre class="language-python highlight">x</pre>'))

    def test_marks(self):
        self.assertEqual(s.clean_html("<mark>x</mark>"), "x")
        self.assertEqual(s.clean_html("<mark>x</mark>", mark_as="strong"), "<strong>x</strong>")


class OrgTests(unittest.TestCase):
    def test_heading_normalization_and_drawers(self):
        org = s.html_to_org('<h2 id="a">Top</h2><p>t</p><h3 id="b">Sub</h3><p>u</p>')
        self.assertTrue(org.startswith("* Top"))
        self.assertIn("** Sub", org)
        self.assertNotIn("CUSTOM_ID", org)

    def test_table_list_code(self):
        org = s.html_to_org("<ul><li>a</li><li>b</li></ul><table><tr><th>h</th></tr><tr><td>1</td></tr></table>"
                            '<pre><code class="language-elisp">(+ 1 2)</code></pre>')
        self.assertIn("- a\n- b", org)
        self.assertIn("| h |", org)
        self.assertIn("#+begin_src elisp", org)

    def test_links_and_images(self):
        org = s.html_to_org('<p><a href="/w">wiki</a> <img src="/p.png" alt=""></p>', BASE)
        self.assertIn("[[https://example.org/w][wiki]]", org)
        self.assertIn("[[https://example.org/p.png]]", org)

    def test_wrap(self):
        org = s.html_to_org("<p>" + "word " * 60 + "</p>")
        self.assertTrue(all(len(line) <= 80 for line in org.splitlines()))

    def test_batch_conversion(self):
        out = s.html_list_to_org(["<b>bold</b>", "a &amp; b", "", "<p>1</p><p>2</p>"])
        self.assertEqual(out, ["*bold*", "a & b", "", "1\n\n2"])

    def test_example_blocks_escaped(self):
        org = s.html_to_org("<h3>Top</h3><pre>* TODO inside\n#+title: x\nplain</pre>")
        self.assertIn("* Top", org)
        self.assertIn(",* TODO inside", org)
        self.assertIn(",#+title: x", org)

    def test_pilcrow_and_brackets(self):
        org = s.html_to_org('<h2>Title <a href="#t">\u00b6</a></h2><p>[<a href="/c">Contents</a>]</p>', BASE)
        self.assertIn("* Title\n", org + "\n")
        self.assertIn("[ [[https://example.org/c][Contents]] ]", org)

    def test_empty(self):
        self.assertEqual(s.html_to_org("   "), "")


class FakeArgs:
    def __init__(self, tmp, port, emacsclient):
        self.host = "127.0.0.1"; self.port = port; self.token_file = os.path.join(tmp, "token")
        self.allow_origin = ["chrome-extension://abc"]; self.no_pinned_origin = True
        self.allow_any_extension_origin = False
        self.emacsclient = emacsclient; self.socket = None; self.elisp = None
        self.spool = os.path.join(tmp, "spool"); self.wrap = "auto"; self.columns = 80; self.base_path = "/clip"


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        # fake emacsclient: answers the request file with a canned response
        fake = os.path.join(cls.tmp, "fake-emacsclient")
        busy = os.path.join(cls.tmp, "busy")  # exists -> this fake Emacs hangs like one stuck in a prompt
        with open(fake, "w") as f:
            f.write("#!/usr/bin/env python3\nimport sys,json,re,os,time\nform=sys.argv[-1]\n"
                    f"if os.path.exists({busy!r}): time.sleep(30)\n"
                    "if form=='(progn t)': print('t'); sys.exit(0)\n"
                    "req,resp=re.findall(r'\"([^\"]+\\.json)\"',form)[-2:]\n"
                    "r=json.load(open(req))\n"
                    "out={'ok':True,'templates':[{'key':'wa','label':'A'}],'default':'wa'} if r['op']=='templates' else "
                    "{'ok':True,'files':['~/org/a.org'],'dirs':['~/org/'],'op':r['op']} if r['op']=='destinations' else "
                    "{'ok':True,'file':'~/org/clips.org','heading':r['data']['title'],'got':r['data']}\n"
                    "json.dump(out,open(resp,'w'))\n")
        os.chmod(fake, 0o755)
        cfg = s.Config(FakeArgs(cls.tmp, 0, fake))
        cfg.templates_timeout = cfg.clip_timeout = 1.5
        cfg.ping_timeout = 0.7
        cls.cfg, cls.busy = cfg, busy
        cls.srv = s.make_server(cfg)
        cls.port = cls.srv.server_address[1]
        cls.token = cfg.token
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def req(self, path, body=None, token=True, origin=None, method=None):
        h = {"Content-Type": "application/json"}
        if token:
            h["Authorization"] = "Bearer " + (self.token if token is True else token)
        if origin:
            h["Origin"] = origin
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, headers=h, method=method)
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, dict(resp.headers), json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as e:
            body = e.read()
            return e.code, dict(e.headers), json.loads(body) if body else {}

    def test_token_file_mode(self):
        self.assertEqual(os.stat(os.path.join(self.tmp, "token")).st_mode & 0o777, 0o600)

    def test_health_no_auth(self):
        code, _, body = self.req("/clip/health", token=False)
        self.assertEqual((code, body["ok"]), (200, True))

    def test_auth_required(self):
        self.assertEqual(self.req("/templates", token=False)[0], 401)
        self.assertEqual(self.req("/templates", token="wrong")[0], 401)

    def test_origin(self):
        code, h, _ = self.req("/templates", origin="chrome-extension://abc")
        self.assertEqual(code, 200)
        self.assertEqual(h.get("Access-Control-Allow-Origin"), "chrome-extension://abc")
        self.assertEqual(self.req("/templates", origin="https://evil.example")[0], 403)
        self.assertEqual(self.req("/templates", origin="https://evil.example", method="OPTIONS", token=False)[0], 403)
        self.assertEqual(self.req("/templates", origin="chrome-extension://abc", method="OPTIONS", token=False)[0], 204)

    def test_clip_roundtrip(self):
        code, _, body = self.req("/clip/clip", {
            "template": "wa", "mode": "article", "url": "https://example.org/a", "title": "T",
            "tags": ["a b", "#c"], "content_html": "<h1>H</h1><p>x <a href='/y'>y</a></p>",
            "highlights": [{"id": "1", "text": "x", "html": "<b>x</b>", "color": "green", "note": "n"},
                           {"id": "2", "text": "z", "color": "nope"}]})
        self.assertEqual(code, 200, body)
        got = body["got"]
        self.assertEqual(got["content"], "* H\nx [[https://example.org/y][y]]")
        self.assertEqual(got["tags"], ["a_b", "c"])
        self.assertEqual([h["org"] for h in got["highlights"]], ["*x*", "z"])
        self.assertEqual(got["highlights"][1]["color"], "yellow")
        self.assertEqual(os.listdir(os.path.join(self.tmp, "spool")), [])

    def test_options_and_destination(self):
        base = {"template": "wa", "url": "https://example.org/a", "title": "T",
                "content_html": "<p>full</p>", "selection_html": "<p>sel</p>",
                "highlights": [{"id": "1", "text": "x", "color": "aqua"}]}
        code, _, body = self.req("/clip", dict(base, options={
            "include_content": "none", "include_highlights": True, "include_colors": False,
            "color_as_tags": True, "highlight_style": "subheading", "evil": "x"},
            destination={"type": "directory", "path": "clips/"}))
        self.assertEqual(code, 200, body)
        got = body["got"]
        self.assertEqual(got["options"], {"include_content": "none", "include_highlights": True,
                                          "include_colors": False, "color_as_tags": True,
                                          "highlight_style": "subheading"})
        self.assertEqual((got["content"], got["selection"]), ("", ""))
        self.assertEqual(got["highlights"][0]["color"], "aqua")
        self.assertEqual(got["destination"], {"type": "directory", "path": "clips/"})
        got = self.req("/clip", dict(base, options={"include_content": "selection",
                                                    "include_highlights": False}))[2]["got"]
        self.assertEqual((got["content"], got["selection"], got["highlights"]), ("", "sel", []))
        got = self.req("/clip", dict(base, options={"highlight_style": "bogus"},
                                     destination={"type": "file", "path": "r.org", "headline": " A\n B ",
                                                  "datetree": True}))[2]["got"]
        self.assertEqual(got["options"], {})
        self.assertEqual(got["destination"], {"type": "file", "path": "r.org", "headline": "A B", "datetree": True})
        self.assertNotIn("options", self.req("/clip", base)[2]["got"])
        self.assertEqual(self.req("/clip", dict(base, destination={"type": "file", "path": "x.txt"}))[0], 400)
        self.assertEqual(self.req("/clip", dict(base, destination={"type": "file", "path": ""}))[0], 400)
        # the template's own destination: no override sent
        self.assertNotIn("destination", self.req("/clip", dict(base, destination={"type": "template"}))[2]["got"])

    def test_destinations_endpoint(self):
        self.assertEqual(self.req("/destinations", token=False)[0], 401)
        code, _, body = self.req("/clip/destinations")
        self.assertEqual((code, body["files"], body["op"]), (200, ["~/org/a.org"], "destinations"))

    def test_busy_emacs_templates_from_cache_and_fast_clip_error(self):
        # a good answer fills the cache (memory-free: on disk next to the spool)
        self.assertFalse(self.req("/templates")[2]["cached"])
        self.assertTrue(self.cfg.cache_file.exists())
        self.assertEqual(os.stat(self.cfg.cache_file).st_mode & 0o777, 0o600)
        open(self.busy, "w").close()
        try:
            t0 = time.time()
            code, _, body = self.req("/templates")
            self.assertEqual((code, body["cached"], body["emacs_state"]), (200, True, "busy"))
            self.assertEqual(body["templates"][0]["key"], "wa")
            self.assertIn("minibuffer", body["warning"])
            self.assertLess(time.time() - t0, 4)
            t0 = time.time()
            code, _, body = self.req("/clip", {"template": "wa", "title": "x", "url": "https://e.org/"})
            self.assertEqual((code, body["emacs_state"]), (503, "busy"))
            self.assertIn("minibuffer", body["error"])
            self.assertLess(time.time() - t0, 3)
            code, _, body = self.req("/health?deep=1")
            self.assertEqual(body["emacs_state"], "busy")
        finally:
            os.unlink(self.busy)
        self.assertEqual(self.req("/health?deep=1")[2]["emacs_state"], "ok")
        self.assertNotIn("emacs_state", self.req("/health", token=False)[2])  # no Emacs probe without the token

    def test_templates_do_not_queue_behind_a_running_clip(self):
        self.req("/templates")
        self.cfg.lock.acquire()  # a clip in progress
        try:
            t0 = time.time()
            code, _, body = self.req("/templates")
            self.assertEqual((code, body["cached"]), (200, True))
            self.assertLess(time.time() - t0, 2.5)
            t0 = time.time()
            self.assertEqual(self.req("/clip", {"template": "wa", "title": "x"})[0], 503)
            self.assertLess(time.time() - t0, 4.5)
        finally:
            self.cfg.lock.release()

    def test_bad_requests(self):
        self.assertEqual(self.req("/clip", {"title": "no template"})[0], 400)
        self.assertEqual(self.req("/nope", {})[0], 404)



class HlMarkTests(unittest.TestCase):
    """0.4: highlight marks -> org-reader [[hl:COLOR][text]][fn:: note]."""

    def org(self, h):
        return s.html_to_org(h, "http://e.x/", mark_as="org", wrap="none")

    def test_basic_and_note(self):
        o = self.org('<p>A <mark data-hl="green" data-hl-id="1" data-note="why [it] matters">big idea</mark>.</p>')
        self.assertEqual(o, "A [[hl:green][big idea]][fn:: why (it) matters].")

    def test_span_form_and_emphasis_inside(self):
        o = self.org('<p><span data-hl="aqua" data-hl-id="2">one <em>two</em></span> three</p>')
        self.assertEqual(o, "[[hl:aqua][one /two/]] three")

    def test_split_text_nodes_merge(self):
        o = self.org('<p><mark data-hl="blue" data-hl-id="3">alpha</mark> <em><mark data-hl="blue" data-hl-id="3">beta</mark></em>'
                     ' <mark data-hl="blue" data-hl-id="3" data-note="n">gamma</mark></p>')
        self.assertEqual(o, "[[hl:blue][alpha /beta/ gamma]][fn:: n]")

    def test_different_ids_stay_apart(self):
        o = self.org('<p><mark data-hl="blue" data-hl-id="a">x</mark> <mark data-hl="blue" data-hl-id="b">y</mark></p>')
        self.assertEqual(o, "[[hl:blue][x]] [[hl:blue][y]]")

    def test_highlight_inside_link_is_dropped(self):
        o = self.org('<p><a href="/p">see <mark data-hl="red" data-hl-id="4">this</mark></a></p>')
        self.assertEqual(o, "[[http://e.x/p][see this]]")

    def test_link_inside_highlight_splits(self):
        o = self.org('<p><mark data-hl="purple" data-hl-id="5" data-note="z">read <a href="/q">the doc</a> now</mark></p>')
        self.assertEqual(o, "[[hl:purple][read]] [[http://e.x/q][the doc]] [[hl:purple][now]][fn:: z]")

    def test_unsafe_text_stays_plain(self):
        o = self.org('<p><mark data-hl="yellow" data-hl-id="6">array[0]</mark> ok</p>')
        self.assertEqual(o, "array[0] ok")

    def test_unknown_color_and_plain_marks(self):
        o = self.org('<p><mark data-hl="Hot&quot;Pink" data-hl-id="7">x</mark> <mark>y</mark></p>')
        self.assertEqual(o, "[[hl:yellow][x]] y")

    def test_other_spans_removed(self):
        o = self.org('<p><span class="a" id="b">plain</span> <mark data-hl="pink" data-hl-id="8">p</mark></p>')
        self.assertEqual(o, "plain [[hl:pink][p]]")

    def test_list_and_heading(self):
        o = self.org('<h2><mark data-hl="orange" data-hl-id="9">Title</mark></h2><ul><li><mark data-hl="green" data-hl-id="10">item</mark></li></ul>')
        self.assertIn("* [[hl:orange][Title]]", o)
        self.assertIn("- [[hl:green][item]]", o)

    def test_payload_modes(self):
        tmp = tempfile.mkdtemp()
        cfg = s.Config(FakeArgs(tmp, 0, "emacsclient"))
        body = {"url": "http://e.x/", "content_html": '<p><mark data-hl="green" data-hl-id="1">hi</mark> there</p>'}
        self.assertEqual(s.build_payload({**body, "inline_highlights": "org"}, cfg)["content"], "[[hl:green][hi]] there")
        self.assertEqual(s.build_payload({**body, "inline_highlights": True}, cfg)["content"], "*hi* there")
        self.assertEqual(s.build_payload({**body, "inline_highlights": "bold"}, cfg)["content"], "*hi* there")
        self.assertEqual(s.build_payload(body, cfg)["content"], "hi there")

if __name__ == "__main__":
    unittest.main()
