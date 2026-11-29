#!/usr/bin/env python3
"""v0.10.1 end-to-end test of the Firefox build (Selenium + geckodriver, Firefox ESR). No Emacs.
  A. Downloads subfolder: the Options field takes a nested path (bad ones refused), a clip lands in Downloads/org/inbox/...
  B. Server mode against a REMOTE https URL: the real receiver (fake emacsclient) behind a TLS reverse proxy that answers to
     the host name vps.test; the extension asks for access to that origin, sends the Bearer token, the receiver accepts the
     moz-extension origin; a clip while the proxy answers 503 is queued and filed exactly once afterwards; no token in any log
Usage: python3 scripts/e2e12_firefox.py [shots-dir]
"""
import http.server
import os
import secrets
import subprocess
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
SHOTS = Path(sys.argv[1] if len(sys.argv) > 1 else "/workspace/shots") / "v0101-firefox"
SPORT = 8780
PAGE = f"http://127.0.0.1:{SPORT}/article.html"
TMP = Path(tempfile.mkdtemp(prefix="ocl12ff-"))
DL = TMP / "downloads"
DL.mkdir()
results = {"checks": []}
ext_call = base.ext_call
YMD = date.today().strftime("%Y%m%d")


def log(*a):
    print("[ff-e2e12]", *a, flush=True)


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
    o.set_preference("network.dns.localDomains", "vps.test")
    o.accept_insecure_certs = True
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


ALIAS, RPORT, PPORT = "vps.test", 14595, 14594
TOKEN = "e2e12ff-" + secrets.token_hex(24)
PROCS = []


def lines(p):
    return [json.loads(l) for l in Path(p).read_text().splitlines() if l.strip()] if Path(p).exists() else []


