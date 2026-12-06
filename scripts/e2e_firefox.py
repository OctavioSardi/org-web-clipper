#!/usr/bin/env python3
"""End-to-end test of the Firefox build in real Firefox (ESR) via Selenium + geckodriver.

The add-on is installed as a temporary add-on (what about:debugging does), the
options page is filled in through its UI, highlights are made on live pages and
clips go through the popup page to the live server and Emacs. Then the unsigned
.xpi is installed permanently with xpinstall.signatures.required=false (works on
ESR / Developer Edition / Nightly only) and refused with the default.

Usage: python3 scripts/e2e_firefox.py [shots-dir]
Needs: firefox-esr, selenium (pip), a running org-clipper-server started with
  --allow-origin moz-extension://$OCL_FF_UUID   (the UUID pinned below via prefs)
"""
import json
import os
import re
import sys
import time
from pathlib import Path

from selenium import webdriver
from selenium.common.exceptions import WebDriverException
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import Select, WebDriverWait

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "extension/manifest.json").read_text())["version"]
XPI = ROOT / "dist" / f"org-web-clipper-firefox-{VERSION}.xpi"
GECKO_ID = "org-web-clipper@octaviosardi.dev"
UUID = os.environ.get("OCL_FF_UUID", "7d0c1e1a-4f1b-4a7e-9c3e-0c11a5e0f0aa")
BASE = f"moz-extension://{UUID}"
SHOTS = Path(sys.argv[1] if len(sys.argv) > 1 else "/workspace/shots")
SERVER = os.environ.get("ORG_CLIPPER_URL", "http://127.0.0.1:14580")
TOKEN = (Path.home() / ".config/org-clipper/token").read_text().strip()
ORG = Path.home() / "org"
FIREFOX = os.environ.get("FIREFOX_BIN", "/usr/bin/firefox-esr")
results = {"checks": []}


def log(*a):
    print("[ff-e2e]", *a, flush=True)


def expect(cond, what):
    if not cond:
        raise AssertionError("expectation failed: " + what)
    log("ok:", what)
    results["checks"].append(what)


def driver(signatures_required=None):
    o = Options()
    o.binary_location = FIREFOX
    o.add_argument("-headless")
    o.set_preference("extensions.webextensions.uuids", json.dumps({GECKO_ID: UUID}))
    o.set_preference("layout.css.prefers-color-scheme.content-override", 0)  # dark
    if signatures_required is not None:
        o.set_preference("xpinstall.signatures.required", signatures_required)
    # chrome context is only used to open moz-extension:// tabs (Marionette refuses to navigate there)
    d = webdriver.Firefox(options=o, service=Service(service_args=["--allow-system-access"]))
    d.set_window_size(1280, 900)
    return d


def open_ext_tab(d, rel):
    before = set(d.window_handles)
    with d.context(d.CONTEXT_CHROME):
        d.execute_script(
            "gBrowser.selectedTab = gBrowser.addTab(arguments[0], "
            "{triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()});", BASE + rel)
    WebDriverWait(d, 10).until(lambda d: set(d.window_handles) - before)
    h = (set(d.window_handles) - before).pop()
    d.switch_to.window(h)
    WebDriverWait(d, 15).until(lambda d: d.execute_script("return document.readyState") == "complete")
    return h


def ext_call(d, ext_handle, js, *args):
    """Run async JS in an extension page (has chrome.* APIs); returns to the current window."""
    cur = d.current_window_handle
    d.switch_to.window(ext_handle)
    try:
        return d.execute_async_script(
            "const done = arguments[arguments.length - 1];"
            f"(async (...a) => {{ {js} }})(...Array.from(arguments).slice(0, -1)).then(done, e => done({{error: String(e)}}));",
            *args)
    finally:
        d.switch_to.window(cur)


def open_page(d, url):
    d.switch_to.new_window("tab")
    d.get(url)
    time.sleep(1.5)
    return d.current_window_handle


