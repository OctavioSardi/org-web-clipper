#!/usr/bin/env python3
"""A stand-in for emacsclient for tests of the real receiver (server/org_clipper_server.py) without Emacs.
Answers the receiver's request file like org-clipper-server-call would, and appends every clip it was handed to
$FAKE_EMACS_LOG (one JSON object per line: title, clip_id, template; never the token: the receiver does not pass it on)."""
import json
import os
import re
import sys

form = sys.argv[-1]
if form == "(progn t)":
    print("t")
    sys.exit(0)
req, resp = re.findall(r'"([^"]+\.json)"', form)[-2:]
r = json.load(open(req))
op = r["op"]
if op == "templates":
    out = {"ok": True, "emacs": "fake", "default": "wa", "templates": [
        {"key": "wa", "label": "Article (fake Emacs)", "description": "stub"}, {"key": "wb", "label": "Bookmark (fake Emacs)"}]}
elif op == "tags":
    out = {"ok": True, "tags": ["inbox"], "agenda": True, "limit": 500}
elif op == "destinations":
    out = {"ok": True, "files": [], "dirs": [], "op": op}
else:
    d = r.get("data", {})
    log = os.environ.get("FAKE_EMACS_LOG")
    if log:
        with open(log, "a") as f:
            f.write(json.dumps({"title": d.get("title"), "clip_id": d.get("clip_id") or r.get("clip_id"), "template": d.get("template")}) + "\n")
    out = {"ok": True, "file": "~/org/inbox/clips.org", "heading": d.get("title")}
json.dump(out, open(resp, "w"))
