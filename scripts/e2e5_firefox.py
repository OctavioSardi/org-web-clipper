#!/usr/bin/env python3
"""v0.5 end-to-end test of the Firefox build: the offline queue (Selenium + geckodriver, Firefox ESR).

Same story as scripts/e2e5.mjs: an isolated receiver behind scripts/lossy_proxy.py is stopped, clips
(selection, full page, link via the popup, link via the leader key) are queued, the receiver is
started again and the clips arrive exactly once in order; then the lost-response case.
(Touch emulation is Chromium-only: the phone chip is covered by e2e5.mjs.)
Usage: python3 scripts/e2e5_firefox.py [shots-dir]
"""
import functools
import http.server
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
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
RPORT, PPORT = 14593, 14594
PAGE = "http://127.0.0.1:8769/article.html"
results = {"checks": []}
TMP = Path(tempfile.mkdtemp(prefix="ocl5ff-"))
TOKEN = "e2e5ff-" + secrets.token_hex(8)
(TMP / "token").write_text(TOKEN + "\n")
(TMP / "token").chmod(0o600)
STATE = TMP / "state"
LEDGER = STATE / "org-clipper" / "clip-ids.json"
ext_call = base.ext_call
procs = {}


def log(*a):
    print("[ff-e2e5]", *a, flush=True)


def expect(cond, what):
    if not cond:
        raise AssertionError("expectation failed: " + what)
    log("ok:", what)
    results["checks"].append(what)


def elisp(form):
    return subprocess.run(["emacsclient", "--eval", form], capture_output=True, text=True, timeout=5).stdout.strip()


def start_receiver():
    env = dict(os.environ, XDG_STATE_HOME=str(STATE))
    procs["r"] = subprocess.Popen(
        [sys.executable, str(ROOT / "server/org_clipper_server.py"), "--port", str(RPORT), "--token-file", str(TMP / "token"),
         "--elisp", str(ROOT / "emacs/org-clipper.el"), "--spool", str(STATE / "org-clipper/spool"),
         "--allow-origin", base.BASE, "-v"], env=env, stdout=subprocess.DEVNULL, stderr=open(TMP / "receiver.log", "a"))
    for _ in range(60):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{RPORT}/health", timeout=1).read()
            return
        except Exception:
            time.sleep(0.1)
    raise RuntimeError("receiver did not start")


def stop_receiver():
    p = procs.pop("r", None)
    if p:
        p.terminate()
        p.wait(10)


def ctl(q):
    return json.load(urllib.request.urlopen(f"http://127.0.0.1:{PPORT}/__ctl?{q}", timeout=5))


def read_clips():
    try:
        return (ORG / "clips.org").read_text()
    except OSError:
        return ""


