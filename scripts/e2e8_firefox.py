#!/usr/bin/env python3
"""v0.8 end-to-end test of the Firefox build: themes (Selenium + geckodriver, Firefox ESR).

Same story as scripts/e2e8.mjs: Gruvbox by default, every built-in theme picked in Options -> Appearance repaints the
popup, the open page's marks and on-page UI and the reader view live, light / dark, per-surface override, highlights
stay semantic, a custom theme (duplicate, edit, contrast warning, CSS sanitizer, import incl. a hostile file, delete,
reset), a strict-CSP page, and screenshots of every built-in theme in the popup and the reader view.
Usage: python3 scripts/e2e8_firefox.py [shots-dir]
"""
import http.server
import json
import os
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import e2e_firefox as base  # noqa: E402
from selenium.webdriver.common.by import By  # noqa: E402
from selenium.webdriver.support.ui import Select, WebDriverWait  # noqa: E402

ROOT = base.ROOT
SHOTS = Path(sys.argv[1] if len(sys.argv) > 1 else "/workspace/shots")
TH = SHOTS / "themes-firefox"
RPORT, SPORT = 14598, 8775
PAGE = f"http://127.0.0.1:{SPORT}/article.html"
CSPPAGE = f"http://127.0.0.1:{SPORT}/csp.html"
results = {"checks": []}
TMP = Path(tempfile.mkdtemp(prefix="ocl8ff-"))
TOKEN = "e2e8ff-" + secrets.token_hex(8)
(TMP / "token").write_text(TOKEN + "\n"); (TMP / "token").chmod(0o600)
ext_call = base.ext_call
procs = {}
THEMES = json.loads(subprocess.check_output(["node", "-e", """
const fs=require('fs'),vm=require('vm');const c=vm.createContext({});vm.runInContext(fs.readFileSync(process.argv[1],'utf8'),c);
console.log(JSON.stringify(c.OclTheme.BUILTIN));""", str(ROOT / "extension/theme.js")], text=True))


def log(*a):
    print("[ff-e2e8]", *a, flush=True)


def expect(cond, what):
    if not cond:
        raise AssertionError("expectation failed: " + what)
    log("ok:", what)
    results["checks"].append(what)


def wait_for(fn, what, timeout=25):
    t0 = time.time()
    while True:
        v = fn()
        if v:
            return v
        if time.time() - t0 > timeout:
            raise AssertionError("timed out: " + what)
        time.sleep(0.25)


def rgb(h):
    h = h.lstrip("#")
    return "rgb(%d, %d, %d)" % tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


class Site(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        b = (ROOT / "scripts/e2e-site/article.html").read_bytes()
        self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8")
        if self.path.startswith("/csp.html"):
            self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'none'; script-src 'unsafe-inline'")
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)


def start_receiver():
    env = dict(os.environ, XDG_STATE_HOME=str(TMP / "state"))
    procs["r"] = subprocess.Popen(
        [sys.executable, str(ROOT / "server/org_clipper_server.py"), "--port", str(RPORT), "--token-file", str(TMP / "token"),
         "--elisp", str(ROOT / "emacs/org-clipper.el"), "--spool", str(TMP / "state/spool"), "--allow-origin", base.BASE, "-v"],
        env=env, stdout=subprocess.DEVNULL, stderr=open(TMP / "receiver.log", "a"))
    for _ in range(60):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{RPORT}/health", timeout=1).read(); return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("receiver did not start")


