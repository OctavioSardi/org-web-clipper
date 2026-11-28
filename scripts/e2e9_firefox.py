#!/usr/bin/env python3
"""v0.9 end-to-end test of the Firefox build in Local mode (Selenium + geckodriver, Firefox ESR). No receiver, no Emacs.

Firefox has no File System Access API, so Local mode downloads each clip as its own .org file:
  1. the onboarding page opens on install; there is no folder picker, "Download clips" sets Local mode
  2. popup: built-in local templates, "Local · clips are downloaded to Downloads/org-clips/", Save images disabled
  3. clips land in Downloads/org-clips/ (standalone file, conflict-safe second name, bookmark -> own file + notice,
     reading notes with highlights as subheadings and colour tags), quick clip without the popup
  4. Options: Local section without a folder picker, templates editor saves a change that the next clip uses
Usage: python3 scripts/e2e9_firefox.py [shots-dir]
"""
import http.server
import json
import re
import sys
import tempfile
import threading
import time
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import e2e_firefox as base  # noqa: E402
from selenium import webdriver  # noqa: E402
from selenium.webdriver.common.by import By  # noqa: E402
from selenium.webdriver.firefox.options import Options  # noqa: E402
from selenium.webdriver.firefox.service import Service  # noqa: E402
from selenium.webdriver.support.ui import Select, WebDriverWait  # noqa: E402

ROOT = base.ROOT
SHOTS = Path(sys.argv[1] if len(sys.argv) > 1 else "/workspace/shots") / "local-firefox"
SPORT = 8776
PAGE = f"http://127.0.0.1:{SPORT}/article.html"
TMP = Path(tempfile.mkdtemp(prefix="ocl9ff-"))
DL = TMP / "downloads"
DL.mkdir()
results = {"checks": []}
ext_call = base.ext_call
YMD = date.today().strftime("%Y%m%d")


def log(*a):
    print("[ff-e2e9]", *a, flush=True)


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


class Site(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        b = (ROOT / "scripts/e2e-site/article.html").read_bytes()
        self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)


def driver():
    o = Options()
    o.binary_location = base.FIREFOX
    o.add_argument("-headless")
    o.set_preference("extensions.webextensions.uuids", json.dumps({base.GECKO_ID: base.UUID}))
    o.set_preference("layout.css.prefers-color-scheme.content-override", 0)
    o.set_preference("browser.download.folderList", 2)
    o.set_preference("browser.download.dir", str(DL))
    o.set_preference("browser.download.useDownloadDir", True)
    o.set_preference("browser.download.always_ask_before_handling_new_types", False)
    o.set_preference("browser.download.alwaysOpenPanel", False)
    d = webdriver.Firefox(options=o, service=Service(service_args=["--allow-system-access"]))
    d.set_window_size(1280, 900)
    return d


def files():
    return {str(p.relative_to(DL)): p.read_text() for p in sorted(DL.rglob("*.org"))}


def popup(d, tid, shot=None):
    h = base.open_ext_tab(d, f"/popup/popup.html?tab={tid}")
    d.set_window_size(430, 900)
    WebDriverWait(d, 30).until(lambda d: d.execute_script(
        "const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value;"))
    time.sleep(0.4)
    return h


