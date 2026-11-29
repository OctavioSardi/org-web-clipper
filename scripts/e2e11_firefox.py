#!/usr/bin/env python3
"""v0.10 end-to-end test of the Firefox build: the capture sheet in reader view (Selenium + geckodriver, Firefox ESR). No receiver, no Emacs.

Firefox has no File System Access API, so clips go to Downloads/org-clips/:
  1. onboarding offers no folder picker; Downloads is chosen
  2. reader view: the 📋 bar button opens the capture sheet: template list, "Downloads/org-clips" with the Syncthing hint,
     no destination choice (only one place to go)
  3. picking another template is remembered (settings.readerTemplate); Clip page files a real .org file in Downloads/org-clips
  4. the desktop popup is still the full form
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
SHOTS = Path(sys.argv[1] if len(sys.argv) > 1 else "/workspace/shots") / "v0100-firefox"
SPORT = 8778
PAGE = f"http://127.0.0.1:{SPORT}/article.html"
TMP = Path(tempfile.mkdtemp(prefix="ocl11ff-"))
DL = TMP / "downloads"
DL.mkdir()
results = {"checks": []}
ext_call = base.ext_call
YMD = date.today().strftime("%Y%m%d")


def log(*a):
    print("[ff-e2e11]", *a, flush=True)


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
        onb = wait_for(lambda: next((h for h in d.window_handles if (d.switch_to.window(h) or True) and "onboarding" in d.current_url), None),
                       "the onboarding tab opens on install", 15)
        d.switch_to.window(onb)
        WebDriverWait(d, 10).until(lambda d: d.find_element(By.ID, "useDownloads").is_displayed())
        expect(not d.find_element(By.ID, "pick").is_displayed(), "Firefox: no folder picker offered")
        d.find_element(By.ID, "useDownloads").click()
        WebDriverWait(d, 10).until(lambda d: d.find_element(By.ID, "done").is_displayed())

        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, onb, PAGE)
        d.switch_to.window(page)
        base.send(d, onb, tid, {"type": "ocl:reader", "on": True})
        d.switch_to.window(page)
        wait_for(lambda: d.find_elements(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-top"), "reader view opens")
        cap = d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-top [data-k=cap]")
        expect(cap.is_displayed(), "the reader bar has the 📋 capture button")
        cap.click()
        wait_for(lambda: d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet").is_displayed(), "the capture sheet opens")
        wait_for(lambda: len(d.find_elements(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=tpl] option")) >= 5, "the template list fills")
        keys = [o.get_attribute("value") for o in d.find_elements(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=tpl] option")]
        expect(keys == ["wn", "wa", "wb", "wk", "wr"], "sheet: the local templates " + ",".join(keys))
        chip = d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=destchip]")
        hint = d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=hint]")
        expect("Downloads/org-clips" in chip.text and "Syncthing" in hint.text, f"sheet: destination {chip.text!r}, hint {hint.text!r}")
        expect(not d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=dest]").is_displayed(), "sheet: no destination choice on Firefox")
        d.save_screenshot(str(SHOTS / "capture-sheet.png"))
        Select(d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=tpl]")).select_by_value("wa")
        wait_for(lambda: ext_call(d, onb, "return (await chrome.storage.local.get('settings')).settings.readerTemplate;") == "wa", "the template choice is saved as readerTemplate")
        d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=clippage]").click()
        f = wait_for(lambda: next((v for k, v in files().items() if k.startswith("org-clips/") and "keyboard-clipping-field-notes" in k), None), "Clip page downloads a file", 30)
        expect("Keyboard Clipping Field Notes" in f, "the clip is in Downloads/org-clips: " + ",".join(files()))
        base.send(d, onb, tid, {"type": "ocl:reader", "on": False})

        pop = popup(d, tid)
        expect(d.find_element(By.ID, "clip").is_displayed() and d.find_element(By.ID, "mini").get_attribute("hidden") is not None, "the desktop popup is the full form")
        log("ALL OK:", len(results["checks"]), "checks")
    finally:
        d.quit()


if __name__ == "__main__":
    main()