def main():
    TH.mkdir(parents=True, exist_ok=True)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", SPORT), Site)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    start_receiver()
    d = base.driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        d.install_addon(str(base.XPI), temporary=True)
        time.sleep(1.5)
        ext = base.open_ext_tab(d, "/options/options.html")

        def settings(patch, replace=False):
            return ext_call(d, ext, "const cur = a[2] ? {} : ((await chrome.storage.local.get('settings')).settings || {});"
                            "await chrome.storage.local.set({settings: {...cur, serverUrl: a[0], token: a[1], ...a[3]}}); return true;",
                            f"http://127.0.0.1:{RPORT}", TOKEN, replace, patch)

        def get_settings():
            return ext_call(d, ext, "return (await chrome.storage.local.get('settings')).settings;")

        settings({}, True)
        d.switch_to.window(ext); d.refresh()
        WebDriverWait(d, 15).until(lambda d: d.find_elements(By.CSS_SELECTOR, "#themeCards .card"))
        opt = ext
        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, ext, d.current_url)

        def in_content(src, arg=None):
            return ext_call(d, ext, "const [r] = await chrome.scripting.executeScript({target: {tabId: a[0]}, func: new Function('x', 'return (' + a[1] + ')(x)'), args: [a[2] === undefined ? null : a[2]]}); return r.result;",
                            tid, src, arg)

        def hl_theme():
            return in_content("() => window.__orgClipperHL._theme()")

        def rd_theme():
            return in_content("() => window.__orgClipperReader._theme()")

        def reader(on):
            return in_content("async (on) => { const R = window.__orgClipperReader; if (R.isOn() !== on) await R.toggle(); return R.isOn(); }", on)

        def on_handle(h, js, *args):
            cur = d.current_window_handle
            d.switch_to.window(h)
            try:
                return d.execute_script(js, *args)
            finally:
                d.switch_to.window(cur)

        def root_var(h, n):
            return on_handle(h, "return document.documentElement.style.getPropertyValue(arguments[0])", n)

        def mode_of(h):
            return on_handle(h, "return document.documentElement.dataset.theme")

        def highlight(text, color):
            d.switch_to.window(page); base.select_text(d, text)
            in_content("(c) => window.__orgClipperHL.highlightSelection({color: c})", color)

        # ---- 1. default Gruvbox
        G = THEMES[0]
        phrases = {"yellow": "live on the keyboard", "orange": "breaks the flow", "green": "leader key opens", "aqua": "which-key in Doom Emacs",
                   "blue": "mark the sentences", "purple": "one key is faster"}
        for c, p in phrases.items():
            highlight(p, c)
        org_before = in_content("() => JSON.stringify(window.__orgClipperHL.exportHighlights())")
        expect([h["color"] for h in json.loads(org_before)] == list(phrases), "six highlights stored with their semantic colour names")
        th = hl_theme()
        expect(th["mark"] and th["root"]["yellow"] == G["dark"]["hl-yellow"], "page marks: gruvbox yellow on <html>")
        in_content("() => window.__orgClipperHL.setMode(true)")
        th = hl_theme()
        expect(th["ui"]["id"] == "gruvbox" and th["ui"]["bar"] == rgb(G["dark"]["bg"]), "highlighter bar: gruvbox dark " + th["ui"]["bar"])
        in_content("() => window.__orgClipperHL.setMode(false)")
        pop = base.popup(d, tid)
        expect(root_var(pop, "--bg") == G["dark"]["bg"] and mode_of(pop) == "dark", "popup: gruvbox dark")
        d.save_screenshot(str(TH / "gruvbox-dark-popup.png"))

        # ---- 2. cards in Options -> Appearance repaint everything live
        d.switch_to.window(opt)
        cards = [c.get_attribute("data-id") for c in d.find_elements(By.CSS_SELECTOR, "#themeCards .card")]
        expect(cards == [t["id"] for t in THEMES], "options lists the six built-in themes: " + ", ".join(cards))
        for t in THEMES[1:]:
            d.switch_to.window(opt)
            d.find_element(By.CSS_SELECTOR, f'#themeCards .card[data-id="{t["id"]}"]').click()
            wait_for(lambda: root_var(opt, "--bg") == t["dark"]["bg"], t["id"] + " repaints the options page")
            wait_for(lambda: hl_theme()["root"]["yellow"] == t["dark"]["hl-yellow"], t["id"] + " recolours the open page live")
            expect(in_content("() => JSON.stringify(window.__orgClipperHL.exportHighlights())") == org_before, t["id"] + ": highlights / Org export unchanged")
            in_content("() => window.__orgClipperHL.setMode(true)")
            th = hl_theme()
            expect(th["ui"]["id"] == t["id"] and th["ui"]["bar"] == rgb(t["dark"]["bg"]), f"{t['id']}: on-page UI painted")
            in_content("() => window.__orgClipperHL.setMode(false)")
            wait_for(lambda: root_var(pop, "--bg") == t["dark"]["bg"], t["id"] + " popup")

        # ---- 2b. shots + checks for every theme x mode (popup and reader)
        expect(reader(True), "reader view opens")
        for c, p in [("orange", "one thing and then"), ("green", "send only those"), ("aqua", "three or four capture"), ("blue", "own shortcuts"), ("purple", "worth keeping")]:
            highlight(p, c)
        for t in THEMES:
            for mode in ("dark", "light"):
                settings({"themeId": t["id"], "theme": mode, "surfaces": {}, "reader": {}})
                wait_for(lambda: root_var(pop, "--bg") == t[mode]["bg"] and mode_of(pop) == mode, f"{t['id']}/{mode} popup")
                d.switch_to.window(pop); d.save_screenshot(str(TH / f"{t['id']}-{mode}-popup.png"))
                wait_for(lambda: (rd_theme()["reader"] or {}).get("id") == t["id"] and rd_theme()["reader"]["mode"] == mode, f"{t['id']}/{mode} reader")
                rt = rd_theme()
                expect(rt["reader"]["bg"] == rgb(t[mode]["bg"]) and rt["reader"]["fg"] == rgb(t[mode]["fg"]), f"{t['id']} {mode}: reader colours")
                expect(rt["mark"] and rt["mark"]["bg"].startswith("rgba("), f"{t['id']} {mode}: reader marks tinted")
                d.switch_to.window(page); d.save_screenshot(str(TH / f"{t['id']}-{mode}-reader.png"))
        reader(False)

        # ---- 2c. mode + per-surface
        settings({"themeId": "nord", "theme": "dark", "surfaces": {}})
        d.switch_to.window(opt)
        Select(d.find_element(By.ID, "theme")).select_by_value("light")
        wait_for(lambda: mode_of(opt) == "light" and root_var(opt, "--bg") == THEMES[2]["light"]["bg"], "nord light on the options page")
        wait_for(lambda: root_var(pop, "--bg") == THEMES[2]["light"]["bg"], "popup follows")
        wait_for(lambda: hl_theme()["root"]["yellow"] == THEMES[2]["light"]["hl-yellow"], "page marks follow")
        Select(d.find_element(By.ID, "theme")).select_by_value("dark")
        d.execute_script("document.getElementById('surfaces').open = true")
        Select(d.find_element(By.ID, "sf_popup_theme")).select_by_value("dracula")
        Select(d.find_element(By.ID, "sf_reader_theme")).select_by_value("tokyo-night")
        wait_for(lambda: root_var(pop, "--bg") == THEMES[3]["dark"]["bg"], "popup override: dracula")
        expect(root_var(opt, "--bg") == THEMES[2]["dark"]["bg"], "options page keeps nord")
        expect(reader(True), "reader opens")
        rt = rd_theme()
        expect(rt["reader"]["id"] == "tokyo-night" and rt["reader"]["mode"] == "dark", "reader surface override: tokyo-night")
        d.switch_to.window(page)
        d.find_element(By.TAG_NAME, "body").send_keys("b")
        wait_for(lambda: rd_theme()["reader"]["mode"] == "light", "reader key b flips to light")
        reader(False)
        settings({"reader": {}, "surfaces": {}})

        # ---- 3. custom theme
        d.switch_to.window(opt)
        d.find_element(By.CSS_SELECTOR, '#themeCards .card[data-id="gruvbox"]').click()
        d.find_element(By.ID, "thDup").click()
        wait_for(lambda: len(d.find_elements(By.CSS_SELECTOR, "#themeCards .card")) == 7, "a custom card appears")
        cid = d.find_element(By.CSS_SELECTOR, '#themeCards .card[aria-checked="true"]').get_attribute("data-id")
        expect(cid.startswith("custom-gruvbox"), "duplicate selected " + cid)

        def set_color(k, v):
            d.execute_script("const i=document.querySelector(`#edTokens input[type=color][data-k=\"${arguments[0]}\"]`); i.value=arguments[1]; i.dispatchEvent(new Event('input',{bubbles:true}));", k, v)

        nm = d.find_element(By.ID, "edName"); nm.clear(); nm.send_keys("Midnight test")
        set_color("bg", "#101820"); set_color("accent", "#ff3366"); set_color("hl-yellow", "#00ff88"); set_color("on-accent", "#101820")
        wait_for(lambda: root_var(opt, "--bg") == "#101820", "options repaints while editing")
        wait_for(lambda: hl_theme()["root"]["yellow"] == "#00ff88", "open page marks follow the editor")
        expect(root_var(pop, "--bg") == "#101820" and root_var(pop, "--accent") == "#ff3366", "popup shows the edited colours")
        set_color("fg", "#202830")
        wait_for(lambda: d.find_elements(By.CSS_SELECTOR, "#contrast .cb.fail"), "contrast warning appears")
        expect("Text on background" in d.find_element(By.ID, "contrast").text and "needs 4.5:1" in d.find_element(By.ID, "contrast").text, "warning names pairing and ratio")
        set_color("fg", "#e8eef5")
        wait_for(lambda: not d.find_elements(By.CSS_SELECTOR, "#contrast .cb.fail"), "warning clears")
        d.execute_script("const e=document.getElementById('edHlStyle'); e.value='underline'; e.dispatchEvent(new Event('input',{bubbles:true}));")
        d.execute_script("const e=document.getElementById('edRadius'); e.value=0; e.dispatchEvent(new Event('input',{bubbles:true}));")
        wait_for(lambda: "underline" in hl_theme()["mark"]["line"], "marks switch to underline")
        expect(hl_theme()["mark"]["bg"] == "rgba(0, 0, 0, 0)", "underline style: no fill")
        css = d.find_element(By.ID, "edCss"); css.clear()
        d.execute_script("const e=document.getElementById('edCss'); e.value=arguments[0]; e.dispatchEvent(new Event('input',{bubbles:true}));",
                         ".bar { border-width: 3px; }\n.x { background: url(http://evil.example/p.png); }\n@import \"http://evil.example/x.css\";")
        wait_for(lambda: "Removed" in d.find_element(By.ID, "edCssNotes").text, "sanitizer reports removals")
        in_content("() => window.__orgClipperHL.setMode(true)")
        wait_for(lambda: "border-width: 3px" in hl_theme()["ui"]["custom"], "custom CSS reaches the on-page UI")
        applied = hl_theme()["ui"]["custom"]
        expect("evil" not in applied and "url(" not in applied and "@import" not in applied, "no remote url() / @import applied")
        in_content("() => window.__orgClipperHL.setMode(false)")
        d.save_screenshot(str(TH / "options-custom-editor.png"))

        # import: a copy of the custom theme (export JSON built by the page), a hostile file, a foreign file
        stored = get_settings()["customThemes"][cid]
        exported = subprocess.check_output(["node", "-e", """
const fs=require('fs'),vm=require('vm');const c=vm.createContext({});vm.runInContext(fs.readFileSync(process.argv[1],'utf8'),c);
process.stdout.write(c.OclTheme.exportTheme(JSON.parse(process.argv[2])));""", str(ROOT / "extension/theme.js"), json.dumps(stored)], text=True)
        ej = json.loads(exported)
        expect(ej["format"] == "org-web-clipper-theme" and ej["dark"]["bg"] == "#101820" and ej["highlight"]["style"] == "underline", "export JSON carries the edits")
        f1 = TMP / "exported.json"; f1.write_text(exported)
        d.execute_script("document.getElementById('thImport').hidden = false; document.getElementById('thImport').style.display='block'")
        d.find_element(By.ID, "thImport").send_keys(str(f1))
        wait_for(lambda: len(d.find_elements(By.CSS_SELECTOR, "#themeCards .card")) == 8, "import adds a card")
        f2 = TMP / "evil.json"
        f2.write_text(json.dumps({"format": "org-web-clipper-theme", "id": "gruvbox", "name": "<b>Evil</b>", "dark": {"bg": "javascript:alert(1)", "fg": "#ffffff"},
                                  "css": ".a{background:url(https://evil.example/t.png)} @import url(x);", "shape": {"fontUi": "x; background: url(y)"}}))
        d.find_element(By.ID, "thImport").send_keys(str(f2))
        wait_for(lambda: len(d.find_elements(By.CSS_SELECTOR, "#themeCards .card")) == 9, "hostile file imports as a plain custom theme")
        eid = d.find_element(By.CSS_SELECTOR, '#themeCards .card[aria-checked="true"]').get_attribute("data-id")
        es = get_settings()["customThemes"][eid]
        expect(eid != "gruvbox" and "<" not in es["name"] and es["css"] == "" and es["shape"]["fontUi"] == "", "hostile import neutralised")
        f3 = TMP / "junk.json"; f3.write_text('{"format":"nope"}')
        d.find_element(By.ID, "thImport").send_keys(str(f3))
        wait_for(lambda: "Import failed" in d.find_element(By.ID, "thMsg").text, "foreign file refused")
        # delete + reset
        d.find_element(By.CSS_SELECTOR, f'#themeCards .card[data-id="{eid}"]').click()
        d.find_element(By.ID, "edDelete").click(); d.find_element(By.ID, "edDelete").click()
        wait_for(lambda: len(d.find_elements(By.CSS_SELECTOR, "#themeCards .card")) == 8, "deleted")
        Select(d.find_element(By.ID, "sf_popup_theme")).select_by_value("nord")
        wait_for(lambda: root_var(pop, "--bg") == THEMES[2]["dark"]["bg"], "override applied")
        d.find_element(By.ID, "thReset").click()
        wait_for(lambda: root_var(opt, "--bg") == G["dark"]["bg"], "reset: gruvbox")
        wait_for(lambda: root_var(pop, "--bg") == G["dark"]["bg"], "reset: popup gruvbox")
        st = get_settings()
        expect(st["themeId"] == "gruvbox" and st["theme"] == "auto" and not st["surfaces"] and len(st["customThemes"]) == 2, "reset keeps custom themes, clears the rest")
        expect(in_content("() => JSON.stringify(window.__orgClipperHL.exportHighlights())") == org_before, "highlights identical after all of it")

        # ---- 4. strict CSP page
        settings({"themeId": "catppuccin", "theme": "dark"})
        d.switch_to.new_window("tab"); d.get(CSPPAGE); time.sleep(1.2)
        csp_tab = d.current_window_handle
        ctid = base.tab_id(d, ext, d.current_url)
        base.select_text(d, "live on the keyboard")
        ext_call(d, ext, "await chrome.scripting.executeScript({target: {tabId: a[0]}, func: () => window.__orgClipperHL.highlightSelection({color: 'orange'})}); return true;", ctid)
        mk = d.execute_script("const m=document.querySelector('mark.org-clipper-hl'); return m ? getComputedStyle(m).backgroundColor : null")
        expect(mk and mk.startswith("rgba(250, 179, 135"), "strict-CSP page: mark painted in catppuccin orange (" + str(mk) + ")")
        d.close(); d.switch_to.window(page)

        # ---- 5. reader custom CSS
        settings({"themeId": "custom-x", "theme": "dark", "customThemes": {"custom-x": {"name": "RCSS", "basedOn": "gruvbox", "dark": G["dark"], "light": G["light"], "css": ".ocl-r-head h1 { letter-spacing: 7px; }"}}})
        expect(reader(True), "reader opens with a custom CSS theme")
        d.switch_to.window(page)
        wait_for(lambda: d.execute_script("return getComputedStyle(document.querySelector('org-clipper-reader h1')).letterSpacing") == "7px", "reader: custom CSS applied")
        reader(False)
        results["ok"] = True
    except Exception as e:  # noqa: BLE001
        results["ok"] = False
        results["error"] = repr(e)
        log("FAIL", repr(e))
        try:
            d.save_screenshot(str(TH / "fail.png"))
        except Exception:
            pass
    finally:
        d.quit()
        p = procs.pop("r", None)
        if p:
            p.terminate(); p.wait(5)
        srv.shutdown()
        (TH / "e2e8-firefox-results.json").write_text(json.dumps(results, indent=2))
        log(f"PASS ({len(results['checks'])} checks)" if results.get("ok") else "FAIL")
    sys.exit(0 if results.get("ok") else 1)


if __name__ == "__main__":
    main()