def clip(d, key, title=None):
    Select(d.find_element(By.ID, "template")).select_by_value(key)
    time.sleep(0.3)
    if title:
        t = d.find_element(By.ID, "title"); t.clear(); t.send_keys(title)
    d.find_element(By.ID, "clip").click()
    WebDriverWait(d, 30).until(lambda d: re.search(r"msg (ok|err|warn)", d.find_element(By.ID, "msg").get_attribute("class")))
    return d.find_element(By.ID, "msg").text


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", SPORT), Site)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    d = driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        d.install_addon(str(base.XPI), temporary=True)
        # 1. onboarding
        onb = wait_for(lambda: next((h for h in d.window_handles if (d.switch_to.window(h) or True) and "onboarding" in d.current_url), None),
                       "the onboarding tab opens on install", 15)
        d.switch_to.window(onb)
        WebDriverWait(d, 10).until(lambda d: d.find_element(By.ID, "useDownloads").is_displayed())
        expect(not d.find_element(By.ID, "pick").is_displayed() and d.find_element(By.ID, "noPick").is_displayed(),
               "Firefox: no folder picker offered; the page says clips are downloaded")
        d.save_screenshot(str(SHOTS / "onboarding.png"))
        d.find_element(By.ID, "useDownloads").click()
        WebDriverWait(d, 10).until(lambda d: d.find_element(By.ID, "done").is_displayed())
        s = ext_call(d, onb, "return (await chrome.storage.local.get('settings')).settings;")
        expect(s.get("mode") == "local" and not s.get("token"), "settings: Local mode, no server, no token")
        expect("Downloads/org-clips/" in d.find_element(By.ID, "doneText").text, "done: " + d.find_element(By.ID, "doneText").text[:70])

        # 2. popup
        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, onb, PAGE)
        pop = popup(d, tid)
        keys = [o.get_attribute("value") for o in d.find_elements(By.CSS_SELECTOR, "#template option")]
        expect(keys == ["wn", "wa", "wb", "wk", "wr"], "popup: built-in local templates " + ",".join(keys))
        wait_for(lambda: "Downloads/org-clips/" in d.find_element(By.ID, "connText").get_attribute("textContent"), "popup: Local · downloads status")
        expect(d.find_element(By.ID, "o_save_images").get_attribute("disabled") is not None, "popup: Save images disabled (Server mode only)")
        d.save_screenshot(str(SHOTS / "popup-local.png"))

        # 3. clips -> Downloads/org-clips/
        m = clip(d, "wn")
        name = f"org-clips/clips/{YMD}-keyboard-clipping-field-notes.org"
        f = wait_for(lambda: files().get(name), "the standalone file is downloaded")
        expect(m.startswith("Clipped") and "#+title: Keyboard Clipping Field Notes" in f and "*** Why rotation matters" in f,
               "wn: Downloads/" + name + " with the page as Org")
        d.close(); d.switch_to.window(page)
        pop = popup(d, tid)
        clip(d, "wn")
        wait_for(lambda: len([k for k in files() if "keyboard-clipping-field-notes" in k]) == 2, "second download")
        second = [k for k in files() if "keyboard-clipping-field-notes" in k and k != name]
        expect(second and second[0] != name, "the same name again does not overwrite: " + second[0])
        d.close(); d.switch_to.window(page)
        pop = popup(d, tid)
        m = clip(d, "wb", "A bookmark")
        expect("own file" in m, "wb in downloads mode: its own file, with a notice: " + m[:90])
        wait_for(lambda: any("a-bookmark" in k for k in files()), "bookmark download")
        d.close(); d.switch_to.window(page)
        # highlights
        bg = onb
        ext_call(d, bg, "const t = (await chrome.tabs.query({})).find(t => t.url === a[0]);"
                 "await chrome.scripting.executeScript({target: {tabId: t.id}, files: ['theme.js', 'content/highlighter.js']}); return true;", PAGE)
        for text, color in (("live on the keyboard", "green"), ("mark the sentences worth keeping", "red")):
            base.select_text(d, text)
            base.send(d, bg, tid, {"type": "ocl:highlightSelection", "color": color})
            time.sleep(0.3)
        d.execute_script("getSelection().removeAllRanges()")
        expect(base.marks(d) >= 2, "two highlights on the page")
        pop = popup(d, tid)
        clip(d, "wr")
        f = wait_for(lambda: next((v for v in files().values() if re.search(r"^\*\*\* live on the keyboard", v, re.M)), None), "reading notes download")
        expect(re.search(r"^\*\*\* live on the keyboard +:green:$", f, re.M) and re.search(r"^\*\*\* mark the sentences worth keeping +:red:$", f, re.M),
               "wr: highlights as subheadings with colour tags")
        d.close(); d.switch_to.window(page)
        n0 = len(files())
        q = ext_call(d, bg, "return await chrome.runtime.sendMessage({type: 'leader', action: 'clip', tabId: a[0]}).catch(e => ({error: String(e)}));", tid)
        log("leader clip ->", str(q)[:120])
        wait_for(lambda: len(files()) > n0, "a leader clip (no popup) is downloaded too")
        expect(True, "leader clip without the popup works in Local mode")

        # 4. options
        opt = base.open_ext_tab(d, "/options/options.html")
        WebDriverWait(d, 15).until(lambda d: d.find_elements(By.CSS_SELECTOR, "#ltList tbody tr"))
        expect(d.find_element(By.ID, "localSection").is_displayed() and not d.find_element(By.ID, "pickFolder").is_displayed()
               and d.find_element(By.ID, "noFsaHint").is_displayed(), "options: Local section, no folder picker in Firefox, says why")
        d.find_element(By.CSS_SELECTOR, "#ltList tbody tr:nth-child(1) button").click()
        WebDriverWait(d, 5).until(lambda d: d.find_element(By.ID, "ltEditor").is_displayed())
        p = d.find_element(By.ID, "ltDestPath"); p.clear(); p.send_keys("articles")
        WebDriverWait(d, 5).until(lambda d: "articles/" in d.find_element(By.ID, "ltPreview").text)
        d.find_element(By.ID, "ltSave").click()
        WebDriverWait(d, 5).until(lambda d: not d.find_element(By.ID, "ltEditor").is_displayed())
        d.save_screenshot(str(SHOTS / "options-local.png"))
        d.switch_to.window(page)
        pop = popup(d, tid)
        clip(d, "wn", "Edited template")
        wait_for(lambda: any(k.startswith("org-clips/articles/") for k in files()), "the edited template's folder is used")
        expect(True, "edited template (path articles/) used by the next clip")
        results["files"] = sorted(files())
        log(f"PASS {len(results['checks'])} checks; downloads: {', '.join(results['files'])}")
        (SHOTS / "e2e9-firefox-results.json").write_text(json.dumps(results, indent=1))
    finally:
        d.quit()
        srv.shutdown()


if __name__ == "__main__":
    main()
