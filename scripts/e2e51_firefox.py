#!/usr/bin/env python3
"""v0.5.1 end-to-end test of the Firefox build: per-clip tags (Selenium + geckodriver).

Popup types an ad-hoc tag (autocomplete from GET /tags); the heading contains it.
Leader g then H files a highlights-only clip with that tag and the template defaults.
Usage: python3 scripts/e2e51_firefox.py [shots-dir]
"""
import functools
import http.server
import json
import os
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


def log(*a):
    print("[ff-e2e51]", *a, flush=True)


def expect(cond, what):
    if not cond:
        raise AssertionError("expectation failed: " + what)
    log("ok:", what)
    results["checks"].append(what)


def elisp(form):
    return subprocess.run(["emacsclient", "--eval", form], capture_output=True, text=True, timeout=8).stdout.strip()


def read_clips():
    try:
        return (ORG / "clips.org").read_text()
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
    elisp("""(progn (push '("e2e51sug") org-tag-alist) "ok")""")
    srv = serve_site()
    d = base.driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        d.install_addon(str(base.XPI), temporary=True)
        time.sleep(1.5)
        ext = base.open_ext_tab(d, "/options/options.html")
        ext_call(d, ext, "await chrome.storage.local.set({settings: {serverUrl: a[0], token: a[1]}}); return true;",
                 base.SERVER, base.TOKEN)
        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, ext, d.current_url)

        def popup_open():
            h = base.open_ext_tab(d, f"/popup/popup.html?tab={tid}")
            d.set_window_size(430, 900)
            WebDriverWait(d, 30).until(lambda d: d.execute_script(
                "const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value;"))
            return h

        def popup_msg():
            WebDriverWait(d, 60).until(lambda d: re.search(r"msg (ok|err|warn)", d.find_element(By.ID, "msg").get_attribute("class")))
            return d.find_element(By.ID, "msg").text

        # 1. popup tags
        base.select_text(d, "Emacs users live on the keyboard.")
        popup_open()
        time.sleep(0.8)
        Select(d.find_element(By.ID, "template")).select_by_value("wa")
        d.execute_script("document.querySelector('input[name=content][value=selection]').click()")
        title = d.find_element(By.ID, "title"); title.clear(); title.send_keys("E2E51 popup tags")
        tags = d.find_element(By.ID, "tags")
        tags.click()
        tags.send_keys(Keys.END, " e2e51")
        items = wait_for(lambda: (lambda xs: xs if xs and any("e2e51sug" in x for x in xs) else None)(
            d.execute_script("return [...document.querySelectorAll('#tagsSuggest li')].map(li => li.textContent);")
        ), "popup suggestions include e2e51sug")
        expect(any("e2e51sug" in x for x in items), "popup autocomplete shows GET /tags suggestions: " + ", ".join(items))
        d.save_screenshot(str(SHOTS / "clipper51-firefox-popup-tags.png"))
        d.find_element(By.CSS_SELECTOR, "#tagsSuggest li").click()
        tags = d.find_element(By.ID, "tags")
        tags.send_keys(" e2e51mine ")
        field = d.find_element(By.ID, "tags").get_attribute("value")
        expect("e2e51mine" in field and "e2e51sug" in field, "popup field holds the new tag and the suggestion: " + field)
        hint = d.find_element(By.ID, "tagsHint").text
        expect("heading" in hint.lower(), "hint says heading tags")
        d.find_element(By.ID, "clip").click()
        text = popup_msg()
        expect(text.startswith("Clipped"), "popup clip filed: " + text)
        d.close(); d.switch_to.window(page)
        clips = read_clips()
        expect(re.search(r"E2E51 popup tags +:[^\n]*e2e51mine:", clips), "heading contains the ad-hoc tag e2e51mine")
        expect(re.search(r"E2E51 popup tags +:[^\n]*e2e51sug:", clips), "heading also contains the accepted suggestion")
        expect(re.search(r"E2E51 popup tags +:[^\n]*clip:", clips), "and the template default tag clip")

        # 2. leader g then H
        base.select_text(d, "Highlights are the heart of reading notes")
        base.send(d, ext, tid, {"type": "ocl:setColor", "color": "green"})
        base.send(d, ext, tid, {"type": "ocl:highlightSelection"})
        time.sleep(0.4)
        expect(base.marks(d) >= 1, "a highlight is on the page")
        ActionChains(d).key_down(Keys.ALT).key_down(Keys.SHIFT).send_keys(" ").key_up(Keys.SHIFT).key_up(Keys.ALT).perform()
        wait_for(lambda: base.send(d, ext, tid, {"type": "ocl:keystate"}).get("wkMode") == "menu", "leader menu")
        ActionChains(d).send_keys("g").perform()
        wait_for(lambda: base.send(d, ext, tid, {"type": "ocl:keystate"}).get("wkMode") == "tags", "leader g opens the tags overlay")
        ActionChains(d).send_keys("e2e51lead").perform()
        time.sleep(0.3)
        ActionChains(d).send_keys(Keys.ENTER).perform()
        d.save_screenshot(str(SHOTS / "clipper51-firefox-leader-tags.png"))
        st = base.send(d, ext, tid, {"type": "ocl:keystate"})
        expect("e2e51lead" in (st.get("tags") or []), "leader overlay holds e2e51lead: " + str(st.get("tags")))
        ActionChains(d).send_keys(Keys.ESCAPE).perform()
        time.sleep(0.8)
        ActionChains(d).key_down(Keys.ALT).key_down(Keys.SHIFT).send_keys(" ").key_up(Keys.SHIFT).key_up(Keys.ALT).perform()
        wait_for(lambda: base.send(d, ext, tid, {"type": "ocl:keystate"}).get("wkMode") == "menu", "leader menu again")
        ActionChains(d).send_keys("H").perform()
        wait_for(lambda: ":e2e51lead:" in read_clips(), "highlights clip with e2e51lead landed", 40)
        expect(":e2e51lead:" in read_clips(), "highlights-only clip heading has the leader tag e2e51lead")
        expect(elisp("(recursion-depth)") == "0", "Emacs not left in a prompt")
    finally:
        try:
            elisp("""(progn (setq org-tag-alist (cl-remove "e2e51sug" org-tag-alist :key (lambda (x) (if (consp x) (car x) x)) :test #'equal)) "ok")""")
        except Exception:
            pass
        d.quit()
        srv.shutdown()
    (SHOTS / "tags-e2e-firefox.json").write_text(json.dumps(results, indent=2))
    log(f"PASS {len(results['checks'])} checks")


if __name__ == "__main__":
    main()
