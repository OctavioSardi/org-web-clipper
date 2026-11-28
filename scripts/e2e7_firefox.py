#!/usr/bin/env python3
"""v0.7 end-to-end test of the Firefox build: images saved locally (Selenium + geckodriver, Firefox ESR).

Same set-up as scripts/e2e7.mjs: an isolated receiver that may fetch images from the local image site
only (--image-allow-host).  Template opt-in (org-attach) with the login-only image fetched by the
browser (409 fallback, cookies), popup toggle on a standalone-file template ([[file:attachments/..]]),
the offline queue (images downloaded at delivery) and a reader-view clip.
Usage: python3 scripts/e2e7_firefox.py [shots-dir]
"""
import hashlib
import http.server
import json
import os
import re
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
ORG = base.ORG
RPORT, IPORT = 14596, 8773
PAGE = f"http://127.0.0.1:{IPORT}/images.html"
IMG = ROOT / "scripts/e2e-site/img"
results = {"checks": []}
TMP = Path(tempfile.mkdtemp(prefix="ocl7ff-"))
TOKEN = "e2e7ff-" + secrets.token_hex(8)
(TMP / "token").write_text(TOKEN + "\n")
(TMP / "token").chmod(0o600)
STATE = TMP / "state"
SPOOL = STATE / "org-clipper/spool"
ext_call = base.ext_call
procs = {}
hits = {}
H = {k: hashlib.sha256((IMG / f).read_bytes()).hexdigest()[:16] + "." + f.rsplit(".", 1)[1]
     for k, f in (("diagram", "diagram.png"), ("photo", "photo.jpg"), ("secret", "secret.png"))}


def log(*a):
    print("[ff-e2e7]", *a, flush=True)


def expect(cond, what):
    if not cond:
        raise AssertionError("expectation failed: " + what)
    log("ok:", what)
    results["checks"].append(what)


def elisp(form):
    return subprocess.run(["emacsclient", "--eval", form], capture_output=True, text=True, timeout=8).stdout.strip()


