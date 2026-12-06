#!/usr/bin/env python3
"""v0.3 end-to-end test of the Firefox build (Selenium + geckodriver, Firefox ESR).

Covers the template-dropdown bug fix (changed-on-disk target, Emacs blocked in a real
minibuffer prompt, self-heal) and the keyboard layer (leader menu, rotation,
highlighter keys, popup keys). Reuses the helpers of e2e_firefox.py.
Usage: python3 scripts/e2e3_firefox.py [shots-dir]   (server needs --allow-origin moz-extension://$OCL_FF_UUID)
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
results = {"checks": [], "timings": {}}
PAGE = "http://127.0.0.1:8767/article.html"
XPRA_DOOM = ROOT / "scripts" / "xpra-doom.mjs"


def log(*a):
    print("[ff-e2e3]", *a, flush=True)


def expect(cond, what):
    if not cond:
        raise AssertionError("expectation failed: " + what)
    log("ok:", what)
    results["checks"].append(what)


def elisp(form, timeout=5):
    return subprocess.run(["emacsclient", "--eval", form], capture_output=True, text=True, timeout=timeout).stdout.strip()


def shot(d, name):
    d.save_screenshot(str(SHOTS / f"clipper3-firefox-{name}.png"))


def serve_site():
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "scripts" / "e2e-site"))
    h.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8767), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def chord(d, *mods_and_key):
    *mods, key = mods_and_key
    a = ActionChains(d)
    for m in mods:
        a.key_down(m)
    a.send_keys(key)
    for m in reversed(mods):
        a.key_up(m)
    a.perform()
    time.sleep(0.5)


def keystate(d, ext, tid):
    return base.send(d, ext, tid, {"type": "ocl:keystate"})


def active(d, ext, tid):
    return ext_call(d, ext, "const s = chrome.storage.session || chrome.storage.local; return (await s.get('active:' + a[0]))['active:' + a[0]] || '';", tid)


ext_call = base.ext_call


def wait_msg(d, timeout=60):
    WebDriverWait(d, timeout).until(lambda d: re.search(r"msg (ok|err|warn)", d.find_element(By.ID, "msg").get_attribute("class")))
    return d.find_element(By.ID, "msg").text


def open_popup(d, tid):
    h = base.open_ext_tab(d, f"/popup/popup.html?tab={tid}")
    d.set_window_size(430, 900)
    return h


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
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

        # --- changed-on-disk clips.org + selection clip (the original trigger)
        elisp('(progn (find-file-noselect "~/org/clips.org") t)')
        time.sleep(1.1)
        with open(ORG / "clips.org", "a") as f:
            f.write("\n* Edited elsewhere (Firefox run)\n")
        fut = time.time() + 3
        os.utime(ORG / "clips.org", (fut, fut))
        base.select_text(d, "Emacs users live on the keyboard.")
        pop = open_popup(d, tid)
        WebDriverWait(d, 15).until(lambda d: len(Select(d.find_element(By.ID, "template")).options) > 1)
        Select(d.find_element(By.ID, "template")).select_by_value("wa")
        d.execute_script("document.querySelector('input[name=content][value=selection]').click()")
        t0 = time.time()
        d.find_element(By.ID, "clip").click()
        text = wait_msg(d)
        results["timings"]["stale_target_clip_s"] = round(time.time() - t0, 2)
        shot(d, "selection-after-disk-change")
        clips = (ORG / "clips.org").read_text()
        expect(text.startswith("Clipped") and "Edited elsewhere (Firefox run)" in clips and "Emacs users live on the keyboard" in clips,
               f"selection clip into a changed-on-disk file works in {results['timings']['stale_target_clip_s']} s: {text}")
        expect(elisp("(recursion-depth)") == "0", "Emacs not left in a prompt")
        d.close(); d.switch_to.window(page)

        # --- Emacs blocked by a real prompt
        blocker = subprocess.Popen(["emacsclient", "--eval", '(with-timeout (60 nil) (y-or-n-p "OCL Firefox e2e: simulated prompt? "))'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1.5)
        try:
            open_popup(d, tid)
            t0 = time.time()
            WebDriverWait(d, 3).until(lambda d: len(Select(d.find_element(By.ID, "template")).options) > 1)
            results["timings"]["dropdown_filled_while_blocked_s"] = round(time.time() - t0, 2)
            expect(True, f"dropdown filled from the saved list within {results['timings']['dropdown_filled_while_blocked_s']} s while Emacs is blocked")
            WebDriverWait(d, 10).until(lambda d: "busy" in d.find_element(By.ID, "conn").get_attribute("class"))
            expect("prompt is probably waiting" in d.find_element(By.ID, "connText").text, "status line: " + d.find_element(By.ID, "connText").text)
            shot(d, "popup-emacs-busy")
            t0 = time.time()
            d.find_element(By.ID, "clip").click()
            text = wait_msg(d, 15)
            results["timings"]["clip_error_while_blocked_s"] = round(time.time() - t0, 2)
            expect("minibuffer" in text and results["timings"]["clip_error_while_blocked_s"] < 6,
                   f"clip fails fast ({results['timings']['clip_error_while_blocked_s']} s) and says why")
            # 0.5: the clip is queued (warn) with the same reason; drop it so it is not filed later
            n = ext_call(d, ext, "const all = await chrome.storage.local.get(null); const ks = Object.keys(all).filter(k => k.startsWith('queue:')); await chrome.storage.local.remove(ks); return (all['queue:index'] || []).length;")
            expect(n == 1, "the blocked clip waited in the offline queue (0.5)")
        finally:
            try:
                subprocess.run(["node", str(XPRA_DOOM), "key", "Control+g", "--shot", str(SHOTS / "clipper3-firefox-doom-cg.png")],
                               timeout=60, check=False)
            except Exception as exc:
                log("xpra-doom cleanup warning:", exc)
            try:
                blocker.kill()
            except Exception:
                pass
            for _ in range(10):
                if elisp("(recursion-depth)") == "0":
                    break
                time.sleep(0.2)
        unblocked = time.time()
        expect(elisp("(recursion-depth)") == "0", "C-g in Doom answers the prompt")
        WebDriverWait(d, 30).until(lambda d: not d.find_element(By.ID, "conn").is_displayed())
        results["timings"]["self_heal_after_unblock_s"] = round(time.time() - unblocked, 2)
        shot(d, "popup-healed")
        expect(True, f"popup healed by itself {results['timings']['self_heal_after_unblock_s']} s after the prompt was answered")
        d.close(); d.switch_to.window(page)

        # --- leader menu + rotation
        d.set_window_size(1280, 900)
        d.find_element(By.TAG_NAME, "h1").click()
        d.execute_script("window.pageKeys = []")
        ActionChains(d).send_keys("t").perform()
        time.sleep(0.3)
        expect(not keystate(d, ext, tid)["wkMode"] and "t" in d.execute_script("return window.pageKeys"), "plain keys reach the page")
        chord(d, Keys.ALT, Keys.SHIFT, " ")
        expect(keystate(d, ext, tid)["wkMode"] == "menu", "Alt+Shift+Space opens the leader menu in Firefox")
        shot(d, "leader-menu")
        a0 = active(d, ext, tid)
        ActionChains(d).send_keys("t").perform(); time.sleep(0.8)
        a1 = active(d, ext, tid)
        shot(d, "leader-rotate")
        ActionChains(d).send_keys("T").perform(); time.sleep(0.8)
        a2 = active(d, ext, tid)
        expect(bool(a1) and a1 != a0 and a2 != a1, f"t / T rotate the template ({a0 or 'auto'} → {a1} → {a2})")
        ActionChains(d).send_keys(Keys.ESCAPE).perform(); time.sleep(0.3)
        # highlighter keys
        chord(d, Keys.ALT, Keys.SHIFT, " ")
        ActionChains(d).send_keys("h").perform(); time.sleep(0.3)
        ks = keystate(d, ext, tid)
        expect(ks["mode"] and not ks["wkMode"], "leader h: highlighter on")
        ActionChains(d).send_keys("3").perform(); time.sleep(0.2)
        expect(keystate(d, ext, tid)["color"] == "green", "3 → green")
        n0 = base.marks(d)
        base.select_text(d, "Rotating through them with one key")
        ActionChains(d).send_keys("y").perform(); time.sleep(0.4)
        expect(base.marks(d) == n0 + 1, "y highlights the selection")
        green_marks = d.execute_script("return [...document.querySelectorAll('mark.org-clipper-hl')].filter(m => m.dataset.oclColor==='green').map(m => m.textContent)")
        expect(any("Rotating through them with one key" in t for t in green_marks),
               "key 3 then a highlight produces the colour-3 (green) mark on the page")
        shot(d, "highlighter-keys")
        ActionChains(d).send_keys("d").perform(); time.sleep(0.3)
        expect(base.marks(d) == n0, "d deletes it again")
        ActionChains(d).send_keys(Keys.ESCAPE).perform(); time.sleep(0.2)
        expect(not keystate(d, ext, tid)["mode"], "Esc: highlighter off")
        # leader l: link-only clip
        ext_call(d, ext, "const s = chrome.storage.session || chrome.storage.local; await s.set({['active:' + a[0]]: 'wb'}); return 1;", tid)
        n_before = len((ORG / "clips.org").read_text())
        chord(d, Keys.ALT, Keys.SHIFT, " ")
        ActionChains(d).send_keys("l").perform(); time.sleep(3)
        new = (ORG / "clips.org").read_text()[n_before:]
        shot(d, "leader-clip-link-toast")
        expect("Keyboard Clipping Field Notes" in new and "which-key" not in new, "leader l files a link-only clip")

        # --- popup keys
        open_popup(d, tid)
        WebDriverWait(d, 15).until(lambda d: len(Select(d.find_element(By.ID, "template")).options) > 1)
        time.sleep(0.4)
        d.execute_script("document.activeElement && document.activeElement.blur()")
        ActionChains(d).send_keys("s").perform()
        expect(d.execute_script("return document.querySelector('input[name=content][value=selection]').checked"), "popup s → Selection")
        d.execute_script("document.activeElement.blur()")
        ActionChains(d).send_keys("l").perform()
        expect(d.execute_script("return document.querySelector('input[name=content][value=none]').checked"), "popup l → Link only")
        d.execute_script("document.activeElement.blur()")
        v0 = Select(d.find_element(By.ID, "template")).first_selected_option.get_attribute("value")
        ActionChains(d).send_keys("t").perform(); time.sleep(0.2)
        v1 = Select(d.find_element(By.ID, "template")).first_selected_option.get_attribute("value")
        expect(v0 != v1 and "Template:" in d.find_element(By.ID, "msg").text, f"popup t rotates ({v0} → {v1})")
        ActionChains(d).send_keys("?").perform(); time.sleep(0.2)
        expect(d.find_element(By.ID, "keyHelp").is_displayed(), "popup ? shows the key help")
        shot(d, "popup-keys-help")
    finally:
        d.quit()
        srv.shutdown()
    (SHOTS / "clipper3-e2e-firefox.json").write_text(json.dumps(results, indent=2))
    log(f"done: {len(results['checks'])} checks passed", json.dumps(results["timings"]))


if __name__ == "__main__":
    main()
