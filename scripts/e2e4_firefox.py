#!/usr/bin/env python3
"""v0.4 end-to-end test of the reader view in Firefox ESR (Selenium + geckodriver + live server + Emacs).

Leader r opens reader view; page styles off; a page highlight re-anchors inside it; size and focus
keys; highlight + note made in reader view; clip from reader view into a standalone file with
[[hl:COLOR][...]][fn:: note] marks and the :reader: file tag; Esc closes and the new highlights are
on the page; popup key v. Reuses the helpers of e2e_firefox.py.
Usage: python3 scripts/e2e4_firefox.py [shots-dir]   (server needs --allow-origin moz-extension://$OCL_FF_UUID)
"""
import functools
import http.server
import json
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import e2e_firefox as base  # noqa: E402
from selenium.webdriver.common.action_chains import ActionChains  # noqa: E402
from selenium.webdriver.common.keys import Keys  # noqa: E402
from selenium.webdriver.support.ui import WebDriverWait  # noqa: E402

ROOT = base.ROOT
SHOTS = base.SHOTS
ORG = base.ORG
PAGE = "http://127.0.0.1:8768/reader.html"
results = {"checks": []}


def log(*a):
    print("[ff-e2e4]", *a, flush=True)


def expect(cond, what):
    if not cond:
        raise AssertionError("expectation failed: " + what)
    log("ok:", what)
    results["checks"].append(what)


def elisp(form, timeout=5):
    return subprocess.run(["timeout", str(timeout), "emacsclient", "--eval", form],
                          capture_output=True, text=True).stdout.strip()


def shot(d, name):
    d.save_screenshot(str(SHOTS / f"reader-browser-firefox-{name}.png"))


def serve_site():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "scripts" / "e2e-site"))
    h.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8768), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def keys(d, *ks):
    for k in ks:
        ActionChains(d).send_keys(k).perform()
        time.sleep(0.25)


def chord(d, *mods_and_key):
    *mods, key = mods_and_key
    a = ActionChains(d)
    for m in mods:
        a.key_down(m)
    a.send_keys(key)
    for m in reversed(mods):
        a.key_up(m)
    a.perform()
    time.sleep(0.4)


def select_in(d, text, sel):
    ok = d.execute_script("""
      const [t, s] = arguments; const w = document.createTreeWalker(document.querySelector(s), NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf(t);
        if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length);
          getSelection().removeAllRanges(); getSelection().addRange(r); return true; } }
      return false;""", text, sel)
    if not ok:
        raise AssertionError("text not found: " + text)