def select_text(d, text):
    ok = d.execute_script("""
      const t = arguments[0]; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf(t);
        if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length);
          getSelection().removeAllRanges(); getSelection().addRange(r); return true; } }
      return false;""", text)
    if not ok:
        raise AssertionError("text not found: " + text)


def marks(d):
    return d.execute_script("return document.querySelectorAll('mark.org-clipper-hl').length")


def tab_id(d, ext, url):
    return ext_call(d, ext, "const t = (await chrome.tabs.query({})).find(t => t.url === a[0]); return t ? t.id : null;", url)


def send(d, ext, tid, msg):
    return ext_call(d, ext, "return await chrome.tabs.sendMessage(a[0], a[1]);", tid, msg)


def popup(d, tid, shot=None):
    h = open_ext_tab(d, f"/popup/popup.html?tab={tid}")
    d.set_window_size(430, 900)
    WebDriverWait(d, 30).until(lambda d: d.execute_script(
        "const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value;"))
    time.sleep(0.5)
    if shot:
        d.save_screenshot(str(SHOTS / f"clipper2-{shot}.png"))
    return h


def clip(d, shot=None, expect_fail=False):
    d.find_element(By.ID, "clip").click()
    WebDriverWait(d, 90).until(lambda d: re.search(r"msg (ok|err)", d.find_element(By.ID, "msg").get_attribute("class")))
    text = d.find_element(By.ID, "msg").text
    if shot:
        d.save_screenshot(str(SHOTS / f"clipper2-{shot}.png"))
    log("clip →", text)
    if expect_fail:
        expect(text.startswith("Clip failed"), "clip refused: " + text[:80])
    elif not re.match(r"^(Clipped|Opened)", text):
        raise AssertionError("clip failed: " + text)
    return text


def set_dest(d, kind, path, headline=None):
    Select(d.find_element(By.ID, "destType")).select_by_value(kind)
    time.sleep(0.5)
    p = d.find_element(By.ID, "destPath"); p.clear(); p.send_keys(path)
    if headline is not None:
        h = d.find_element(By.ID, "destHeadline"); h.clear(); h.send_keys(headline)


