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
                    "out={'ok':True,'templates':[{'key':'wa','label':'A','builtin':True},{'key':'mj','label':'M','builtin':False}],'default':'wa'} if r['op']=='templates' else "
                    "{'ok':True,'tags':['inbox','reading','work'],'agenda':True,'limit':500} if r['op']=='tags' else "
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

    def test_tags_auth_and_shape(self):
        self.assertEqual(self.req("/tags", token=False)[0], 401)
        self.assertEqual(self.req("/tags", token="wrong")[0], 401)
        self.assertEqual(self.req("/tags", origin="https://evil.example")[0], 403)
        code, h, body = self.req("/tags", origin="chrome-extension://abc")
        self.assertEqual(code, 200)
        self.assertEqual(h.get("Access-Control-Allow-Origin"), "chrome-extension://abc")
        self.assertTrue(body["ok"])
        self.assertEqual(body["tags"], ["inbox", "reading", "work"])
        self.assertFalse(body.get("cached"))
        self.assertEqual(os.stat(self.cfg.tags_cache_file).st_mode & 0o777, 0o600)

    def test_busy_emacs_tags_from_cache_without_hanging_templates(self):
        self.assertFalse(self.req("/templates")[2].get("cached"))
        self.assertFalse(self.req("/tags")[2]["cached"])
        open(self.busy, "w").close()
        try:
            import time
            t0 = time.time()
            code, _, body = self.req("/tags")
            self.assertLess(time.time() - t0, 4)
            self.assertEqual((code, body["ok"], body["cached"], body["emacs_state"]), (200, True, True, "busy"))
            self.assertEqual(body["tags"], ["inbox", "reading", "work"])
            t0 = time.time()
            code, _, tbody = self.req("/templates")
            self.assertLess(time.time() - t0, 4)
            self.assertEqual((code, tbody.get("cached"), tbody.get("emacs_state")), (200, True, "busy"))
        finally:
            os.unlink(self.busy)

    def test_tags_empty_list_when_no_cache_and_emacs_down(self):
        # a fresh cache-less server: busy with no tags cache still answers 200 []
        other = os.path.join(self.tmp, "empty-tags")
        os.makedirs(other, exist_ok=True)
        # reuse this server but move the cache aside
        path = self.cfg.tags_cache_file
        bak = str(path) + ".bak"
        if path.exists():
            os.replace(path, bak)
        open(self.busy, "w").close()
        try:
            code, _, body = self.req("/tags")
            self.assertEqual(code, 200)
            self.assertEqual(body["tags"], [])
            self.assertTrue(body["stale"])
            self.assertEqual(body["emacs_state"], "busy")
        finally:
            os.unlink(self.busy)
            if os.path.exists(bak):
                os.replace(bak, path)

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

    def test_builtin_flag_survives_the_template_cache(self):
        # 0.11: the extension hides Emacs' out-of-the-box templates by this flag, also from a cached answer
        code, _, live = self.req("/templates")
        self.assertEqual((code, live["cached"]), (200, False))
        flags = {"wa": True, "mj": False}
        self.assertEqual({t["key"]: t["builtin"] for t in live["templates"]}, flags)
        open(self.busy, "w").close()
        try:
            code, _, cached = self.req("/templates")
        finally:
            os.unlink(self.busy)
        self.assertEqual((code, cached["cached"]), (200, True))
        self.assertEqual({t["key"]: t["builtin"] for t in cached["templates"]}, flags)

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

    def test_selection_payload_modes(self):
        tmp = tempfile.mkdtemp()
        cfg = s.Config(FakeArgs(tmp, 0, "emacsclient"))
        body = {"url": "http://e.x/", "selection_html": '<p><mark data-hl="green" data-hl-id="1" data-note="n">hi</mark> there</p>'}
        self.assertEqual(s.build_payload({**body, "inline_highlights": "org"}, cfg)["selection"], "[[hl:green][hi]][fn:: n] there")
        self.assertEqual(s.build_payload({**body, "inline_highlights": True}, cfg)["selection"], "*hi* there")
        self.assertEqual(s.build_payload({**body, "inline_highlights": "bold"}, cfg)["selection"], "*hi* there")
        self.assertEqual(s.build_payload(body, cfg)["selection"], "hi there")

    def test_emitted_ids_and_in_flags(self):
        tmp = tempfile.mkdtemp()
        cfg = s.Config(FakeArgs(tmp, 0, "emacsclient"))
        body = {
            "url": "http://e.x/",
            "inline_highlights": "org",
            "content_html": (
                '<p><mark data-hl="green" data-hl-id="h1">in body</mark> '
                '<a href="/p"><mark data-hl="red" data-hl-id="h2">in link</mark></a> '
                '<mark data-hl="yellow" data-hl-id="h3">array[0]</mark></p>'
            ),
            "selection_html": '<p><mark data-hl="blue" data-hl-id="h4">in sel</mark></p>',
            "highlights": [
                {"id": "h1", "text": "in body", "color": "green"},
                {"id": "h2", "text": "in link", "color": "red"},
                {"id": "h3", "text": "array[0]", "color": "yellow"},
                {"id": "h4", "text": "in sel", "color": "blue"},
                {"id": "h5", "text": "outside", "color": "purple"},
            ],
        }
        p = s.build_payload(body, cfg)
        self.assertEqual(p["inline_highlights"], "org")
        by_id = {h["id"]: h for h in p["highlights"]}
        self.assertEqual((by_id["h1"]["in_content"], by_id["h1"]["in_selection"]), (True, False))
        self.assertEqual((by_id["h2"]["in_content"], by_id["h2"]["in_selection"]), (False, False))
        self.assertEqual((by_id["h3"]["in_content"], by_id["h3"]["in_selection"]), (False, False))
        self.assertEqual((by_id["h4"]["in_content"], by_id["h4"]["in_selection"]), (False, True))
        self.assertEqual((by_id["h5"]["in_content"], by_id["h5"]["in_selection"]), (False, False))

        p_sel = s.build_payload({**body, "options": {"include_content": "selection"}}, cfg)
        by_id_sel = {h["id"]: h for h in p_sel["highlights"]}
        self.assertEqual((by_id_sel["h1"]["in_content"], by_id_sel["h1"]["in_selection"]), (False, False))
        self.assertEqual((by_id_sel["h4"]["in_content"], by_id_sel["h4"]["in_selection"]), (False, True))

        p_none = s.build_payload({**body, "options": {"include_content": "none"}}, cfg)
        for h in p_none["highlights"]:
            self.assertEqual((h["in_content"], h["in_selection"]), (False, False))

        p_bold = s.build_payload({**body, "inline_highlights": "bold"}, cfg)
        self.assertEqual(p_bold["inline_highlights"], "strong")
        for h in p_bold["highlights"]:
            self.assertEqual((h["in_content"], h["in_selection"]), (False, False))

        p_off = s.build_payload({**body, "inline_highlights": "off"}, cfg)
        self.assertEqual(p_off["inline_highlights"], "unwrap")