def newest_clip():
    d = ORG / "clips"
    if not d.exists():
        return None
    fs = sorted(d.glob("*.org"), key=lambda p: p.stat().st_mtime, reverse=True)
    return fs[0] if fs else None


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    srv = serve_site()
    d = base.driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        d.install_addon(str(base.XPI), temporary=True)
        time.sleep(1.5)
        ext = base.open_ext_tab(d, "/options/options.html")
        base.ext_call(d, ext, "await chrome.storage.local.set({settings: {serverUrl: a[0], token: a[1]}}); return true;",
                      base.SERVER, base.TOKEN)
        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, ext, d.current_url)

        def content_ready(_):
            try:
                s1 = base.send(d, ext, tid, {"type": "ocl:state"})
                s2 = base.send(d, ext, tid, {"type": "ocl:reader-state"})
                return bool(s1 and s1.get("ok") and s2 and s2.get("ok"))
            except Exception:
                return False

        WebDriverWait(d, 10).until(content_ready)

        # page highlight
        base.select_text(d, "The measure matters more than the font.")
        base.send(d, ext, tid, {"type": "ocl:highlightSelection", "color": "yellow"})
        expect(d.execute_script("return document.querySelectorAll('article mark.org-clipper-hl').length") == 1, "page highlight (yellow)")

        # leader r
        d.find_element("css selector", "h1").click()
        chord(d, Keys.ALT, Keys.SHIFT, Keys.SPACE)
        WebDriverWait(d, 5).until(lambda drv: drv.execute_script(
            "const h = document.querySelector('org-clipper-ui');"
            "const wk = h && h.shadowRoot && h.shadowRoot.querySelector('.wk');"
            "return !!(wk && !wk.classList.contains('hidden'));"
        ))
        keys(d, "r")
        WebDriverWait(d, 10).until(lambda drv: drv.execute_script("return !!document.querySelector('org-clipper-reader .ocl-r-body p')"))
        WebDriverWait(d, 10).until(lambda _: bool((base.send(d, ext, tid, {"type": "ocl:reader-state"}) or {}).get("on")))
        chk = d.execute_script("""return {
          sheetsOff: [...document.styleSheets].filter(s => !(s.ownerNode && s.ownerNode.dataset && s.ownerNode.dataset.oclReader)).every(s => s.disabled),
          nav: getComputedStyle(document.querySelector('.nav')).display,
          bg: getComputedStyle(document.querySelector('org-clipper-reader')).backgroundColor,
          hl: document.querySelectorAll('org-clipper-reader mark.org-clipper-hl[data-ocl-color=yellow]').length,
          ads: /ADVERTISEMENT|Trending/.test(document.querySelector('org-clipper-reader .ocl-r-body').textContent),
          size: getComputedStyle(document.querySelector('org-clipper-reader .ocl-r-body p')).fontSize };""")
        expect(chk["sheetsOff"] and chk["nav"] == "none" and not chk["ads"], "leader r → reader view; page styles off; no ads/sidebar")
        expect(chk["bg"] == "rgb(40, 40, 40)", "gruvbox dark " + chk["bg"])
        expect(chk["hl"] == 1, "page highlight re-anchored in reader view")
        shot(d, "dark")

        keys(d, "+", "z", "j", "j", "j")
        WebDriverWait(d, 5).until(lambda drv: drv.execute_script("""
          const b = document.querySelector('org-clipper-reader .ocl-r-body');
          if (!b || !b.classList.contains('ocl-focus')) return false;
          const cur = b.querySelectorAll('.ocl-cur');
          const other = b.querySelector('[data-ocl-blk]:not(.ocl-cur)');
          return cur.length === 1 && getComputedStyle(cur[0]).opacity === '1' && !!other && parseFloat(getComputedStyle(other).opacity) < 0.6;
        """))
        WebDriverWait(d, 5).until(lambda _: (lambda r: bool(r and r.get("size") == 21 and r.get("focus") is True))(
            base.ext_call(d, ext, "return (await chrome.storage.local.get('settings')).settings?.reader;")
        ))
        chk = d.execute_script("""const b = document.querySelector('org-clipper-reader .ocl-r-body');
          return { size: getComputedStyle(b.querySelector('p')).fontSize, focus: b.classList.contains('ocl-focus'),
                   cur: b.querySelectorAll('.ocl-cur').length,
                   dim: getComputedStyle(b.querySelector('[data-ocl-blk]:not(.ocl-cur)')).opacity };""")
        expect(chk["size"] == "21px" and chk["focus"] and chk["cur"] == 1 and float(chk["dim"]) < 0.6,
               f"+ → {chk['size']}; z → focus dimming (others {chk['dim']})")
        shot(d, "focus")
        keys(d, "z")
        WebDriverWait(d, 5).until(lambda _: (lambda r: bool(r and r.get("focus") is False))(
            base.ext_call(d, ext, "return (await chrome.storage.local.get('settings')).settings?.reader;")
        ))

        # highlight + note in reader view
        keys(d, "h", "3")
        WebDriverWait(d, 5).until(lambda _: (lambda s: bool(s and s.get("mode") and s.get("color") == "green"))(
            base.send(d, ext, tid, {"type": "ocl:state"})
        ))
        select_in(d, "Highlighting is how slow reading leaves a trace.", "org-clipper-reader .ocl-r-body")
        keys(d, "y", "a")
        WebDriverWait(d, 5).until(lambda drv: drv.execute_script(
            "const h = document.querySelector('org-clipper-ui');"
            "const p = h && h.shadowRoot && h.shadowRoot.querySelector('.pop');"
            "return !!(p && !p.classList.contains('hidden'));"
        ))
        ActionChains(d).send_keys("Firefox note [x]").perform()
        chord(d, Keys.CONTROL, Keys.ENTER)
        WebDriverWait(d, 5).until(lambda drv: drv.execute_script(
            "const h = document.querySelector('org-clipper-ui');"
            "const p = h && h.shadowRoot && h.shadowRoot.querySelector('.pop');"
            "return !p || p.classList.contains('hidden');"
        ))
        marks = d.execute_script("return [...document.querySelectorAll('org-clipper-reader mark.org-clipper-hl')].map(m => [m.dataset.oclColor, m.textContent, m.title])")
        expect(any(c == "green" and "slow reading" in t and "Firefox note" in n for c, t, n in marks),
               "key 3 then a highlight produces the colour-3 (green) mark in reader view")
        keys(d, Keys.ESCAPE)  # highlighter off
        WebDriverWait(d, 5).until(lambda _: not (base.send(d, ext, tid, {"type": "ocl:state"}) or {}).get("mode"))
        shot(d, "highlights")

        # clip from reader view
        r = base.ext_call(d, ext, "return await chrome.runtime.sendMessage({type: 'leader', action: 'set_template', arg: 'wn', tabId: a[0]});", tid)
        expect(r and r.get("ok"), "active template wn")
        before = newest_clip()
        keys(d, "c")
        f = None
        for _ in range(60):
            time.sleep(0.5)
            n = newest_clip()
            if n and n != before:
                f = n
                break
        expect(f is not None, f"clip from reader view filed: {f}")
        time.sleep(0.5)
        org = f.read_text()
        results["file"] = str(f)
        expect(re.search(r"^#\+filetags: .*:reader:", org, re.M), ":reader: file tag")
        expect("[[hl:yellow][The measure matters more than the font.]]" in org, "page highlight → [[hl:yellow][...]]")
        expect("[[hl:green][Highlighting is how slow reading leaves a trace.]][fn:: Firefox note (x)]" in org,
               "reader highlight + note → [[hl:green][...]][fn:: ...]")
        expect("ADVERTISEMENT" not in org and "Trending" not in org, "reader content only")

        # close: highlights on the page
        keys(d, Keys.ESCAPE)
        WebDriverWait(d, 5).until(lambda drv: drv.execute_script("return !document.querySelector('org-clipper-reader')"))
        back = d.execute_script("""return { reader: !!document.querySelector('org-clipper-reader'),
          bg: getComputedStyle(document.body).backgroundColor,
          marks: [...document.querySelectorAll('article mark.org-clipper-hl')].map(m => m.dataset.oclColor) };""")
        expect(not back["reader"] and back["bg"] == "rgb(255, 79, 163)", "Esc closes reader view, page styles back")
        expect("green" in back["marks"] and "yellow" in back["marks"], "reader highlight now on the page: " + ",".join(sorted(set(back["marks"]))))
        d.execute_script("document.querySelector('article mark[data-ocl-color=green]').scrollIntoView({block: 'center'})")
        shot(d, "page-after")

        # popup key v
        pop = base.open_ext_tab(d, f"/popup/popup.html?tab={tid}")
        d.set_window_size(430, 900)
        WebDriverWait(d, 20).until(lambda d: d.execute_script("return document.getElementById('template').options.length > 1"))
        expect(d.execute_script("return document.getElementById('hlMarks').value") == "org", "popup marks: org")
        shot(d, "popup")
        keys(d, "v")
        WebDriverWait(d, 10).until(lambda _: bool((base.send(d, ext, tid, {"type": "ocl:reader-state"}) or {}).get("on")))
        d.close()
        d.switch_to.window(page)
        d.set_window_size(1280, 900)
        WebDriverWait(d, 5).until(lambda drv: drv.execute_script("return !!document.querySelector('org-clipper-reader h1')"))
        expect(d.execute_script("return !!document.querySelector('org-clipper-reader')"), "popup key v opened reader view")
        d.find_element("css selector", "org-clipper-reader h1").click()
        d.execute_script("window.focus();")
        WebDriverWait(d, 5).until(lambda drv: drv.execute_script("return document.hasFocus()"))
        keys(d, "q")
        WebDriverWait(d, 5).until(lambda drv: drv.execute_script("return !document.querySelector('org-clipper-reader')"))
        expect(not d.execute_script("return !!document.querySelector('org-clipper-reader')"), "q closes it")
        (SHOTS / "reader-e2e-firefox.json").write_text(json.dumps(results, indent=2))
        log(f"PASS {len(results['checks'])} checks (Firefox {results['firefox']})")
    finally:
        d.quit()
        srv.shutdown()


if __name__ == "__main__":
    main()