def start_backend():
    tokenfile = TMP / "token"; tokenfile.write_text(TOKEN + "\n"); tokenfile.chmod(0o600)
    env = dict(os.environ, XDG_STATE_HOME=str(TMP / "state"), FAKE_EMACS_LOG=str(TMP / "emacs.jsonl"))
    PROCS.append(subprocess.Popen(["python3", str(ROOT / "server/org_clipper_server.py"), "--port", str(RPORT), "--token-file", str(tokenfile),
        "--base-path", "/org-clipper", "--emacsclient", str(ROOT / "scripts/fake-emacsclient.py"), "--spool", str(TMP / "state/spool"),
        "--allow-origin", "moz-extension://" + base.UUID, "-v"], env=env, stderr=open(TMP / "receiver.log", "a")))
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(TMP / "k.pem"), "-out", str(TMP / "c.pem"), "-days", "2",
                    "-subj", f"/CN={ALIAS}", "-addext", f"subjectAltName=DNS:{ALIAS}"], check=True, capture_output=True)
    PROCS.append(subprocess.Popen(["python3", str(ROOT / "scripts/tls_proxy.py"), str(PPORT), str(RPORT), str(TMP / "c.pem"), str(TMP / "k.pem"),
        str(TMP / "proxy.jsonl"), str(TMP / "fail")], stdout=open(TMP / "proxy.log", "a"), stderr=subprocess.STDOUT))
    import urllib.request
    def up():
        try:
            return urllib.request.urlopen(f"http://127.0.0.1:{RPORT}/org-clipper/health", timeout=2).status == 200
        except OSError:
            return False
    wait_for(up, "receiver starts", 20)
    wait_for(lambda: "proxy ready" in (TMP / "proxy.log").read_text(), "proxy starts", 20)


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", SPORT), Site)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        start_backend()
    except BaseException:
        for p in PROCS:
            p.kill()
        raise
    d = driver()
    try:
        results["firefox"] = d.capabilities.get("browserVersion")
        d.install_addon(str(base.XPI), temporary=True)
        onb = wait_for(lambda: next((h for h in d.window_handles if (d.switch_to.window(h) or True) and "onboarding" in d.current_url), None),
                       "the onboarding tab opens on install", 15)
        d.switch_to.window(onb)
        WebDriverWait(d, 10).until(lambda d: d.find_element(By.ID, "useDownloads").is_displayed())
        d.find_element(By.ID, "useDownloads").click()
        WebDriverWait(d, 10).until(lambda d: d.find_element(By.ID, "done").is_displayed())

        # ---------------------------------------------------------------- A. Downloads subfolder
        opts = base.open_ext_tab(d, "/options/options.html")
        WebDriverWait(d, 10).until(lambda d: d.find_element(By.ID, "dlDirBox").is_displayed())
        expect(d.find_element(By.ID, "localDownloadsDir").get_attribute("value") == "org-clips", "Options: the Downloads subfolder field is shown on Firefox, default org-clips")
        f = d.find_element(By.ID, "localDownloadsDir"); f.clear(); f.send_keys("../../etc")
        time.sleep(0.3)
        expect("not allowed" in d.find_element(By.ID, "localResult").text, "a path with .. is flagged: " + d.find_element(By.ID, "localResult").text[:60])
        f.clear(); f.send_keys("/org//inbox/")
        d.find_element(By.ID, "saveLocal").click()
        wait_for(lambda: ext_call(d, opts, "return (await chrome.storage.local.get('settings')).settings.localDownloadsDir;") == "org/inbox", "saved cleaned: org/inbox")
        expect(d.find_element(By.ID, "dlDirPath").text == "Downloads/org/inbox", "the Syncthing path shown: " + d.find_element(By.ID, "dlDirPath").text)
        d.save_screenshot(str(SHOTS / "options-subfolder.png"))

        page = base.open_page(d, PAGE)
        tid = base.tab_id(d, opts, PAGE)
        d.switch_to.window(page)
        base.send(d, opts, tid, {"type": "ocl:reader", "on": True})
        d.switch_to.window(page)
        wait_for(lambda: d.find_elements(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-top"), "reader view opens")
        d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-top [data-k=cap]").click()
        wait_for(lambda: d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet").is_displayed(), "the capture sheet opens")
        wait_for(lambda: "org/inbox" in d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=destchip]").text, "sheet shows the subfolder")
        chip = d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=destchip]").text
        expect("Downloads/org/inbox" in chip and d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=dlcopy]").is_displayed(), "sheet: " + chip + ", with Copy path")
        d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=clippage]").click()
        got = wait_for(lambda: next((k for k in files() if k.startswith("org/inbox/clips/") and "keyboard-clipping-field-notes" in k), None), "the clip is downloaded into the subfolder", 30)
        expect(True, "the clip landed in Downloads/" + got)
        base.send(d, opts, tid, {"type": "ocl:reader", "on": False})

        # ---------------------------------------------------------------- B. remote https server
        remote = f"https://{ALIAS}:{PPORT}/org-clipper"
        acc = ext_call(d, opts, "return await chrome.permissions.contains({origins: [a[0] + '/*']});", f"https://{ALIAS}:{PPORT}")
        log("host access for the remote origin before any request:", acc)
        ext_call(d, opts, "await oclSaveSettings({mode: 'server', serverUrl: '', token: ''}); return true;")
        d.switch_to.window(opts); d.get(base.BASE + "/options/options.html")
        WebDriverWait(d, 10).until(lambda d: d.find_element(By.ID, "serverUrl").is_displayed())
        u = d.find_element(By.ID, "serverUrl"); u.clear(); u.send_keys(remote + "/")
        t = d.find_element(By.ID, "token"); t.clear(); t.send_keys(TOKEN)
        d.find_element(By.ID, "save").click()
        WebDriverWait(d, 40).until(lambda d: re.search(r"OK ·|Cannot reach|not allowed|HTTP|error", d.find_element(By.ID, "result").text, re.I))
        res = d.find_element(By.ID, "result").text
        expect(res.startswith("OK · 2 template(s)"), "Save + test against the remote https URL: " + res[:70])
        expect(d.find_element(By.ID, "serverUrl").get_attribute("value") == remote, "stored without the trailing slash")
        d.save_screenshot(str(SHOTS / "options-server-remote.png"))
        pl = lines(TMP / "proxy.jsonl")
        expect(pl and all(l["host"] == f"{ALIAS}:{PPORT}" and l["path"].startswith("/org-clipper/") for l in pl), f"requests reached the proxy under /org-clipper by host name ({len(pl)})")
        expect(all(l["auth"] == "Bearer" and l["has_token"] for l in pl if "/templates" in l["path"]), "the Bearer token was sent")
        origins = {l["origin"] for l in pl}
        log("Origin headers the proxy saw:", origins)

        d.switch_to.window(page)
        base.send(d, opts, tid, {"type": "ocl:reader", "on": True})
        d.switch_to.window(page)
        wait_for(lambda: d.find_elements(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-top"), "reader view opens (server mode)")
        d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-top [data-k=cap]").click()
        wait_for(lambda: len(d.find_elements(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=tpl] option")) >= 2, "the sheet lists the remote receiver's templates")
        (TMP / "fail").write_text("1")
        d.find_element(By.CSS_SELECTOR, "org-clipper-reader .ocl-r-sheet [data-k=clippage]").click()
        wait_for(lambda: len(ext_call(d, opts, "return (await chrome.storage.local.get('queue:index'))['queue:index'] || [];")) == 1, "with the receiver down the clip is queued", 30)
        expect(not lines(TMP / "emacs.jsonl"), "nothing reached Emacs yet")
        (TMP / "fail").unlink()
        ext_call(d, opts, "await chrome.runtime.sendMessage({type: 'queue', action: 'retry_all'}); return true;")
        wait_for(lambda: lines(TMP / "emacs.jsonl"), "the queued clip is filed once the proxy is back", 40)
        time.sleep(1.5)
        filed = lines(TMP / "emacs.jsonl")
        expect(len(filed) == 1 and "Keyboard Clipping Field Notes" in (filed[0]["title"] or ""), "filed exactly once: " + json.dumps(filed))
        leaked = [n for n in ("proxy.jsonl", "receiver.log", "proxy.log", "emacs.jsonl") if (TMP / n).exists() and TOKEN in (TMP / n).read_text()]
        expect(not leaked, "the token is in none of the logs")
        log("ALL OK:", len(results["checks"]), "checks")
    finally:
        d.quit()
        for p in PROCS:
            p.kill()


if __name__ == "__main__":
    main()