def wait_for(fn, what, timeout=40):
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
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8769), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    subprocess.run([str(ROOT / "scripts/reset-e2e-org.sh")], check=True, capture_output=True)
    time.sleep(0.3)
    srv = serve_site()
    start_receiver()
    procs["p"] = subprocess.Popen([sys.executable, str(ROOT / "scripts/lossy_proxy.py"), str(PPORT), str(RPORT)])
    d = base.driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        d.install_addon(str(base.XPI), temporary=True)
        time.sleep(1.5)
        ext = base.open_ext_tab(d, "/options/options.html")
        ext_call(d, ext, "await chrome.storage.local.set({settings: {serverUrl: a[0], token: a[1]}}); return true;",
                 f"http://127.0.0.1:{PPORT}", TOKEN)
        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, ext, d.current_url)

        def queue():
            return ext_call(d, ext, "return ((await chrome.storage.local.get('queue:index'))['queue:index'] || []).map(x => ({title: x.title, kind: x.kind, attempts: x.attempts, state: x.state}));")

        def badge():
            return ext_call(d, ext, "return await chrome.action.getBadgeText({});")

        def popup_open():
            h = base.open_ext_tab(d, f"/popup/popup.html?tab={tid}")
            d.set_window_size(430, 900)
            WebDriverWait(d, 30).until(lambda d: d.execute_script(
                "const s = document.getElementById('template'); return !s.disabled && s.options.length > 0 && !!s.value;"))
            return h

        def popup_msg():
            WebDriverWait(d, 60).until(lambda d: re.search(r"msg (ok|err|warn)", d.find_element(By.ID, "msg").get_attribute("class")))
            return d.find_element(By.ID, "msg").get_attribute("class"), d.find_element(By.ID, "msg").text

        def popup_clip(title, content):
            popup_open()
            time.sleep(0.8)   # let the popup finish its own initial selection / full-page choice
            Select(d.find_element(By.ID, "template")).select_by_value("wa")
            d.execute_script(f"document.querySelector('input[name=content][value={content}]').click()")
            WebDriverWait(d, 5).until(lambda d: d.execute_script(
                f"return document.querySelector('input[name=content][value={content}]').checked"))
            t = d.find_element(By.ID, "title"); t.clear(); t.send_keys(title)
            d.find_element(By.ID, "clip").click()
            cls, text = popup_msg()
            return cls, text

        def close_popup():
            d.close(); d.switch_to.window(page)

        def retry_now():
            popup_open()
            d.find_element(By.ID, "queueRetry").click()

        # 0. warm-up
        base.select_text(d, "Emacs users live on the keyboard.")
        cls, text = popup_clip("E2E5 warmup", "selection")
        expect(text.startswith("Clipped") and "msg ok" in cls, "receiver up: clip filed at once, message unchanged: " + text)
        expect(read_clips().count("E2E5 warmup") == 1 and not queue() and badge() == "", "filed once, nothing queued, no badge")
        close_popup()

        # 1. receiver stopped
        stop_receiver()
        log("receiver stopped")
        titles = ["E2E5 one selection", "E2E5 two full page", "E2E5 three link"]
        for title, kind in zip(titles, ["selection", "full", "none"]):
            if kind == "selection":
                base.select_text(d, "The leader key opens a small menu of single keys")
            cls, text = popup_clip(title, kind)
            expect("msg warn" in cls and "Saved to the queue" in text, f"popup {kind} clip while the receiver is down is queued")
            if kind == "none":
                d.save_screenshot(str(SHOTS / "clipper5-firefox-popup-queued.png"))
                expect(d.find_element(By.ID, "queueBox").is_displayed() and "3 clips waiting" in d.find_element(By.ID, "queueText").text,
                       'popup shows "3 clips waiting"')
            close_popup()
        expect(badge() == "3", "toolbar badge shows 3")
        d.execute_script("document.title = 'E2E5 four leader'")
        ActionChains(d).key_down(Keys.ALT).key_down(Keys.SHIFT).send_keys(" ").key_up(Keys.SHIFT).key_up(Keys.ALT).perform()
        wait_for(lambda: base.send(d, ext, tid, {"type": "ocl:keystate"}).get("wkMode") == "menu", "leader menu opens")
        time.sleep(0.5)
        ActionChains(d).send_keys("l").perform()
        wait_for(lambda: len(queue()) == 4, "leader clip queued")
        ks = wait_for(lambda: (lambda k: k if "Queued" in k.get("toast", "") else None)(base.send(d, ext, tid, {"type": "ocl:keystate"})), "queued toast", 8)
        expect("Queued (4 waiting)" in ks["toast"], "leader key clip: toast says " + ks["toast"][:40])
        expect(badge() == "4", "leader key clip queued, badge shows 4")
        d.save_screenshot(str(SHOTS / "clipper5-firefox-leader-toast.png"))
        expect([q["title"] for q in queue()] == titles + ["E2E5 four leader"], "queue holds the clips in the order they were made")
        expect([q["kind"] for q in queue()] == ["selection", "full page", "link", "link"], "kinds: selection, full page, link, link: " + str([q["kind"] for q in queue()]))
        expect(all(read_clips().count(t) == 0 for t in titles), "nothing was filed while the receiver was down")
        time.sleep(1)
        ActionChains(d).send_keys(Keys.ESCAPE).perform()

        # 2. leader q overlay lists them
        ActionChains(d).key_down(Keys.ALT).key_down(Keys.SHIFT).send_keys(" ").key_up(Keys.SHIFT).key_up(Keys.ALT).perform()
        wait_for(lambda: base.send(d, ext, tid, {"type": "ocl:keystate"}).get("wkMode") == "menu", "leader menu opens")
        ActionChains(d).send_keys("q").perform()
        ks = wait_for(lambda: (lambda k: k if k.get("wkMode") == "queue" and k.get("queueItems") == 4 else None)(
            base.send(d, ext, tid, {"type": "ocl:keystate"})), "leader q overlay lists 4 clips", 10)
        expect(ks["queueItems"] == 4, "leader q: overlay lists the 4 queued clips")
        d.save_screenshot(str(SHOTS / "clipper5-firefox-leader-queue.png"))
        ActionChains(d).send_keys(Keys.ESCAPE).perform()

        # 3. receiver back: delivered exactly once, in order
        start_receiver()
        log("receiver started")
        retry_now()
        wait_for(lambda: len(queue()) == 0, "queue drains", 120)
        close_popup()
        clips = read_clips()
        all_titles = titles + ["E2E5 four leader"]
        expect(all(clips.count(t) == 1 for t in all_titles), "each of the 4 clips is in clips.org exactly once")
        pos = [clips.index(t) for t in all_titles]
        expect(pos == sorted(pos), "and in the order they were made: " + " < ".join(map(str, pos)))
        expect(badge() == "" and not queue(), "badge cleared, queue empty")

        # 4. lost response
        ctl("lose=1")
        base.select_text(d, "Highlights are the heart of reading notes")
        cls, text = popup_clip("E2E5 seven lost answer", "selection")
        expect("msg warn" in cls, "lost answer: the extension saw a failure and queued the clip: " + text[:70])
        expect(read_clips().count("E2E5 seven lost answer") == 1, "but the clip WAS filed once")
        expect(len(queue()) == 1, "and it waits in the queue")
        close_popup()
        retry_now()
        wait_for(lambda: len(queue()) == 0, "retry delivered")
        close_popup()
        st = ctl("stats")
        expect(st["lost"] == 1, f"proxy dropped {st['lost']} answer, the retry reached the receiver")
        expect(read_clips().count("E2E5 seven lost answer") == 1, "after the retry: still exactly ONE heading (receiver ledger: duplicate)")

        # 5. ledger gone: Emacs remembers the clip id
        stop_receiver(); LEDGER.unlink(missing_ok=True); start_receiver()
        ctl("lose=1")
        base.select_text(d, "Rotating through them with one key")
        cls, text = popup_clip("E2E5 eight lost answer, no ledger", "selection")
        expect("msg warn" in cls and read_clips().count("E2E5 eight lost answer, no ledger") == 1, "second lost answer: queued, filed once")
        close_popup()
        stop_receiver(); LEDGER.unlink(missing_ok=True); start_receiver()
        retry_now()
        wait_for(lambda: len(queue()) == 0, "retry delivered (no ledger)")
        close_popup()
        expect(read_clips().count("E2E5 eight lost answer, no ledger") == 1, "receiver ledger wiped: Emacs recognised the clip id, still ONE heading")
        expect(elisp("(recursion-depth)") == "0", "Emacs not left in a prompt")
    finally:
        d.quit()
        srv.shutdown()
        for k in ("p", "r"):
            p = procs.pop(k, None)
            if p:
                p.terminate()
        shutil.rmtree(TMP, ignore_errors=True)
    (SHOTS / "queue-e2e-firefox.json").write_text(json.dumps(results, indent=2))
    log(f"PASS {len(results['checks'])} checks")


if __name__ == "__main__":
    main()