def main_session():
    d = driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        log("Firefox", results["firefox"], "installing", XPI.name, "as a temporary add-on")
        d.install_addon(str(XPI), temporary=True)
        time.sleep(1.5)
        start = d.current_window_handle

        # options page, through its UI
        ext = open_ext_tab(d, "/options/options.html")
        perms = ext_call(d, ext, "return await chrome.permissions.getAll();")
        expect("<all_urls>" in perms["origins"], "MV3 host permission granted on install")
        url = d.find_element(By.ID, "serverUrl"); url.clear(); url.send_keys(SERVER)
        tok = d.find_element(By.ID, "token"); tok.clear(); tok.send_keys(TOKEN)
        d.find_element(By.ID, "save").click()
        WebDriverWait(d, 30).until(lambda d: d.find_element(By.ID, "result").get_attribute("class") in ("ok", "err"))
        res = d.find_element(By.ID, "result").text
        expect(d.find_element(By.ID, "result").get_attribute("class") == "ok", "options page: Test connection → " + res)
        expect(d.find_element(By.ID, "extOrigin").text == BASE, "options page shows the moz-extension origin to allow on the server")
        row = d.find_element(By.CSS_SELECTOR, "#rules tbody tr")
        row.find_element(By.TAG_NAME, "input").send_keys("gnu.org/software/emacs")
        Select(row.find_element(By.TAG_NAME, "select")).select_by_value("wk")
        d.find_element(By.ID, "saveRules").click()
        time.sleep(0.3)
        d.save_screenshot(str(SHOTS / "clipper2-firefox-options.png"))

        # page 1: Org manual, highlights + annotation through the on-page editor
        page = open_page(d, "https://orgmode.org/manual/Capture-templates.html")
        tid = tab_id(d, ext, d.current_url)
        send(d, ext, tid, {"type": "ocl:setColor", "color": "blue"})
        select_text(d, "templates for different types of capture items")
        send(d, ext, tid, {"type": "ocl:highlightSelection"})
        send(d, ext, tid, {"type": "ocl:setColor", "color": "green"})
        select_text(d, "customize interface")
        send(d, ext, tid, {"type": "ocl:highlightSelection", "askNote": True})
        time.sleep(0.4)
        webdriver.ActionChains(d).send_keys("Firefox build works too.").key_down(Keys.CONTROL).send_keys(Keys.ENTER).key_up(Keys.CONTROL).perform()
        time.sleep(0.4)
        hl = send(d, ext, tid, {"type": "ocl:list"})["highlights"]
        expect(len(hl) == 2 and hl[1]["note"] == "Firefox build works too.", "2 highlights, annotation typed in the on-page editor")
        d.save_screenshot(str(SHOTS / "clipper2-firefox-highlights.png"))
        n = marks(d)
        d.refresh(); time.sleep(2.5)
        expect(marks(d) == n and n > 0, f"highlights restored after reload ({n} marks)")

        # popup: Emacs :sites preselects wm; override style/colours and send to a standalone folder
        popup(d, tid, "firefox-popup-auto")
        expect(Select(d.find_element(By.ID, "template")).first_selected_option.get_attribute("value") == "wm",
               "popup preselects wm from Emacs :sites")
        expect("Emacs :sites" in d.find_element(By.ID, "autoWhy").text, "popup shows why: " + d.find_element(By.ID, "autoWhy").text)
        Select(d.find_element(By.ID, "o_highlight_style")).select_by_value("quote")
        set_dest(d, "directory", "~/org/clips/firefox/")
        d.find_element(By.ID, "note").send_keys("Clipped from Firefox ESR.")
        clip(d, "firefox-popup-clipped")
        files = sorted((ORG / "clips/firefox").glob("*.org"))
        text = files[-1].read_text() if files else ""
        expect(len(files) == 1 and "#+title: Capture templates (The Org Manual)" in text, "standalone file in ~/org/clips/firefox/")
        expect("- Color :: reference" in text and "#+begin_quote" in text and "[[hl:green][customize interface]][fn:: Firefox build works too.]" in text,
               "quote style override + colour label + inline highlight annotation")
        results["firefox_standalone"] = {files[-1].name: text} if files else {}

        # traversal refused
        set_dest(d, "directory", "/tmp/")
        clip(d, expect_fail=True)
        d.close(); d.switch_to.window(page)

        # page 2: gnu.org, options-page rule → wk (bookmark + archived page) at the template's own target
        open_page(d, "https://www.gnu.org/software/emacs/")
        tid2 = tab_id(d, ext, d.current_url)
        popup(d, tid2)
        expect(Select(d.find_element(By.ID, "template")).first_selected_option.get_attribute("value") == "wk",
               "options-page site rule preselects wk")
        clip(d)
        clips = (ORG / "clips.org").read_text()
        expect(re.search(r"^\*\* \[\[https://www\.gnu\.org/software/emacs/\]\[GNU Emacs - GNU Project\]\] +:bookmark:archive:", clips, re.M)
               and "*** Archived page" in clips, "wk filed bookmark + archived page in clips.org")
    finally:
        d.quit()


def install_checks():
    # default prefs: unsigned add-ons cannot be installed permanently
    d = driver()
    try:
        try:
            d.install_addon(str(XPI), temporary=False)
            refused = False
        except WebDriverException as e:
            refused = True
            results["unsigned_default_error"] = str(e).splitlines()[0][:200]
        expect(refused, "unsigned .xpi refused for a permanent install with default prefs")
    finally:
        d.quit()
    d = driver(signatures_required=False)
    try:
        addon = d.install_addon(str(XPI), temporary=False)
        expect(addon == GECKO_ID, "unsigned .xpi installs permanently on ESR with xpinstall.signatures.required=false")
    finally:
        d.quit()


if __name__ == "__main__":
    SHOTS.mkdir(parents=True, exist_ok=True)
    main_session()
    install_checks()
    (SHOTS / "clipper2-e2e-firefox.json").write_text(json.dumps(results, indent=2))
    log(f"done: {len(results['checks'])} checks passed")