class ClipIdTests(unittest.TestCase):
    """0.5: clip_id makes POST /clip idempotent (offline queue retries, lost responses)."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.calls = os.path.join(cls.tmp, "calls.log")      # one line per clip that reached "Emacs"
        cls.down = os.path.join(cls.tmp, "down")            # exists -> fake Emacs server not running
        cls.slow = os.path.join(cls.tmp, "slow")            # exists -> each clip takes 0.6 s
        fake = os.path.join(cls.tmp, "fake-emacsclient")
        with open(fake, "w") as f:
            f.write("#!/usr/bin/env python3\nimport sys,json,re,os,time\nform=sys.argv[-1]\n"
                    f"if os.path.exists({cls.down!r}): sys.exit(1)\n"
                    "if form=='(progn t)': print('t'); sys.exit(0)\n"
                    "req,resp=re.findall(r'\"([^\"]+\\.json)\"',form)[-2:]\n"
                    "r=json.load(open(req))\n"
                    "if r['op']!='clip':\n json.dump({'ok':True,'templates':[]},open(resp,'w')); sys.exit(0)\n"
                    f"if os.path.exists({cls.slow!r}): time.sleep(0.6)\n"
                    f"open({cls.calls!r},'a').write(r['data']['title']+' '+r['data']['clip_id']+'\\n')\n"
                    "ok = r['data']['title'] != 'fail'\n"
                    "out={'ok':ok,'fields':r['data'].get('fields'),'interactive':r['data']['title']=='interactive','file':'~/org/clips.org','heading':r['data']['title'],'line':7,'message':'Clipped'}\n"
                    "if not ok: out['error']='template refused'\n"
                    "json.dump(out,open(resp,'w'))\n")
        os.chmod(fake, 0o755)
        cfg = s.Config(FakeArgs(cls.tmp, 0, fake))
        cfg.clip_timeout = 5
        cfg.ping_timeout = 1.5
        cls.cfg = cfg
        cls.srv = s.make_server(cfg)
        cls.port = cls.srv.server_address[1]
        cls.token = cfg.token
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def setUp(self):
        for p in (self.calls, self.down, self.slow):
            if os.path.exists(p):
                os.unlink(p)
        self.cfg.ledger.entries.clear()

    def post(self, body, path="/clip/clip"):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=json.dumps(body).encode(),
                                   headers={"Content-Type": "application/json", "Authorization": "Bearer " + self.token})
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def n_calls(self):
        if not os.path.exists(self.calls):
            return 0
        with open(self.calls) as f:
            return len(f.read().splitlines())

    CID = "0b6f3a52-7c3e-4d1c-9a41-5e8a1f0c2b77"

    def clip(self, title="T", cid=CID, **kw):
        return self.post(dict({"template": "wa", "title": title, "url": "https://e.org/a", "clip_id": cid}, **kw))

    def test_clip_id_is_validated(self):
        self.assertEqual(s.clean_clip_id(self.CID), self.CID)
        for bad in (None, "", 5, "short", "has space in it", "x" * 65, "../../etc/passwd", "a;b;c;d;e;f;g;h"):
            self.assertEqual(s.clean_clip_id(bad), "", bad)
        cfg = s.Config(FakeArgs(tempfile.mkdtemp(), 0, "emacsclient"))
        self.assertEqual(s.build_payload({"url": "http://e.x/", "clip_id": self.CID}, cfg)["clip_id"], self.CID)
        self.assertEqual(s.build_payload({"url": "http://e.x/", "clip_id": "bad id"}, cfg)["clip_id"], "")

    def test_fields_are_sanitised_data(self):
        long = "x" * 9000
        got = s.clean_fields({"status": "done", "why": "a\x00b", "n": 3, "long": long, "1bad": "x", "has space": "x",
                              "": "x", "../x": "x", "list": ["a"], "obj": {"a": 1}, "flag": True, "none": None,
                              "okid_2-x": "kept", 7: "intkey"})
        self.assertEqual(got["status"], "done")
        self.assertEqual(got["why"], "ab")                      # NUL stripped
        self.assertEqual(got["n"], "3")
        self.assertEqual(len(got["long"]), s.FIELD_VALUE_LIMIT)  # capped
        self.assertEqual(got["okid_2-x"], "kept")
        self.assertEqual(sorted(got), sorted(["status", "why", "n", "long", "okid_2-x"]))
        for junk in (None, "str", [1], 5):
            self.assertEqual(s.clean_fields(junk), {})
        self.assertEqual(len(s.clean_fields({f"f{i}": "v" for i in range(100)})), s.FIELDS_MAX)
        cfg = s.Config(FakeArgs(tempfile.mkdtemp(), 0, "emacsclient"))
        self.assertEqual(s.build_payload({"url": "http://e.x/", "fields": {"a": "b"}}, cfg)["fields"], {"a": "b"})
        self.assertNotIn("fields", s.build_payload({"url": "http://e.x/", "fields": {"1": "b"}}, cfg))
        self.assertNotIn("fields", s.build_payload({"url": "http://e.x/"}, cfg))

    def test_fields_reach_emacs_and_convert(self):
        code, res = self.clip(fields={"status": "reading", "bad id": "x"})
        self.assertEqual((code, res["ok"]), (200, True))
        self.assertEqual(res["fields"], {"status": "reading"})
        code, conv = self.post({"template": "wa", "title": "T", "url": "https://e.org/a", "fields": {"why": "because"}},
                               path="/clip/convert")
        self.assertEqual(code, 200)
        self.assertEqual(conv["payload"]["fields"], {"why": "because"})

    def test_fields_survive_a_retry_of_the_same_clip(self):
        self.clip(fields={"status": "done"})
        code, again = self.clip(fields={"status": "done"})
        self.assertTrue(again["duplicate"])
        self.assertEqual(self.n_calls(), 1)

    def test_retry_with_the_same_id_files_once(self):
        code, first = self.clip()
        self.assertEqual((code, first["ok"], first.get("duplicate")), (200, True, None))
        code, second = self.clip()
        self.assertEqual((code, second["ok"], second["duplicate"]), (200, True, True))
        self.assertEqual((second["file"], second["heading"], second["line"]), (first["file"], first["heading"], first["line"]))
        self.assertEqual(self.n_calls(), 1)
        # a different id (a second, deliberate clip of the same page) is filed again
        self.assertNotIn("duplicate", self.clip(cid="1b6f3a52-7c3e-4d1c-9a41-5e8a1f0c2b77")[1])
        self.assertEqual(self.n_calls(), 2)

    def test_no_id_means_no_dedupe(self):
        self.post({"template": "wa", "title": "A", "url": "https://e.org/"})
        self.post({"template": "wa", "title": "A", "url": "https://e.org/"})
        self.assertEqual(self.n_calls(), 2)

    def test_duplicate_answer_needs_no_emacs(self):
        self.assertEqual(self.clip()[0], 200)
        open(self.down, "w").close()  # Emacs went away after filing; the retry still gets its answer
        code, body = self.clip()
        self.assertEqual((code, body["ok"], body["duplicate"]), (200, True, True))
        # but a new clip really needs Emacs
        self.assertEqual(self.clip(cid="2b6f3a52-7c3e-4d1c-9a41-5e8a1f0c2b77")[0], 503)

    def test_lost_response_then_retry_is_a_duplicate(self):
        # the client sends the clip and hangs up without reading the answer
        import socket
        body = json.dumps({"template": "wa", "title": "Lost", "url": "https://e.org/l", "clip_id": self.CID}).encode()
        open(self.slow, "w").close()
        c = socket.create_connection(("127.0.0.1", self.port))
        c.sendall((f"POST /clip/clip HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n"
                   f"Authorization: Bearer {self.token}\r\nContent-Length: {len(body)}\r\n\r\n").encode() + body)
        time.sleep(0.15)
        c.close()
        deadline = time.time() + 5
        while self.n_calls() < 1 and time.time() < deadline:
            time.sleep(0.05)
        self.assertEqual(self.n_calls(), 1)  # Emacs filed it although nobody listened
        code, again = self.clip(title="Lost")
        self.assertEqual((code, again["duplicate"], again["heading"]), (200, True, "Lost"))
        self.assertEqual(self.n_calls(), 1)

    def test_same_id_at_the_same_time_files_once(self):
        open(self.slow, "w").close()
        out = []
        ts = [threading.Thread(target=lambda: out.append(self.clip(title="Race"))) for _ in range(2)]
        for t in ts: t.start()
        for t in ts: t.join()
        self.assertEqual(self.n_calls(), 1)
        # one of them may have been told "busy" (503) while the other filed; a retry settles it
        code, body = self.clip(title="Race")
        self.assertEqual((code, body["ok"]), (200, True))
        self.assertEqual(self.n_calls(), 1)
        self.assertTrue(any(c == 200 and b.get("ok") for c, b in out))

    def test_failed_clips_are_not_remembered(self):
        code, body = self.clip(title="fail")
        self.assertEqual((code, body["ok"]), (422, False))
        self.assertEqual(self.clip(title="fail")[0], 422)   # tried again, not "duplicate"
        self.assertEqual(self.n_calls(), 2)
        self.assertEqual(self.cfg.ledger.entries, {})

    def test_interactive_results_are_not_remembered(self):
        # "opened in Emacs" files nothing yet: a retry must open it again, not claim it was filed
        self.assertTrue(self.clip(title="interactive")[1]["interactive"])
        self.assertNotIn("duplicate", self.clip(title="interactive")[1])
        self.assertEqual(self.n_calls(), 2)
        self.assertEqual(self.cfg.ledger.entries, {})

    def test_health_advertises_idempotent_clips(self):
        r = urllib.request.urlopen(f"http://127.0.0.1:{self.port}/clip/health")
        body = json.loads(r.read())
        self.assertEqual((body["version"], body["idempotent_clips"]), (s.VERSION, True))


class LedgerTests(unittest.TestCase):
    def test_persisted_mode_600_and_reloaded(self):
        path = Path(tempfile.mkdtemp()) / "state" / "clip-ids.json"
        a = s.ClipLedger(path)
        a.put("a" * 12, {"ok": True, "file": "f.org", "heading": "H", "line": 3, "secret": "never stored"})
        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        b = s.ClipLedger(path)
        self.assertEqual(b.get("a" * 12), {"file": "f.org", "heading": "H", "line": 3})
        self.assertIsNone(b.get("b" * 12))

    def test_ttl_and_size_limits(self):
        path = Path(tempfile.mkdtemp()) / "ids.json"
        led = s.ClipLedger(path, max_entries=3, ttl=100)
        for i in range(5):
            led.put(f"id{i}" + "x" * 8, {"file": str(i)})
            time.sleep(0.01)
        self.assertEqual(sorted(led.entries), ["id2xxxxxxxx", "id3xxxxxxxx", "id4xxxxxxxx"])
        led.entries["id2xxxxxxxx"]["at"] = time.time() - 1000
        self.assertIsNone(led.get("id2xxxxxxxx"))   # expired
        led.put("newxxxxxxxx", {"file": "n"})
        self.assertNotIn("id2xxxxxxxx", led.entries)  # pruned on the next write

    def test_corrupt_or_missing_file_starts_empty(self):
        d = Path(tempfile.mkdtemp())
        (d / "ids.json").write_text("{not json")
        self.assertEqual(s.ClipLedger(d / "ids.json").entries, {})
        self.assertEqual(s.ClipLedger(d / "nope.json").entries, {})
        (d / "ids.json").write_text('["a list"]')
        self.assertEqual(s.ClipLedger(d / "ids.json").entries, {})


if __name__ == "__main__":
    unittest.main()


class RemoteUseTests(unittest.TestCase):
    """0.10.1: what a receiver behind a TLS reverse proxy needs."""

    def test_loopback_is_quiet(self):
        for h in ("127.0.0.1", "::1", "localhost"):
            self.assertEqual(s.bind_problems(h, "x" * 43), [])

    def test_public_bind_warns_about_tls_proxy(self):
        out = s.bind_problems("0.0.0.0", "x" * 43)
        self.assertEqual([f for f, _ in out], [False])
        self.assertIn("reverse proxy with TLS", out[0][1])

    def test_public_bind_with_a_short_token_is_refused(self):
        out = s.bind_problems("203.0.113.5", "short")
        self.assertTrue(any(fatal for fatal, _ in out))
        self.assertNotIn("short", " ".join(m for _, m in out).replace("too short", ""))   # the token itself is never in the message

    def test_token_file_modes(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "token"
            p.write_text("t" * 43); p.chmod(0o644)
            self.assertTrue(any("readable by other users" in m for _, m in s.bind_problems("127.0.0.1", "t" * 43, p)))
            p.chmod(0o600)
            self.assertEqual(s.bind_problems("127.0.0.1", "t" * 43, p), [])

    def test_behind_a_proxy_path_prefix_and_firefox_origin(self):
        # Caddy/nginx strip nothing here: the receiver is told its --base-path; Firefox's moz-extension origin is allowed explicitly
        with tempfile.TemporaryDirectory() as tmp:
            a = FakeArgs(tmp, 0, "/bin/true")
            a.base_path = "/org-clipper"; a.allow_origin = ["moz-extension://11111111-2222-3333-4444-555555555555"]
            cfg = s.Config(a)
            srv = s.make_server(cfg)
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            port = srv.server_address[1]
            try:
                def get(path, token=None, origin=None):
                    h = {}
                    if token: h["Authorization"] = "Bearer " + token
                    if origin: h["Origin"] = origin
                    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers=h)
                    try:
                        with urllib.request.urlopen(r) as resp:
                            return resp.status, dict(resp.headers)
                    except urllib.error.HTTPError as e:
                        return e.code, dict(e.headers)
                ff = "moz-extension://11111111-2222-3333-4444-555555555555"
                code, hd = get("/org-clipper/health", origin=ff)
                self.assertEqual(code, 200); self.assertEqual(hd.get("Access-Control-Allow-Origin"), ff)
                self.assertEqual(get("/org-clipper/templates", origin=ff)[0], 401)                      # no token: refused
                self.assertEqual(get("/org-clipper/templates", token="wrong", origin=ff)[0], 401)
                self.assertEqual(get("/org-clipper/health", origin="https://evil.example")[0], 403)    # a web page: refused before auth
                self.assertEqual(get("/org-clipper/health", origin="moz-extension://aaaaaaaa-0000-0000-0000-000000000000")[0], 403)
            finally:
                srv.shutdown()
