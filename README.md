# Org Web Clipper

Clip web pages, selections, **persistent highlights** and **per-highlight
annotations** from the browser straight into Emacs Org mode, through your own
`org-capture-templates`. An Org-first take on the idea behind Obsidian Web
Clipper (reimplemented, MIT). No `org-protocol`, no AI key, no cloud.

```
 Browser (MV3 extension)                 your machine or VPS
 ┌──────────────────────────┐  HTTPS/HTTP  ┌───────────────────────────┐ emacsclient ┌──────────────────────┐
 │ popup: template, mode,   │  Bearer      │ org-clipper-server (py)   │ --eval      │ Emacs / Doom         │
 │ title, tags, note        ├─────────────►│ GET /templates            ├────────────►│ org-clipper.el       │
 │ highlighter + notes      │  JSON        │ POST /clip  /convert      │ JSON files  │ → org-capture KEY    │
 │ Readability extraction   │              │ HTML → Org with pandoc    │             │ → ~/org/*.org        │
 └──────────────────────────┘              └───────────────────────────┘             └──────────────────────┘
```

* **extension/**: Chrome/Chromium Manifest V3 (Firefox 121+ build included).
  Mozilla Readability is bundled locally for main-content extraction.
* **server/org_clipper_server.py**: Python standard library + `pandoc`.
  Listens on 127.0.0.1, bearer token, CORS only for the extension origin.
* **emacs/org-clipper.el**: `%(org-clipper :field)` for capture templates,
  `org-clipper-add-template`, and the `org-clipper-server-call` entry point.

Why a Python receiver and not an Emacs-native HTTP server: pandoc runs, HTML
cleaning and slow networks never block Emacs; the receiver keeps working (and
reports a clear error) when Emacs is busy or restarting; and Emacs only sees
one short `emacsclient --eval` per clip, with the payload in a mode-600 JSON
file instead of on a command line.

## Features

| | |
|---|---|
| Clip modes | **Article** (Readability main content), **Selection**, **Bookmark** (metadata only), **Highlights** (only your highlights + notes) |
| Metadata | title, author, published, site, description, image, language, domain, favicon, canonical URL (meta, OpenGraph, JSON-LD) |
| Highlighter | 5 colours, persists per URL in `chrome.storage.local`, re-anchored on reload by text quote (text + prefix/suffix), works across links/inline markup and paragraphs |
| Annotations | a note per highlight (on-page editor; Ctrl+Enter saves), shown on hover, exported with the clip |
| Back-links | each highlight gets a `#:~:text=` link that jumps back to it in the browser |
| Templates | any `org-capture-templates` entry you list in `org-clipper-templates`; the popup lists them live from Emacs |
| Interactive templates | `:interactive t` opens the capture buffer in Emacs (prompts, `%?`, refile) |
| Conversion | pandoc HTML→Org; drops div/span/attribute noise, absolute links/images, lazy images, code-block languages, tables, `#+begin_example` comma-escaping, heading levels rebased into your template |
| Shortcuts | Alt+Shift+O open popup, Alt+Shift+K quick clip, Alt+Shift+H highlighter mode, Alt+Shift+Y highlight selection (rebind at `chrome://extensions/shortcuts`) |
| Context menu | Clip page / Clip selection / Bookmark page / Highlight selection / Highlight with a note |
| Preview | popup “Preview” shows the converted Org before filing |

## Install on your computer

1. **Receiver** (needs `python3` ≥ 3.9 and `pandoc`; installs pandoc with apt if missing):

   ```bash
   bash scripts/install-org-clipper.sh            # as your user
   ```

   It copies the receiver to `~/.local/share/org-clipper`, creates
   `~/.config/org-clipper/token` (mode 600, never printed), starts it
   (systemd user unit, or `~/.local/bin/org-clipper-server start` without
   systemd) and builds `dist/org-web-clipper-{chrome,firefox}.zip`.
   Emacs must be running a server (`(server-start)`, Doom: on by default with
   `emacsclient`). Use `--port`, `--prefix`, `--allow-origin` as needed.

2. **Doom config**. `config.el` (no `package!` needed, it is a local file):

   ```elisp
   (use-package! org-clipper
     :load-path "~/.local/share/org-clipper/emacs"
     :commands (org-clipper-server-call org-clipper org-clipper-add-template)
     :config
     (org-clipper-use-example-templates))   ; the four examples below, or your own
   ```

   The `:load-path` form is what was tested. A `packages.el` variant such as
   `(package! org-clipper :recipe (:local-repo "~/apps/org-clipper" :files ("emacs/org-clipper.el")))`
   + `doom sync` should also work from a git checkout, but was not tested here.

3. **Extension**: Chrome/Chromium/Brave/Edge → `chrome://extensions` →
   Developer mode → **Load unpacked** → pick `extension/` (or unzip
   `dist/org-web-clipper-chrome.zip`). The manifest pins the extension ID
   `kjdbnlhlippbdnfaepnohaikmpdidgoj`, which the receiver allows by default.
   Firefox: `about:debugging` → *Load Temporary Add-on* → the firefox zip, grant
   the site permission in `about:addons`, and start the receiver with
   `--allow-any-extension-origin` (Firefox gives each install a random origin).

4. Open the extension **Options**: server URL `http://127.0.0.1:14580`, paste
   the token, **Save** (it tests the connection and lists your templates).

## Writing templates (config.el)

Templates are ordinary `org-capture-templates` entries. Read the clip with
`%(org-clipper FIELD ...)`, then expose the key to the extension. The helper
does both and replaces earlier definitions of the same key:

```elisp
(after! org-clipper
  (org-clipper-add-template
   "wl" "Lore source (Dominion Chains)"
   '(entry (file+headline "~/org/worldbuilding.org" "Sources")
           "* %(org-clipper :title) %(org-clipper :tags \"lore\")
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Quotes\" :highlights)
%(org-clipper :section \"Text\" :body)"
           :empty-lines 1)
   :mode 'selection                ; popup default: article | selection | bookmark | highlights
   :description "Quotes + excerpt into worldbuilding.org"))
```

Or keep your own `(setq org-capture-templates ...)` and just list keys:

```elisp
(setq org-clipper-templates
      '(("wa" "Article")                         ; key must exist in org-capture-templates
        ("wj" "Journal clip" :mode bookmark)
        ("wi" "Edit before filing" :interactive t)))
(setq org-clipper-default-template "wa")
```

Fields (all return strings; empty fields return ""):

| Field | Value |
|---|---|
| `:title :url :site :domain :author :published :description :image :lang :note :mode :words :selection-text` | plain metadata / your popup note |
| `:link` | `[[url][title]]` |
| `:tags [EXTRA…]` | `:a:b:` from the popup, plus EXTRA strings |
| `:tags-list` | `a, b` |
| `:date :date-active :time` | clip time (`org-clipper-timestamp-format`) |
| `:properties` | drawer with URL, SITE, AUTHOR, PUBLISHED, DESCRIPTION, IMAGE, CLIPPED |
| `:content [LEVEL]` | main content as Org, top heading at LEVEL (default `org-clipper-content-level` = 2) |
| `:selection [LEVEL]` | the selection as Org |
| `:body [LEVEL]` | selection in Selection mode, otherwise content |
| `:highlights` | every highlight via `org-clipper-highlight-function` (quote block + Note/Color/Source list) |
| `:highlight-list` | compact `- quote` list with notes as sub-items |
| `:annotations` | only annotated highlights: `- /quote/ :: note` |
| `:highlight-count` | number |
| `:section TITLE FIELD [LEVEL]` | `** TITLE` + FIELD, or nothing when FIELD is empty |
| `:if FIELD PREFIX [SUFFIX]` | PREFIX FIELD SUFFIX, or nothing |

Heading levels are relative to the template: write the entry as `* …` with
sub-sections `** …`; `org-capture` demotes it to the target (date tree, headline).
Clip text is protected from capture expansion: `%?`, `%^{…}` or `%\1` inside a
web page are filed literally. Other knobs: `org-clipper-color-labels`
(e.g. `'(("green" . "idea") ("pink" . "question"))`), `org-clipper-highlight-links`,
`org-clipper-save-buffers` (saves the target file after each clip, good for
Syncthing), and your own `org-clipper-highlight-function`.

### Example templates (`org-clipper-use-example-templates`)

| Key | Label | Target | Mode |
|---|---|---|---|
| `wa` | Article (full page) | `~/org/clips.org` date tree | article: properties, note, Highlights, Content |
| `wb` | Bookmark | `clips.org` → `Bookmarks` | bookmark: link, properties, description, note |
| `wr` | Reading notes (highlights) | `~/org/reading.org` → `Reading notes` | highlights: Highlights + Annotations |
| `ww` | Worldbuilding reference | `~/org/worldbuilding.org` → `References` | selection, **interactive**: opens in Doom for editing (`C-c C-c`) |

All four live under a `w` “Web clips” prefix in `SPC X`.

## VPS (remote Emacs)

`deploy-doom-xpra.sh --org-clipper [--org-clipper-src PATH|GIT_URL]` runs this
installer for the Doom user (system unit `doom-org-clipper.service`, same
`XDG_RUNTIME_DIR` as `doom-xpra.service` so `emacsclient` finds the Emacs
socket) and, with `--public`, adds to the Caddy site:

```caddy
handle_path /clip/* {
    reverse_proxy 127.0.0.1:14580
}
```

Extension server URL: `https://YOUR-DOMAIN/clip`. Without `--public`:
`ssh -L 14580:127.0.0.1:14580 you@vps` and keep `http://127.0.0.1:14580`.

**Why the token and not SSO for `/clip`**: the oauth2-proxy session is a
cookie for your domain; the extension calls the server from its own origin
(service worker / popup), so the cookie isn't sent (`credentials: 'omit'` and
third-party cookie rules), and an expired session would answer with an HTML
redirect to Google instead of JSON. The route therefore sits outside the SSO
gate and is protected by a 256-bit bearer token over HTTPS, compared in
constant time; nothing else on the domain changes (Doom itself stays behind SSO).

## Security notes

* Receiver binds 127.0.0.1 only; reach it via Caddy (HTTPS) or an SSH tunnel.
* Token: `~/.config/org-clipper/token`, mode 600, never logged or printed;
  stored in the extension's `chrome.storage.local` (not synced). Rotate it by
  deleting the file and restarting the receiver.
* CORS: only `chrome-extension://kjdbnlhlippbdnfaepnohaikmpdidgoj` plus any
  `--allow-origin`; requests from web pages are rejected (403) before auth.
* Emacs gets file paths only (`(org-clipper-server-call "req.json" "resp.json")`);
  clip data never becomes Lisp code. Only keys listed in `org-clipper-templates`
  can be triggered. Spool files are mode 600 and deleted after each call.
* Extracted HTML is parsed in an inert document (no script or image loads) and
  sanitised again on the server before pandoc.
* Highlights stay in your browser profile (Options → Export JSON / delete).

## Development and tests

```bash
python3 -m unittest server/tests/test_server.py                 # cleaning, pandoc, HTTP/auth/CORS
emacs --batch -Q -L emacs -L emacs/test -l org-clipper-test -f ert-run-tests-batch-and-exit
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e.mjs /tmp/shots   # real Chromium + live Emacs
python3 scripts/build-extension.py                                # dist/*.zip
```

`scripts/e2e.mjs` loads the unpacked extension in Chromium, highlights text by
mouse drag and by selection, writes annotations through the on-page editor,
reloads to check persistence, clips Wikipedia and the Org manual through the
popup with `wr`, `ww` (interactive) and `wa`, quick-clips a bookmark, and
screenshots the popup and the Doom frame.

## Known gaps vs Obsidian Web Clipper

No template triggers by URL, no `{{var|filter}}` pipeline (use Elisp in
`%(...)` instead), no reader mode or side panel, no AI interpreter, no
undo/redo for highlights, highlights on dynamic pages may not re-anchor if the
text changes. See `docs/obsidian-clipper-study.md` for the study of the original.
