#!/usr/bin/env python3
"""Test helper for the 0.5 e2e runs: a tiny HTTP proxy in front of org-clipper-server.

  * target down            -> the connection is dropped (what an unreachable VPS looks like)
  * /__ctl?lose=N          -> the next N POST .../clip are forwarded and filed, but the answer is
                              never sent (connection closed): the "lost response" case
  * /__ctl?stats           -> {"clips": forwarded POST /clip count, "lost": dropped answers}

Usage: lossy_proxy.py LISTEN_PORT TARGET_PORT
"""
import http.client
import json
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

LISTEN, TARGET = int(sys.argv[1]), int(sys.argv[2])
state = {"lose": 0, "clips": 0, "lost": 0}
lock = threading.Lock()


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"   # a fresh connection per request: no silent retry by the browser

    def log_message(self, *a):
        pass

    def _drop(self):
        self.close_connection = True
        try:
            self.connection.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.connection.close()

    def _handle(self):
        u = urlsplit(self.path)
        if u.path == "/__ctl":
            q = parse_qs(u.query)
            with lock:
                if "lose" in q:
                    state["lose"] = int(q["lose"][0])
                out = json.dumps(state).encode()
            self.send_response(200); self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)
            return
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else None
        try:
            c = http.client.HTTPConnection("127.0.0.1", TARGET, timeout=120)
            hdrs = {k: v for k, v in self.headers.items() if k.lower() not in ("host", "connection", "content-length")}
            c.request(self.command, self.path, body=body, headers=hdrs)
            r = c.getresponse()
            data = r.read()
        except OSError:
            return self._drop()
        is_clip = self.command == "POST" and u.path.endswith("/clip")
        if is_clip:
            with lock:
                state["clips"] += 1
                if state["lose"] > 0:
                    state["lose"] -= 1
                    state["lost"] += 1
                    return self._drop()
        self.send_response(r.status)
        for k, v in r.getheaders():
            if k.lower() not in ("transfer-encoding", "connection", "content-length", "server", "date"):
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_OPTIONS = _handle


ThreadingHTTPServer(("127.0.0.1", LISTEN), H).serve_forever()