class Site(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        p = self.path.split("?")[0]
        hits[p] = hits.get(p, 0) + 1
        if p.endswith(".html"):
            html = (ROOT / "scripts/e2e-site/images.html").read_text().replace("RECEIVER_PROBE", f"http://127.0.0.1:{RPORT}/health")
            b = html.encode()
            self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Set-Cookie", "ocl_e2e=ok; Path=/"); self.send_header("Content-Length", str(len(b))); self.end_headers()
            self.wfile.write(b); return
        if p == "/img/huge.png":
            b = (IMG / "diagram.png").read_bytes().ljust(6 * 1024 * 1024, b"\0")
        elif p == "/img/fake.png":
            b = b"<html>not an image</html>"
        elif p == "/img/secret.png" and not re.search(r"(^|;\s*)ocl_e2e=ok", self.headers.get("Cookie") or ""):
            self.send_response(403); self.end_headers(); return
        else:
            f = IMG / ("diagram.png" if p == "/img/diagram-copy.png" else os.path.basename(p))
            if not p.startswith("/img/") or not f.exists():
                self.send_response(404); self.end_headers(); return
            b = f.read_bytes()
        self.send_response(200); self.send_header("Content-Type", "image/jpeg" if p.endswith(".jpg") else "image/png")
        self.send_header("Content-Length", str(len(b))); self.end_headers()
        try:
            self.wfile.write(b)
        except (BrokenPipeError, ConnectionResetError):
            pass   # the receiver stops reading a too-large image


def start_receiver():
    env = dict(os.environ, XDG_STATE_HOME=str(STATE))
    procs["r"] = subprocess.Popen(
        [sys.executable, str(ROOT / "server/org_clipper_server.py"), "--port", str(RPORT), "--token-file", str(TMP / "token"),
         "--elisp", str(ROOT / "emacs/org-clipper.el"), "--spool", str(SPOOL), "--image-allow-host", f"127.0.0.1:{IPORT}",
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
        p.terminate(); p.wait(5)


def wait_for(fn, what, timeout=40):
    t0 = time.time()
    while True:
        v = fn()
        if v:
            return v
        if time.time() - t0 > timeout:
            raise AssertionError("timed out: " + what)
        time.sleep(0.3)


def read(rel):
    try:
        return (ORG / rel).read_text()
    except OSError:
        return ""


def entries():
    return [e for e in re.split(r"^(?=\*\* )", read("clips.org"), flags=re.M) if e.startswith("** ")]


TPL = r'''(progn
  (org-clipper-add-template "e7a" "E2E7 article + images"
    '(entry (file+headline "~/org/clips.org" "E2E7") "* %(org-clipper :title)\n%(org-clipper :properties)\n%(org-clipper :section \"Content\" :body)")
    :include-content 'full :save-images t :reader-tag nil)
  (org-clipper-add-template "e7n" "E2E7 standalone"
    '(entry (file "~/org/clips.org") "* %(org-clipper :title)\n%(org-clipper :properties)\n%(org-clipper :section \"Content\" :body)")
    :include-content 'full :reader-tag nil :destination '(directory "~/org/clips/"))
  "ok")'''
UNTPL = '''(progn (dolist (k '("e7a" "e7n")) (setq org-clipper-templates (assoc-delete-all k org-clipper-templates) org-capture-templates (assoc-delete-all k org-capture-templates))) "ok")'''


def check_attach(e, what):
    m = re.search(r"^\s*:ID:\s+(\S+)", e, re.M)
    expect(bool(m), what + ": entry has an org-attach ID")
    d = Path(json.loads(elisp(f'(let ((default-directory "{ORG}/")) (expand-file-name (org-attach-dir-from-id "{m.group(1)}")))')))
    for k, h in H.items():
        expect(f"[[attachment:{h}]]" in e, f"{what}: {k} linked as attachment:{h}")
        expect((d / h).exists(), f"{what}: {k} file in the attach dir")
    expect(f"[[http://127.0.0.1:{IPORT}/img/huge.png]]" in e, what + ": too-large image keeps its web link")
    expect(f"[[http://127.0.0.1:{RPORT}/health]]" in e, what + ": private-address image keeps its web link")
    expect(len(list(d.iterdir())) == 3, what + ": 3 files (dedupe by hash)")


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    subprocess.run([str(ROOT / "scripts/reset-e2e-org.sh")], check=True, capture_output=True)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", IPORT), Site)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    start_receiver()
    elisp(f'(load "{ROOT}/emacs/org-clipper.el" nil t)')
    elisp(TPL)
    d = base.driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        d.install_addon(str(base.XPI), temporary=True)
        time.sleep(1.5)
        ext = base.open_ext_tab(d, "/options/options.html")
        ext_call(d, ext, "await chrome.storage.local.set({settings: {serverUrl: a[0], token: a[1]}}); return true;",
                 f"http://127.0.0.1:{RPORT}", TOKEN)
        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, ext, d.current_url)

        def quick(key):
            return ext_call(d, ext, "const bg = await chrome.runtime.getBackgroundPage();"
                            "const s = (await chrome.storage.local.get('settings')).settings;"
                            "await chrome.storage.local.set({settings: {...s, quickTemplate: a[1]}});"
                            "const r = await bg.quickClip(await chrome.tabs.get(a[0])); return JSON.parse(JSON.stringify(r));", tid, key)

        # 1. template opt-in + org-attach + cookie fallback
        r = quick("e7a")
        expect(r.get("ok"), "quick clip with e7a filed: " + str(r.get("error") or r.get("file")))
        expect((r.get("images") or {}).get("saved") == 3, "3 images saved: " + json.dumps(r.get("images")))
        expect(hits.get("/img/secret.png", 0) >= 2, "login-only image: receiver got 403, the browser fetched it with cookies")
        check_attach(entries()[0], "attach")
        expect(not [p for p in SPOOL.iterdir() if p.name.startswith("img-")], "receiver spool is empty")

        # 2. popup toggle on a standalone template
        base.popup(d, tid)
        Select(d.find_element(By.ID, "template")).select_by_value("e7n")
        time.sleep(0.6)
        cb = d.find_element(By.ID, "o_save_images")
        expect(not cb.is_selected(), "Save images is off for e7n")
        cb.click()
        t = d.find_element(By.ID, "title"); t.clear(); t.send_keys("E2E7 Firefox standalone")
        d.find_element(By.ID, "clip").click()
        WebDriverWait(d, 60).until(lambda d: re.search(r"msg (ok|err|warn)", d.find_element(By.ID, "msg").get_attribute("class")))
        msg = d.find_element(By.ID, "msg").text
        expect(msg.startswith("Clipped") and "3 images saved locally" in msg, "popup: " + msg)
        d.save_screenshot(str(SHOTS / "clipper7-ff-popup.png"))
        d.close(); d.switch_to.window(page)
        files = list((ORG / "clips").glob("*.org"))
        expect(len(files) == 1, "standalone file in ~/org/clips/")
        text = files[0].read_text()
        for k, h in H.items():
            expect(f"[[file:attachments/{h}]]" in text and (ORG / "clips/attachments" / h).exists(), f"standalone: {k} -> file:attachments/{h}")

        # 3. queue
        stop_receiver()
        before = hits.get("/img/photo.jpg", 0)
        r = quick("e7a")
        expect(r.get("queued"), "receiver down: queued")
        start_receiver()
        ext_call(d, ext, "const bg = await chrome.runtime.getBackgroundPage(); await bg.oclQueueProcess({force: true}); return true;")
        wait_for(lambda: len(entries()) == 2, "queued clip delivered")
        expect(hits.get("/img/photo.jpg", 0) > before, "images downloaded at delivery time")
        check_attach(entries()[1], "queued")

        # 4. reader view
        ext_call(d, ext, "const bg = await chrome.runtime.getBackgroundPage(); await bg.toggleReader(await chrome.tabs.get(a[0])); return true;", tid)
        wait_for(lambda: d.execute_script("return !!document.querySelector('org-clipper-reader')"), "reader view on", 10)
        r = quick("e7a")
        expect(r.get("ok") and (r.get("images") or {}).get("saved", 0) + (r.get("images") or {}).get("reused", 0) == 3,
               "reader-view clip saved its images")
        check_attach(entries()[2], "reader view")
        results["ok"] = True
    except Exception as e:  # noqa: BLE001
        results["ok"] = False
        results["error"] = repr(e)
        log("FAIL", repr(e))
        try:
            d.save_screenshot(str(SHOTS / "clipper7-ff-fail.png"))
        except Exception:
            pass
    finally:
        elisp(UNTPL)
        d.quit()
        stop_receiver()
        srv.shutdown()
        (SHOTS / "e2e7-firefox-results.json").write_text(json.dumps(results, indent=2))
        log(f"PASS ({len(results['checks'])} checks)" if results.get("ok") else "FAIL")
    sys.exit(0 if results.get("ok") else 1)


if __name__ == "__main__":
    main()
