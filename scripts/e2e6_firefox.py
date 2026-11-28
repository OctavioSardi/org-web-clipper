#!/usr/bin/env python3
"""v0.6.0 end-to-end test of the Firefox build: template fields (Selenium + geckodriver).

Popup fills a choice field and a text field, a required field blocks Clip, leader step-through
(type + Enter, and leader e with a choice list), quick clip uses defaults and opens no form, and a
required field with no default blocks the quick clip with a visible error.
Usage: python3 scripts/e2e6_firefox.py [shots-dir]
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
from selenium.webdriver.common.by import By  # noqa: E402
from selenium.webdriver.common.keys import Keys  # noqa: E402
from selenium.webdriver.support.ui import Select, WebDriverWait  # noqa: E402

ROOT = base.ROOT
SHOTS = Path(sys.argv[1] if len(sys.argv) > 1 else "/workspace/shots")
ORG = base.ORG
PAGE = "http://127.0.0.1:8771/article.html"
results = {"checks": []}
ext_call = base.ext_call

TPL = r"""(progn
  (org-clipper-add-template "e6r" "E2E6 rated"
    '(entry (file+headline "~/org/reading.org" "E2E6") "* %(org-clipper :link) %(org-clipper :tags)\n- Rating :: %(org-clipper :var \"rating\")\n- Why :: %(org-clipper :var \"why\")")
    :include-content 'none
    :fields '((rating "Rating" :choices ("1" "2" "3") :required t) (why "Why clip this?")))
  (org-clipper-add-template "e6t" "E2E6 topic"
    '(entry (file+headline "~/org/reading.org" "E2E6") "* %(org-clipper :link) %(org-clipper :tags)\n- Topic :: %(org-clipper :var \"topic\")")
    :include-content 'none
    :fields '((topic "Topic" :required t)))
  "ok")"""
UNTPL = """(progn (dolist (k '("e6r" "e6t")) (setq org-clipper-templates (assoc-delete-all k org-clipper-templates) org-capture-templates (assoc-delete-all k org-capture-templates))) "ok")"""


def log(*a):
    print("[ff-e2e6]", *a, flush=True)


def expect(cond, what):
    if not cond:
        raise AssertionError("expectation failed: " + what)
    log("ok:", what)
    results["checks"].append(what)


def elisp(form):
    return subprocess.run(["emacsclient", "--eval", form], capture_output=True, text=True, timeout=8).stdout.strip()


def read_reading():
    try:
        return (ORG / "reading.org").read_text()
    except OSError:
        return ""


def wait_for(fn, what, timeout=20):
    t0 = time.time()
    while True:
        v = fn()
        if v:
            return v
        if time.time() - t0 > timeout:
            raise AssertionError("timed out: " + what)
        time.sleep(0.25)


def serve_site():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "scripts" / "e2e-site"))
    h.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8771), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    subprocess.run([str(ROOT / "scripts/reset-e2e-org.sh")], check=True, capture_output=True)
    time.sleep(0.3)
    elisp(TPL)
    srv = serve_site()
    d = base.driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        d.install_addon(str(base.XPI), temporary=True)
        time.sleep(1.5)
        ext = base.open_ext_tab(d, "/options/options.html")

        def settings(patch=None):
            ext_call(d, ext, "await chrome.storage.local.set({settings: Object.assign({serverUrl: a[0], token: a[1]}, a[2] || {})}); "
                     "return true;", base.SERVER, base.TOKEN, patch or {})

        settings()
        ext_call(d, ext, "return (await chrome.runtime.sendMessage({type: 'templates', force: true})).ok;")
        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, ext, d.current_url)

        def state():
            return base.send(d, ext, tid, {"type": "ocl:keystate"})

        def leader_open():
            ActionChains(d).key_down(Keys.ALT).key_down(Keys.SHIFT).send_keys(" ").key_up(Keys.SHIFT).key_up(Keys.ALT).perform()
            wait_for(lambda: state().get("wkMode") == "menu", "leader menu")

        def set_active(key):
            ext_call(d, ext, "await chrome.runtime.sendMessage({type: 'setActive', tabId: a[0], key: a[1]}); return true;", tid, key)

        def popup_open():
            h = base.open_ext_tab(d, f"/popup/popup.html?tab={tid}")
            d.set_window_size(430, 900)
            WebDriverWait(d, 30).until(lambda d: d.execute_script(
                "const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value;"))
            return h

        def popup_msg():
            WebDriverWait(d, 60).until(lambda d: re.search(r"msg (ok|err|warn)", d.find_element(By.ID, "msg").get_attribute("class")))
            return d.find_element(By.ID, "msg").text

        # 1. popup: choice + text, then a required field
        popup_open()
        time.sleep(0.8)
        Select(d.find_element(By.ID, "template")).select_by_value("wf")
        wait_for(lambda: d.find_element(By.ID, "fieldsBox").is_displayed(), "fields box shown for wf")
        sel = Select(d.find_element(By.CSS_SELECTOR, "#fieldsList select"))
        expect(sel.first_selected_option.get_attribute("value") == "to-read", "choice field prefilled with its default")
        sel.select_by_value("reading")
        d.find_element(By.CSS_SELECTOR, "#fieldsList input[type=text]").send_keys("for the ff e2e6 talk")
        t = d.find_element(By.ID, "title"); t.clear(); t.send_keys("E2E6 ff popup")
        d.save_screenshot(str(SHOTS / "clipper6-firefox-popup-fields.png"))
        d.find_element(By.ID, "clip").click()
        text = popup_msg()
        expect(text.startswith("Clipped"), "popup clip filed: " + text)
        expect(re.search(r"- Status :: reading\n- Why :: for the ff e2e6 talk", read_reading()), "filed Org has the chosen status and typed text")
        d.close(); d.switch_to.window(page)

        popup_open()
        time.sleep(0.8)
        Select(d.find_element(By.ID, "template")).select_by_value("e6r")
        wait_for(lambda: d.find_elements(By.CSS_SELECTOR, "#fieldsList [data-fid=rating]"), "rating field")
        d.find_element(By.ID, "clip").click()
        text = popup_msg()
        expect("Fill in: Rating" in text, "required field blocks Clip: " + text)
        expect(d.execute_script("return document.activeElement.dataset.fid") == "rating", "focus on the missing field")
        Select(d.find_element(By.CSS_SELECTOR, "#fieldsList select")).select_by_value("2")
        d.find_element(By.ID, "clip").click()
        wait_for(lambda: d.find_element(By.ID, "msg").text.startswith("Clipped"), "filed once Rating chosen")
        expect(re.search(r"- Rating :: 2", read_reading()), "filed Org has Rating 2")
        d.close(); d.switch_to.window(page)

        # 2. leader step-through with one required text field
        base.select_text(d, "Emacs users live on the keyboard.")
        set_active("e6t")
        leader_open()
        ActionChains(d).send_keys("l").perform()
        wait_for(lambda: state().get("wkMode") == "fields", "leader l opens the fields step-through")
        time.sleep(0.4)
        ActionChains(d).send_keys(Keys.ENTER).perform()
        time.sleep(0.3)
        expect(state().get("wkMode") == "fields", "Enter on the empty required field is refused")
        ActionChains(d).send_keys("ff leader topic").perform()
        d.save_screenshot(str(SHOTS / "clipper6-firefox-leader-fields.png"))
        ActionChains(d).send_keys(Keys.ENTER).perform()
        wait_for(lambda: "- Topic :: ff leader topic" in read_reading(), "leader step-through clip landed", 40)

        # leader e with a choice list, then a clip with the answers
        set_active("wf")
        leader_open()
        ActionChains(d).send_keys("e").perform()
        wait_for(lambda: state().get("wkMode") == "fields", "leader e opens the overlay")
        time.sleep(0.4)
        ActionChains(d).send_keys(Keys.ARROW_DOWN).send_keys(Keys.ARROW_DOWN).send_keys(Keys.ENTER).perform()
        time.sleep(0.5)
        ActionChains(d).send_keys("set with e in ff").send_keys(Keys.ENTER).perform()
        wait_for(lambda: state().get("wkMode") is None, "overlay closed")
        leader_open()
        ActionChains(d).send_keys("l").perform()
        wait_for(lambda: re.search(r"- Status :: done\n- Why :: set with e in ff", read_reading()), "leader clip used the answers", 40)

        # 3. quick clip: defaults and no form; required without default is blocked with a visible error
        settings({"quickTemplate": "wf"})
        ext_call(d, ext, "const bg = await chrome.runtime.getBackgroundPage(); const tab = await chrome.tabs.get(a[0]); await bg.quickClip(tab); return true;", tid)
        wait_for(lambda: re.search(r"- Status :: to-read\n- Why ::\n", read_reading()), "quick clip filed with the default status", 40)
        expect(state().get("wkMode") is None, "quick clip opened no form")
        before = read_reading()
        settings({"quickTemplate": "e6t"})
        ext_call(d, ext, "const bg = await chrome.runtime.getBackgroundPage(); const tab = await chrome.tabs.get(a[0]); await bg.quickClip(tab); return true;", tid)
        toast = wait_for(lambda: (lambda t: t if t and "needs Topic" in t else None)(state().get("toast")), "blocked quick clip shows a toast")
        expect("Template “E2E6 topic” needs Topic" in toast, "visible error: " + toast)
        expect(read_reading() == before, "nothing filed by the blocked quick clip")
        expect(state().get("wkMode") is None, "and no form opened")
        expect(elisp("(recursion-depth)") == "0", "Emacs not left in a prompt")
    finally:
        try:
            elisp(UNTPL)
        except Exception:
            pass
        d.quit()
        srv.shutdown()
    (SHOTS / "fields-e2e-firefox.json").write_text(json.dumps(results, indent=2))
    log(f"PASS {len(results['checks'])} checks")


if __name__ == "__main__":
    main()
