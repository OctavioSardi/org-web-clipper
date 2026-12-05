# Org Web Clipper

Clip web pages, selections, **persistent highlights** and **per-highlight
annotations** from the browser into Org mode files. An Org-first take on the
idea behind Obsidian Web Clipper (reimplemented, MIT). No `org-protocol`, no AI
key, no cloud.

**Local first (0.9):** the extension converts the page to Org itself and writes
`.org` files into a folder you pick, or into your Downloads folder. You do not
need a server, Emacs, pandoc or a token. If you run Emacs (on this machine or a
VPS), **Server mode** is the advanced option: each clip goes through your own
`org-capture-templates`, with Elisp, image saving and your agenda's tags.

Chrome/Chromium (desktop, and **Vivaldi on Android**) and Firefox builds;
Gruvbox by default and a full [theme system](#themes-and-appearance)
(Catppuccin, Nord, Dracula, Solarized, Tokyo Night, or your own).

Repository: <https://github.com/OctavioSardi/org-web-clipper>

| First run: where should clips go? | Popup in Local mode | Local templates editor (live preview) |
|---|---|---|
| ![onboarding](docs/img/local-onboarding.png) | ![popup local](docs/img/local-popup.png) | ![editor](docs/img/local-editor.png) |

| Popup (Server mode, template picked by site) | Popup (light) | Firefox ESR |
|---|---|---|
| ![popup](docs/img/popup-wikipedia-auto.png) | ![popup light](docs/img/popup-light.png) | ![firefox](docs/img/firefox-popup-clipped.png) |

| Highlights and annotations on the page | Filed in Doom (note under a heading, list-style highlights) |
|---|---|
| ![highlights](docs/img/highlights-on-page.png) | ![doom](docs/img/emacs-notes.png) |

| Leader key menu on the page (which-key style) | Fuzzy template picker | Emacs busy: saved list + status line |
|---|---|---|
| ![leader](docs/img/leader-menu.png) | ![picker](docs/img/leader-template-picker.png) | ![busy](docs/img/popup-emacs-busy.png) |

| Reader view (gruvbox dark, the default theme) | Focus dimming | On a phone: touch toolbar | The clip in Emacs (org-reader.el) |
|---|---|---|---|
| ![reader](docs/img/reader-chromium-dark.png) | ![focus](docs/img/reader-chromium-focus.png) | ![mobile](docs/img/reader-mobile-toolbar.png) | ![org-reader](docs/img/reader-clip-in-org-reader.png) |

Options page with site rules: [docs/img/options-dark.png](docs/img/options-dark.png) ·
local templates list: [docs/img/local-options.png](docs/img/local-options.png) ·
standalone clip file: [docs/img/emacs-standalone.png](docs/img/emacs-standalone.png)

```
 Local mode (default)
 ┌──────────────────────────────────────────────┐
 │ extension: Readability → HTML→Org (JS port   │  File System Access      ┌──────────────────┐
 │ of the pandoc pipeline) → local template     ├─────────────────────────►│ your folder:     │
 │ (%(org-clipper :title) …) → insert / append  │  or chrome.downloads     │ clips/*.org,     │
 └──────────────────────────────────────────────┘  (Downloads/org-clips/)  │ clips.org, …     │
                                                                           └──────────────────┘
 Server mode (advanced)
 Browser (MV3 extension)                 your machine or VPS
 ┌──────────────────────────┐  HTTPS/HTTP  ┌───────────────────────────┐ emacsclient ┌──────────────────────┐
 │ popup: template, options │  Bearer      │ org-clipper-server (py)   │ --eval      │ Emacs / Doom         │
 │ title, tags, note        ├─────────────►│ GET /templates            ├────────────►│ org-clipper.el       │
 │ highlighter + notes      │  JSON        │ POST /clip  /convert      │ JSON files  │ → org-capture KEY    │
 │ Readability extraction   │              │ HTML → Org with pandoc    │             │ → ~/org/*.org        │
 └──────────────────────────┘              └───────────────────────────┘             └──────────────────────┘
```

* **extension/**: one Manifest V3 source tree; `scripts/build-extension.py`
  makes the Chrome build and the Firefox (140+) build.
  Mozilla Readability is bundled locally for main-content extraction.
  `org-convert.js` (HTML→Org, checked against pandoc by golden tests),
  `local-templates.js` (the template engine) and `local.js` (the writer) make
  up Local mode.
* **server/org_clipper_server.py** (Server mode): Python standard library + `pandoc`.
  Listens on 127.0.0.1, bearer token, CORS only for the extension origin.
* **emacs/org-clipper.el** (Server mode): `%(org-clipper :field)` for capture templates,
  `org-clipper-add-template`, and the `org-clipper-server-call` entry point.

## Quick start (Local mode, no Emacs needed)

1. **Get the extension**: from the [latest release](https://github.com/OctavioSardi/org-web-clipper/releases/latest),
   download `org-web-clipper-chrome-VERSION.zip` (Chromium browsers) or
   `org-web-clipper-firefox-VERSION.xpi` (Firefox), then install it:
   * **Chrome / Chromium / Brave / Edge / Vivaldi (desktop)**: unzip the file, open `chrome://extensions`, turn on
     **Developer mode**, click **Load unpacked** and pick the unzipped folder (the one that contains `manifest.json`).
   * **Vivaldi on Android**: see [Vivaldi on Android](#vivaldi-on-android) below.
   * **Firefox**: see [Firefox](#firefox-install) (the `.xpi` is not signed by Mozilla).
2. **First run**: a *Welcome* tab opens. Choose **Local**, then either
   * **Choose a folder…** (Chromium): your notes folder, for example `~/org` or a Syncthing/Dropbox folder. Choose a
     notes folder, not your whole home folder. The browser asks once for permission to edit files there. Or:
   * **Download clips to `Downloads/org-clips/`** (Firefox, or if you don't want to grant folder access). Each clip
     becomes its own `.org` file.
3. **Clip**: open an article and click the toolbar button (or **Alt+Shift+O**). Pick a template, add tags or a note,
   and press **Clip to Org** (Enter). **📖 Reader view** is at the top of the popup (no scrolling). **Alt+Shift+K**
   clips without the popup. **Alt+Shift+H** turns on the highlighter. Tick *Always show floating 📖* (in the popup or
   in Options → Reader view) if you want the on-page button on every page, including desktop.
4. **Templates**: Options → *Local templates* (see [Local mode](#local-mode)). The built-in ones mirror the Emacs examples:

   | Key | Template | Writes to (inside your folder) |
   |---|---|---|
   | `wn` | Article (own .org file), the default | `clips/YYYYMMDD-slug.org` with `#+title`, `#+filetags`, `ROAM_REFS` |
   | `wa` | Article (date tree) | `clips.org` › year › month › day |
   | `wb` | Bookmark | `clips.org` › *Bookmarks* |
   | `wk` | Bookmark + page archive | `clips.org` › *Bookmarks* |
   | `wr` | Reading notes (highlights) | `reading.org` › *Reading notes*, one subheading per highlight |

Everything else works in Local mode exactly as it does in Server mode: highlights and notes, the reader view, tags
(suggested from your recent clips and the folder's `.org` files), template fields, site rules, the leader key,
themes, the phone toolbar and the offline queue (a clip that cannot be written waits and is retried). Saving images
locally and Emacs-side features (interactive capture, Elisp in templates, `org-attach`) need [Server mode](#server-mode-advanced).

## Local mode

Local mode is the default for new installs. Installs set up before 0.9 with a server token stay in Server mode. Switch at
any time in Options → *Where clips go*; your local templates and server settings are both kept.

**Writing files.**

* **Folder** (Chromium with the File System Access API: Chrome, Edge, Vivaldi and others, desktop and Android 132+;
  Brave only with `brave://flags/#file-system-access-api` turned on): the
  folder you picked is remembered (its handle lives in the extension's IndexedDB). A template either writes **one file
  per clip** into a subfolder (`clips/20261128-title.org`, `-2` added if the name exists), or **adds the clip to a
  file**: at the end, under a heading (found at any level by its exact title, created if missing), under an outline
  path (`Projects/Reading`, created as needed) and/or in a **date tree** (`* 2026` / `** 2026-11 November` /
  `*** 2026-11-28 Saturday`). Entries are demoted to fit and tags are realigned. *Blank lines around* works like
  org-capture's `:empty-lines`. Paths always stay inside the folder (`..` is refused).
* **“The clip folder no longer exists or was moved.”** If you delete, rename or move the folder you chose, the browser's
  saved handle points at nothing. The popup says so and offers **Choose folder**; it does not keep asking for
  permission. Clips wait in the queue and are filed once you choose a folder again.
* **Folder access and “Reconnect folder”.** A grant from *Choose a folder* lasts only while an extension page (the
  popup, Options, onboarding) is open — the background service worker does not keep it alive. That is why earlier
  0.9.0 builds asked you to reconnect so often, even without a browser restart. Opening the popup or tapping *Clip*
  or *Reconnect folder* is now the permission tap, and waiting clips are filed right after. On Chrome 122+ (desktop),
  choose **Allow on every visit** when the browser offers it: access then survives a restart. On Android the browser
  always asks once per session; that is the platform limit. Options can also *download the clip instead of waiting*
  when the folder is locked.
* **Downloads** (Firefox, or *Always download* in Options): every clip becomes its own file in
  `Downloads/<subfolder>/` (default `org-clips`, configurable), and the browser adds ` (1)` to a name that exists.
  A download cannot add to an existing file. A template that writes under a heading therefore saves the entry as
  its own file and says so. To append, pick a folder (Chromium) or use Server mode.

**Templates.** Options → *Local templates* lists them, with an editor (key, label, mode, content, highlight style,
reader tag, colours, default tags, sites for site rules, destination, fields asked at clip time, *Blank lines
around*, and the template text), a **live preview** of the exact entry and target file, **Export / Import JSON**, a
default template, *Reset to built-ins*, and **Import from receiver**. That last one is a one-shot copy of a server's
template list (keys, labels, options, fields, destination file names). The receiver never sends the Elisp
template text, so a matching text is generated. Review it before you rely on it.

The template text uses the same syntax as the Emacs templates, so a template moves between modes unchanged:

```org
* %(org-clipper :title) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :if :author "By ")
- Status :: %(org-clipper :var "status")
%(org-clipper :note)
%(org-clipper :section "Highlights" :highlights)
%(org-clipper :section "Content" :body)
```

All the fields from [Writing templates](#writing-templates-configel) work (`:title :url :link :tags :properties
:note :content :body :selection :highlights :annotations :highlight-list :color-tags :description :author :site
:published :date :time :words …`, `:section`, `:if`, `:var`), plus `%U %u %T %t` timestamps and `%?` (removed).
The text is **read as data and never evaluated**. Only `%(org-clipper :keyword "string" 2 …)` calls are allowed.
Any other `%(…)` (Lisp), nested forms and quoted forms are refused by the editor and on import. Use Server mode if
you need Elisp. The template must start with a heading (`* …`).

**Conversion.** `extension/org-convert.js` is a port of the receiver's pipeline: the HTML cleaner, pandoc's HTML
reader and Org writer (lists, nested lists, code blocks with languages, tables, figures, definition lists,
escapes, 80-column wrapping) and the `[[hl:COLOR][…]]` highlight marks. Golden tests compare it with pandoc
3.1 output for the fixtures in `extension-tests/golden/`. A second check, `scripts/parity-local.py`, files the same
clips through Emacs and through Local mode and compares the files. Real pages (Wikipedia, MDN, the Python and Go
docs and others) matched pandoc byte for byte during development; unusual markup can still differ slightly.

### Vivaldi on Android

Vivaldi for Android runs Chromium extensions and can pin them to the address bar. Extension support arrived in the
8.2 snapshot (August 2026), so use a current version. This extension is not on the Chrome Web Store, so install
it by hand:

1. On the phone, download `org-web-clipper-chrome-VERSION.zip` from the
   [latest release](https://github.com/OctavioSardi/org-web-clipper/releases/latest) and **extract it** (Files app →
   tap the zip → *Extract*), for example to `Download/org-web-clipper/`.
2. In Vivaldi, tap the **Extensions** button in the address bar (or Vivaldi menu → *Extensions*) → **Manage
   Extensions** → turn on **Developer mode** (top right) → **Load unpacked** → open the extracted folder (the one with
   `manifest.json`) → **Select Folder**.
3. **Pin it**: Extensions button → ⋮ next to *Org Web Clipper* → **Pin to toolbar**.
4. The *Welcome* page opens. **Choose a folder…** if Vivaldi offers the folder picker. It is part of Chromium on
   Android since version 132; pick a folder in your phone storage, e.g. `Documents/org`, or one that Syncthing
   syncs. Otherwise choose **Download clips to `Downloads/org-clips/`**.
5. Use it: tap the pinned button on a page to open the popup. **📖 Reader view** is at the top (no scrolling). Tick
   *Always show floating 📖* if you want the round button on every page. Select text to get the **touch toolbar**
   (colours, note, clip). Phones have no keyboard shortcuts.

**Updating from 0.9.0 / 0.9.1 (or any earlier unpacked build):** download `org-web-clipper-chrome-0.9.2.zip` from the
[v0.9.2 release](https://github.com/OctavioSardi/org-web-clipper/releases/tag/v0.9.2), extract it (over the same
folder or into a new one). In Vivaldi, *Manage Extensions* → **Reload** on *Org Web Clipper* (or remove it and *Load
unpacked* again from the new folder). Settings and the chosen folder stay in the browser. After the reload, as after
any Vivaldi restart, open the popup once and allow folder access — that one tap files any waiting clips.

| Welcome page on a phone | After a restart: Reconnect folder (the clip waits in the queue) |
|---|---|
| ![phone onboarding](docs/img/local-phone-onboarding.png) | ![reconnect](docs/img/local-popup-reconnect.png) |

Things to know on Android:

* Android never keeps folder access after Vivaldi restarts (the platform does not offer “Allow on every visit”).
  Open the popup once and allow, or tap *Clip to Org* / *Reconnect folder* — that tap is enough, and waiting clips
  are filed. You should not need a second page or a second tap.
* A known Vivaldi bug (VAB-13576) crashes *Load unpacked* for extensions with a `_locales` folder. This extension has
  none.
* Vivaldi asks you to keep *Desktop site* on when installing from the Chrome Web Store. Its help does not say whether
  *Load unpacked* needs it. If *Manage Extensions* shows no *Developer mode* switch, turn *Desktop site* on (Vivaldi
  menu) and try again.
* The Welcome page and Options → *Local mode* tell you whether this browser can pick a folder. If they say it
  can't, you get the Downloads fallback.
* **Not verified on a real phone yet.** The Android flow was tested in desktop Chromium with phone emulation
  (412 px wide, touch events), and the downloads path was tested in Chromium and Firefox. The Vivaldi steps come from
  [Vivaldi's help page](https://help.vivaldi.com/android/android-tools/extensions-on-android/). Please report what
  differs on your phone.

## Features

| | |
|---|---|
| Content | **Full page** (Readability main content), **Selection**, or **Link only**; per template, overridable per clip |
| Clip options | per template in Elisp, shown as popup toggles you can override per clip: page content, highlights on/off, colours on/off, colours as Org tags, highlight style (quote blocks, subheadings, list), default tags |
| Destinations | per template (`:destination`) or picked in the popup: an existing or new note (optionally under a heading or in a date tree), or a folder where each clip becomes a standalone `.org` file with `#+title`/`#+filetags`/`ROAM_REFS`; paths from the browser are confined to `org-clipper-allowed-roots` |
| Site rules | pick the template by site: your rules in the options page (domain, host+path, glob, regex; JSON export/import) and `:sites` on templates in Elisp; the popup says why it picked one and you can still choose any; "pin to site" in the popup |
| Metadata | title, author, published, site, description, image, language, domain, favicon, canonical URL (meta, OpenGraph, JSON-LD) |
| Highlighter | 6 colours (yellow, orange, green, aqua, blue, purple) with optional labels from `org-clipper-color-labels`, persists per URL in `chrome.storage.local`, re-anchored on reload by text quote (text + prefix/suffix), works across links/inline markup and paragraphs |
| Annotations | a note per highlight (on-page editor; Ctrl+Enter saves), shown on hover, exported with the clip |
| Back-links | each highlight gets a `#:~:text=` link that jumps back to it in the browser |
| Local mode | the default: no server, no Emacs. HTML→Org in the extension (golden-tested against pandoc), local templates with the same `%(org-clipper …)` syntax (read as data, never evaluated), an editor with live preview, JSON import / export, import from a receiver; writes into a folder (File System Access: standalone files, or under a heading / outline path / date tree) or into Downloads. See [Local mode](#local-mode) |
| Templates | Local: defined in Options. Server: any `org-capture-templates` entry you list in `org-clipper-templates`; the popup lists them live from Emacs |
| Interactive templates | `:interactive t` opens the capture buffer in Emacs (prompts, `%?`, refile) |
| Conversion | pandoc HTML→Org; drops div/span/attribute noise, absolute links/images, lazy images, code-block languages, tables, `#+begin_example` comma-escaping, heading levels rebased into your template |
| Keyboard | browser shortcuts (Alt+Shift+O popup, Alt+Shift+K quick clip, Alt+Shift+H highlighter, Alt+Shift+L key menu), an in-page **leader key** (Alt+Shift+Space) with a which-key style menu, template rotation with a toast naming the target, fuzzy template picker, highlighter keys, popup mnemonics; all configurable, see [Keyboard](#keyboard) |
| Resilience | the template list is never blank: last good list shown at once, status line (connected / Emacs busy / offline) with Retry and automatic retries; a blocked Emacs makes clips fail in seconds with the reason, see [Troubleshooting](#troubleshooting-emacs-busy--empty-template-list) |
| Per-clip tags | ad-hoc tags on any clip, regardless of the template (including highlights-only): popup Tags field with autocomplete from your Org tags, leader `g` / `G`, phone *Tags* button. They merge with the template, colour and reader tags. See [Per-clip tags](#per-clip-tags) |
| Template fields | a template can ask questions in the browser (`:fields`: text or a choice list, defaults, required or optional): a *Template fields* box in the popup, a one-field-at-a-time leader step-through, a full-width phone form; quick clips use the defaults and never ask. The answers reach the capture template as `%(org-clipper :var "id")`. See [Template fields](#template-fields) |
| Offline queue | a clip that cannot be filed (receiver, VPS, Emacs or network down) is **kept and retried** in order, with a toolbar badge, a popup list (Retry / Discard), leader `q` / `Q` and a phone chip; the receiver and Emacs recognise the clip's id, so a retry after a lost answer never files it twice. See [Offline queue](#offline-queue) |
| Local images | **Server mode**: opt-in per template (`:save-images`) or per clip (popup *Save images*): the receiver downloads the article's images (public addresses only, real image bytes only, size / count / time caps) and Emacs stores them with `org-attach` or in an `attachments/` folder beside a standalone file, with relative links; images behind a login are fetched by the browser as a fallback; anything that fails keeps its web link. See [Local images](#local-images) |
| Themes | one theme paints everything (popup, options, on-page bar / editor / leader menu / toasts, reader, phone toolbar, queue, the six highlight colours): Gruvbox (default), Catppuccin, Nord, Dracula, Solarized and Tokyo Night, each dark and light; per-surface overrides; a custom theme editor (every colour, radius, spacing, fonts, highlight style / opacity, sanitized CSS), WCAG contrast warnings, JSON import / export, org-reader.el face generator. See [Themes and appearance](#themes-and-appearance) |
| Context menu | Clip page / Clip selection / Bookmark page / Highlight selection / Highlight with a note |
| Preview | popup “Preview” shows the converted Org before filing |
| Reader view | a clean reading view (in your theme) of the article (Readability on a copy of the page): serif / sans / mono, size, width, line height, dark / light, optional **focus dimming**; highlights and notes work in it and show up on the page; clipping from it clips what you see. See [Reader view](#reader-view) |
| Highlights in the page text | highlights are marked inside the clipped content as `[[hl:green][text]][fn:: note]`, which [org-reader.el](https://github.com/OctavioSardi/org-reader.el) paints in their colour (or bold, or none: Options / popup) |
| Reader tag | `:reader-tag` per template (on by default for full-page clips): the clip gets the tag `reader` (a file tag in standalone files) so org-reader.el opens it in reading mode |
| Phones | (0.10) a draggable floating 📖 on every page, a **capture sheet** in reader view (template, where clips go, highlighter, Clip), a touch toolbar on selection (colours, note, clip; 44 px targets) and a one-tap launcher instead of the popup, see [Firefox for Android](#firefox-for-android) |

Every feature designed in [ROADMAP.md](ROADMAP.md) has shipped: the offline queue in 0.5.0, per-clip tags in 0.5.1, template fields in 0.6.0, local images in 0.7.0, themes in 0.8.0 and Local mode (no server) in 0.9.0.

## Keyboard

Browser shortcuts (they work everywhere, even in text fields). Chrome allows
four suggested keys per extension; rebind or add more (e.g. *Highlight the
current selection*) at `chrome://extensions/shortcuts`, in Firefox at
`about:addons` → ⚙ → *Manage Extension Shortcuts*.

| Shortcut | Action |
|---|---|
| Alt+Shift+O | open the popup |
| Alt+Shift+K | quick clip with the tab's active template (site rule / quick template / default) |
| Alt+Shift+H | highlighter mode on/off |
| Alt+Shift+L | open the in-page key menu (same as the leader below) |

**Leader key** (default **Alt+Shift+Space**, set it in Options → Keyboard):
press it on any page to open a which-key style menu; then one key does one
thing. Keys only act inside that menu (and the highlight keys in highlighter
mode), never while focus is in a text field, so page shortcuts keep working.

| Key | Action | | Key | Action |
|---|---|---|---|---|
| `h` | highlighter on/off | | `f` | clip **full page** |
| `y` | highlight the selection | | `s` | clip **selection** (no selection: your highlights, or an error) |
| `1`–`6` | colour (yellow orange green aqua blue purple) | | `l` | clip **link only** |
| `a` | annotate the last highlight (or the hovered one) | | `H` | clip **highlights only** |
| `d` | delete the hovered highlight, else the last one | | `c` | clip with the template's own settings |
| `t` / `T` | next / previous template (menu stays open, toast: *Template: Reading notes (wr) → ~/org/reading.org*) | | `p` | preview the Org on the page (`c` clips from there) |
| `/` | fuzzy template picker (↑↓ or C-n/C-p, Enter) | | `o` | options |
| `P` | pin the active template to this site (site rule) | | `O` | open the popup (where the browser allows it) |
| `r` | **reader view** on/off | | `q` | **offline queue** list (`j`/`k`, `Enter` retry, `x` `x` discard, `R` retry all) |
| `Q` | retry the whole queue now | | `g` | **tags** for this tab (type, completions, Tab/Enter add, Backspace drops the last, Esc keeps) |
| `G` | clear this tab's tags (template defaults still apply) | | `e` | **template fields** for this tab (see [Template fields](#template-fields)) |
| `Esc` / `C-g` | close | | | |

The active template is per tab (rotation, the picker and the popup all share
it). If the template you rotated to does not print page content or highlights
(say a bookmark template and you pressed `f`), Emacs appends *Content* /
*Highlights* sections so nothing you asked for is dropped.

**Highlighter mode** (Alt+Shift+H or leader `h`): select text with the mouse
and it is highlighted; `y` highlights the selection, `1`–`6` colour, `a`
annotate, `d` delete, `Esc` leaves the mode.

**Popup** (when focus is not in a field; Alt+key works inside fields too):
`f` / `s` / `l` content, `H` highlights only, `t` / `T` template, `/` template
list, `P` pin, `r` reload templates, `j` / `k` (or ↓ ↑) move between fields,
`i` title, `g` tags, `e` template fields, `n` note, `h` highlighter, `m` mark selection, `q` show / hide the queue list, `Enter` or
`c` clip, `Ctrl+Enter` clip from anywhere, `p` preview, `o` options, `v`
reader view, `?` key help, `Esc` leaves a field and then closes the popup.

**Reader view** (when not typing; the highlighter keys, `1`–`6` and the leader
keep working inside it):

| Key | Action | | Key | Action |
|---|---|---|---|---|
| `Esc` / `q` | close | | `z` | focus dimming on/off |
| `+` / `-` | text size | | `j` / `k` | next / previous paragraph |
| `]` / `[` | column width | | `F` | serif → sans → mono |
| `b` | dark / light | | `h` | highlighter on/off |
| `c` | clip with the active template (the selection if there is one) | | | |

A *Reader view on/off* browser command exists without a default key (Chrome
allows four); assign one in the browser's shortcut settings.

Every leader-menu key and the leader itself are configurable in Options →
Keyboard, the reader-view keys and the popup's reader key in Options → Reader
view (duplicates, `1`–`6` and clashes with the highlighter keys are refused;
changes apply to open pages at once).

## Reader view

Open it with the leader key then `r`, the popup (`v` or *Reader view*), the
context menu, the floating button (phones), or a browser shortcut you assign.

* **Extraction**: Mozilla Readability runs on a *clone* of the page, so the
  page itself is not touched; the article is sanitised in an inert document
  (no scripts, frames, forms, event handlers, inline styles or `javascript:`
  links) and shown in a light-DOM `<org-clipper-reader>` element. The page's
  stylesheets are switched off and its elements hidden while it is open;
  closing restores both and your scroll position.
* **Settings** (toolbar *Aa*, keys, or Options → Reader view; saved for every
  page): font serif / sans / mono, size, width in characters, line height,
  theme (follows the extension's, or forced dark / light), focus dimming.
* **Focus dimming** fades every block except the one at the reading line (a
  band about 40 % down the window); `j` / `k` move paragraph by paragraph.
* **Highlights** work as on the page (highlighter mode, `y`, `1`–`6`, notes,
  click a highlight to edit it). They are stored per page, so highlights made
  in reader view are anchored on the page when you close it, and the page's
  highlights appear in reader view.
* **Clipping from reader view** (toolbar *Clip*, `c`, the popup, the leader,
  Alt+Shift+K) clips the reader article, exactly what you see, with your
  highlights marked inline.

### Highlights inside the clipped text

Options → Quick clip → *Highlights inside the clipped page* (or *Marks* in the
popup):

* **Org hl: links** (default): each highlight becomes
  `[[hl:COLOR][text]][fn:: note]`. The extension sends
  `<mark data-hl="green" data-hl-id="…" data-note="…">` and the receiver runs
  pandoc with a Lua filter (`server/hl-marks.lua`) that merges the pieces of
  one highlight across inline markup, moves emphasis inside the link
  (`[[hl:aqua][one /two/]]`), splits around links (Org cannot nest links),
  never puts a highlight inside a link, and keeps text that Org cannot hold in
  a link description (`]]`, a trailing `]`) plain. org-reader.el paints these
  in their colour; without it org-clipper.el registers a plain `hl:` link
  face so they still look like highlights.
* **Bold**: `*text*` (the 0.3 *Inline marks* setting).
* **None**: plain text; the highlights are still in their own section.

Highlight sections now write `- Color :: idea (green)` when a colour has a
label, which org-reader.el reads back to paint the quote.

### Firefox for Android

The Firefox build declares `gecko_android` (Firefox 142+). The phone UI turns
on by itself on touch screens (Options → Reader view to hide it):

* (0.10) a round, 64 px **reader button** on **every page**, bottom right; drag it
  wherever your thumb reaches (the spot is remembered). In reader view it becomes
  📋: tap it (or 📋 in the top bar) for the **capture sheet**: pick the template,
  see where clips land (`Downloads/org-clips`, which Syncthing can watch), turn the
  highlighter on, and **Clip page** / **Clip selection**. The template you pick is
  remembered. The toolbar button opens a small launcher that starts reader view;
  there is no folder prompt on Android;
* selecting text brings up a bottom **touch toolbar**: six colours (tap one to
  highlight), *Note*, *Clip* (clips the selection) and close; every target is
  at least 44 px and the toolbar acts on `pointerdown`, so the selection is
  not lost;
* in reader view the top bar hides while you scroll down.

**Choosing where clips go on Firefox (and on Android).** Firefox has no folder picker for extensions (no File System
Access API; this is a browser limit, not a missing button). What you *can* choose is a **subfolder of the browser's
Downloads folder**: Options → *Downloads subfolder* (default `org-clips`; nested paths such as `org/inbox` are fine).
The same setting is in the reader capture sheet (*Change folder…*), and the hint shows the path to give Syncthing:
`Downloads/<subfolder>` (on Android usually `/storage/emulated/0/Download/<subfolder>`; *Copy path* copies it). In
Syncthing add that folder to your vault's sync, or sync it into a folder inside your org directory (a one-way "send only"
from the phone is enough). The subfolder is relative: no `..`, no absolute paths, illegal characters become `_`, and an
empty or invalid value falls back to `org-clips`. An arbitrary folder (say `/storage/emulated/0/org`) cannot be chosen
from Firefox; use the subfolder, or [Server mode](#vps-minimal-safe-setup-remote-https) with a VPS folder that Syncthing syncs.

**Share to app (0.10.1, best effort).** On a touch device the capture sheet has **Share to app**. It renders the clip with
the active template as Org text and opens the Android share sheet (`navigator.share`), so apps that take shared text can
file it themselves, for example [Bloom](https://github.com/rrajath/bloom) (its share target gets the text; the **first
URL becomes `%shared_url`**, and the rest `%shared_text`, so the shared text begins with the page URL on its own first
line and the Org entry follows). If the browser has no share sheet, or refuses, the text is copied to the clipboard and a
message says so. Bloom and other share-sheet apps are supported on a best-effort basis: this was tested with unit tests
and a phone-sized Chromium, **not on a real device or with Bloom itself**. It does not file anything in Downloads, so
nothing is written twice.

What it needs:

1. **A signed build.** Release Firefox for Android only installs signed
   add-ons. The `.xpi` attached to the releases here is **unsigned** (it works
   in Firefox ESR / Developer Edition / Nightly with
   `xpinstall.signatures.required = false`, or as a temporary add-on). Sign
   your own copy on addons.mozilla.org as an *unlisted* (self-distributed)
   add-on, e.g. `web-ext sign --channel=unlisted --source-dir dist/firefox
   --api-key … --api-secret …`, then on the phone: Settings → About Firefox →
   tap the logo five times → back → *Install add-on from file*. (Nightly can
   also use a custom add-on collection.)
2. **Local mode** needs nothing else: Firefox has no folder access for extensions, so clips are downloaded to
   `Downloads/<subfolder>/` (default `org-clips`, see above). For **Server mode**, the phone needs a server it can reach.
   `127.0.0.1` on the phone is the phone: use the VPS route, `https://YOUR-DOMAIN/org-clipper`
   (see [the minimal safe setup](#vps-minimal-safe-setup-remote-https)), with your token. Options → *Server URL*
   asks Firefox for access to that site when you press Save (from the tap, as Firefox requires).
3. **Server mode only: the phone's extension origin allowed.** Each Firefox install has its own
   `moz-extension://UUID`; the options page shows it under *This extension's
   origin*. Add it with `--allow-origin` (or use `--allow-any-extension-origin`).

## Per-clip tags

Since 0.5.1 you can put your own tags on any clip, including a highlights-only
clip (`H`) or a standalone file — they are not limited to the template's
`:tags`. Template defaults are the starting point, not a ceiling. Colour tags
and the `reader` tag still append after yours.

* **Popup.** The Tags field (`g` focuses it) autocompletes from `GET /tags`
  (see below). Space or comma adds a tag; invalid characters are rewritten to
  `_` and the hint says so. The hint also tells you whether the tags will be
  heading tags or `#+filetags` (standalone folder).
* **Leader.** `g` opens a prompt in the overlay (same style as the template
  picker): type, completions, Tab/Enter add, Backspace drops the last tag,
  Esc keeps the set. A toast shows `Tags: reading research`. The set is
  remembered **per tab** and is sent with the next `c` / `f` / `s` / `l` / `H`
  (and the phone *Clip* button). `G` clears it; the template's own tags still
  apply.
* **Phone.** A *Tags* button on the touch toolbar (44 px) opens the same
  prompt. *Clip* is never hidden behind tags: if you skip the prompt, the
  template defaults go through as before.
* **Quick clip** (Alt+Shift+K, context menu) does not prompt and does not
  use the per-tab set: only the template's `:tags`.
* **Suggestions.** `GET /tags` (same token and origin rules as `/templates`)
  returns a sorted, de-duplicated list from `org-tag-alist`,
  `org-tag-persistent-alist`, and (by default) tags found in
  `org-agenda-files`, capped by `org-clipper-suggest-tags-limit` (500). Set
  `org-clipper-suggest-agenda-tags` to `nil` to skip the agenda scan. The
  list is cached; if Emacs is busy the last good list (or an empty list) is
  served, so the clip UI never goes blank. `/templates` is not delayed by this.
* **Where they land.** Unchanged: `%(org-clipper :tags)` writes `":a:b:"` on a
  heading; a standalone file gets `#+filetags: :a:b:`.
* **Offline queue.** The tags are part of the clip payload, so they survive a
  retry.

| Popup | Leader `g` | Phone |
|---|---|---|
| ![popup tag autocomplete](docs/img/tags-popup.png) | ![leader tag prompt](docs/img/tags-leader.png) | ![phone tags](docs/img/tags-phone.png) |

**Update steps for 0.5.1:** restart the receiver (so `GET /tags` exists),
reload `org-clipper.el` in Emacs (`M-x load-file` or restart), reload or
update the add-on.

## Template fields

Since 0.6.0 a template can ask questions **in the browser** instead of in
Emacs. Declare them with `:fields`, print the answers with
`%(org-clipper :var "id")`:

```elisp
(after! org-clipper
  (org-clipper-add-template
   "wf" "Reading list (with fields)"
   '(entry (file+headline "~/org/reading.org" "Reading list")
           "* %(org-clipper :link) %(org-clipper :tags)
%(org-clipper :properties)
- Status :: %(org-clipper :var \"status\")
- Why :: %(org-clipper :var \"why\")
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)")
   :include-content 'none :tags '("reading")
   :fields '((status "Status" :choices ("to-read" "reading" "done") :default "to-read")
             (why "Why clip this?")
             (rating "Rating" :choices ("1" "2" "3") :required t))))
```

Each field is `(ID LABEL . PLIST)`:

| Key | Meaning |
|---|---|
| `ID` | symbol or string: letters, digits, `-` and `_`, at most 40, starting with a letter. `title`, `tags`, `note` and the other built-in clip names are refused, and so are duplicates (`org-clipper-add-template` signals an error when you define the template) |
| `LABEL` | what the popup, the leader prompt and the phone form show |
| `:choices ("a" "b")` | a choice list (a `<select>`, or a filterable list in the leader). The list comes from Emacs, never from the page; a value that is not on it is refused |
| `:default` | a string, or a clip field to start from: `:title`, `:url`, `:site`, `:domain`, `:author`, `:description`, `:published` (not Lisp: no code runs in a default) |
| `:required t` | the clip needs a non-empty value (a default counts) |
| `:multiline t` | a text area in the popup (newlines kept); otherwise a value is one line |

`%(org-clipper :var "id")` (or `:field`) returns the answer, the default when
the field was skipped, and `""` for an id the template does not have. Answers
are **data, never Lisp**: they are length-capped and stripped of NULs by the
receiver, and a `%`, `%^{…}` or `%(…)` typed into a field is filed literally,
not expanded.

**Where the questions appear**

| Where | What happens |
|---|---|
| Popup | a *Template fields* box under the template (`e` focuses the first field), defaults prefilled; **Clip** with a required field empty marks it, focuses it and says *Fill in: Rating*; **Preview** lists the values. Change the template and the answers whose ids still exist (and whose value is still a choice) are kept, the rest dropped |
| Leader (`c`, `f`, `s`, `l`, `H`) | if every required field has a default (or the template has only optional fields) the clip goes out at once and the toast names the answers used; if a required field has none, a step-through opens first: one field at a time, type or `↑↓` / `j` `k` / `C-n` `C-p` on a choice list, `Enter` next, `Tab` take the default, `Alt+Enter` defaults for the rest, `Backspace` on an empty box goes back, `Esc` / `C-g` cancels (nothing is clipped). The page selection is kept while you answer |
| Leader `e` | set the answers first (same step-through, nothing is clipped); the next leader clip from that tab uses them, then they are cleared |
| Phone | *Clip* opens a full-width form with native selects and 44 px buttons (*Clip*, *Use defaults*, *Cancel*) when a required field has no default; otherwise it clips at once |
| Quick clip (Alt+Shift+K) and the context menu | always the defaults, optional fields skipped; they never open a form or Emacs. A required field with no default makes them stop with a toast: *Template “Reading list” needs Rating — open the popup (Alt+Shift+O) or the leader menu to fill it in* |

Interactive templates (`:interactive t`) never block on a required field: the
answers are passed on and you can finish in the capture buffer.

**Queue and retries.** The answers are part of the clip body, so a clip that
was queued while Emacs was down is re-sent with them (no second question) and
the `clip_id` check still files it once.

**Emacs-side checks, before anything is captured:** a value that is not one of
the field's `:choices`, or an empty `:required` field, fails the clip with a
message the extension shows; nothing is half-filed.

**`%^{Prompt}` in a non-interactive template** is still refused, now with a
pointer: *Template Reading list asks a question in Emacs (%^{Status}), so it
cannot be filed from the browser. Set :interactive t to answer in Emacs, or ask
in the browser with :fields and %(org-clipper :var "id")*. Move the question to
`:fields` and use `:var` instead of `%^{…}`.

**Update steps for 0.6.0:** restart the receiver (it now carries `fields`
through `/clip` and `/convert`), reload `org-clipper.el` in Emacs
(`M-x load-file` or restart; existing templates need no change), reload or
update the add-on. Templates without `:fields` behave exactly as before. The
phone toolbar *Clip* button, which did nothing in 0.5.1, works again.

| Popup | Leader | Phone |
|---|---|---|
| ![popup template fields](docs/img/fields-popup.png) | ![leader field step-through](docs/img/fields-leader.png) | ![phone fields form](docs/img/fields-phone.png) |

## Local images

Since 0.7.0 a clip can keep the article's images next to the note, so it stays
readable offline, after the CDN expires, and on every machine that syncs your
Org directory. It is **off by default**; turn it on per template, globally, or
per clip with the popup's *Save images* toggle.

| Popup: *Save images*, result | The standalone clip in Doom (org-reader.el, inline images) |
|---|---|
| ![images popup](docs/img/images-popup.png) | ![images in org-reader](docs/img/images-org-reader.png) |

```elisp
(after! org-clipper
  ;; one template that always saves images: they go to the heading's
  ;; org-attach directory, links are [[attachment:<hash>.png]]
  (org-clipper-add-template
   "wi" "Article + local images"
   '(entry (file+olp+datetree "~/org/clips.org")
           "* %(org-clipper :title) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Content\" :body)")
   :include-content 'full :tags '("clip")
   :save-images t)              ; or `auto': only for full-page clips

  ;; or for every template that does not say otherwise:
  ;; (setq org-clipper-save-images 'auto)

  ;; where the files go (per template: :image-method / :image-dir)
  (setq org-clipper-image-method 'auto       ; attach | directory | auto
        org-clipper-image-dir "attachments")) ; for `directory', beside the note
```

**Where the files go.**

| Method | Used for (`auto`) | Files | Links |
|---|---|---|---|
| `attach` | entries under a heading in an existing note | the entry's `org-attach` folder (`org-attach-id-dir`, an `:ID:` is added; `:DIR:` when the template already set an ID) | `[[attachment:3f2a….png]]` |
| `directory` | standalone files (a folder destination such as `wn`), interactive and non-`entry` templates | `<note's folder>/attachments/` | `[[file:attachments/3f2a….png]]` (relative) |

File names are the first 16 hex digits of the SHA-256 of the bytes, so the same
picture is stored once per folder (twice in one article = one file, a second clip
in the same folder reuses it). The folder must be inside
`org-clipper-allowed-roots` (symlinks resolved); otherwise nothing is written and
the links stay remote. The `:IMAGE:` property is rewritten too when that image
was saved. [org-reader.el](https://github.com/OctavioSardi/org-reader.el) shows
the images inline while reading (`org-reader-inline-images`); anywhere else,
`C-c C-x C-v` (`org-toggle-inline-images`).

**Who downloads.** The **receiver** fetches the images, so they land on the
machine where Emacs writes the note (your VPS, not the phone). Rules:

* only `http`/`https`, no `user:pass@` URLs, at most 3 redirects;
* every address the host resolves to must be public: loopback, private
  (RFC 1918, `fc00::/7`), link-local (`169.254.0.0/16`, cloud metadata),
  CGNAT, multicast and reserved ranges are refused, also for IPv4-mapped /
  NAT64 forms and on every redirect hop; the connection goes to the address that
  was checked, so a DNS answer cannot change in between;
* the bytes must be a JPEG, PNG, GIF, WebP or AVIF (magic bytes, not the URL or
  `Content-Type`); SVG keeps its web link in this version;
* caps (receiver flags): `--image-max-count 20` per clip, `--image-max-bytes`
  5 MiB per image, `--image-max-total` 20 MiB per clip, `--image-timeout 20`
  seconds for all of a clip's images;
* no token and no cookies are sent; logs show URLs without their query string.

An image that fails any of these keeps its remote link; the clip never fails
because of an image. The popup and the toasts say *3 images saved locally (2
skipped: too large, not an image)*; Preview notes how many would be saved but
downloads nothing.

**Images behind a login.** When the receiver gets 401/403 for an image, it
answers the extension with `409 {need_images: […]}` instead of filing; the
extension fetches just those (at most 10, 5 MiB each, 8 MiB in all) with your
browser cookies and sends the same clip again with their bytes, which go
through the same type and size checks. No `cookies` permission is involved.

**Offline queue and reader view.** Images are downloaded when the clip is
*delivered*, so a queued clip gets them once the receiver is back. A clip from
the reader view saves the images you see there.

**VPS + Syncthing.** Keep the attachment folders in the same synced tree as the
notes (both `org-attach-id-dir` and `attachments/` live under `~/org` by
default), or the links will be dead on the other machine. `directory` links are
relative, so a different absolute path on the VPS and the laptop does not
matter. If you sync with git, commit the attachment folders too.

**Testing on a LAN.** `--image-allow-host HOST:PORT` (repeatable) lets the
receiver fetch from one private host and port, e.g. a local image server for
tests; everything else private stays blocked.

**Update steps for 0.7.0:** restart the receiver (it does the downloading; the
new `--image-*` flags are optional), reload `org-clipper.el` in Emacs
(`M-x load-file` or restart), and reload or update the add-on (Chrome zip /
Firefox xpi). Nothing changes until you set `:save-images` on a template,
`org-clipper-save-images`, or tick *Save images* in the popup. Inline display while
reading needs an org-reader.el with `org-reader-inline-images`; any Org buffer
shows them with `C-c C-x C-v`. Clips now wait up to 75 s for the
receiver (was 45 s), so a slow image host cannot make a filed clip look failed.

## Offline queue

Since 0.5.0 a clip is never lost because something was down. Every clip is
first written to the extension's `storage.local` (the *write-ahead queue*) and
then sent from there, so there is one code path and the clip survives the
browser or the service worker dying mid-send.

* **When it files at once** nothing changes: *Clipped → file · heading*.
* **When it cannot** (no network, VPS down, receiver stopped, Emacs busy or
  gone: connection errors, timeouts, HTTP 408 / 425 / 429 / 502 / 503 / 504)
  the clip stays queued and the message says so (*Saved to the queue (N
  waiting), it will be filed when Emacs is reachable. Cause…*). The toolbar
  badge shows the number (yellow, red if the server refused one), the leader
  toast says *Queued (N waiting)*, the popup has a *⏳ N clips waiting* box
  (*Retry now*, *Review*: per clip *Retry* / *Discard*), and on phones a
  *⏳ N* chip sits above the reader button and opens the same list with 44 px
  buttons.
* **Order.** Strictly first in, first out: a transient failure stops the run
  (later clips would fail too and must not overtake it). A clip the server
  *refuses* for good (400 / 401 / 403 / 404 / 413 / 422 / 500, no server URL set)
  is marked *refused* with the reason; it does not block the others, and you
  can retry or discard it. A new clip made while others wait goes to the back
  and the older ones are sent first.
* **Retries.** Backoff after the n-th failure: 5 s, 15 s, 1 min, 5 min, then every
  15 min, from a timer, a `chrome.alarms` alarm, worker start, browser start, the
  browser coming online, opening the popup or the leader menu, and (phones) the
  tab becoming visible. Before re-sending a stored clip the extension asks
  `GET /health?deep=1`, so no large upload goes to a down or busy Emacs.
  Auth errors (401 / 403) stop the run until you fix the token.
* **No duplicates, end to end.** Each clip carries a `clip_id` (a UUID made when
  you clip, the same on every attempt). The receiver keeps a ledger
  (`clip-ids.json` next to `templates-cache.json`: mode 600, 2000 ids, 30 days)
  and answers a repeat with `200 {"duplicate": true, file, heading…}` *without*
  asking Emacs, even when Emacs is down. Emacs itself remembers the last
  `org-clipper-clip-id-limit` (500) ids and refuses a second filing with the
  same id (`:duplicate t`), which covers a receiver restart with an empty
  ledger. So the case "the server filed it but the answer never reached the
  browser" ends as *Clipped … (already filed)*, not as a second heading.
  Interactive and failed clips are not recorded. `:clip-id` is also a template
  field (`%(org-clipper-field :clip-id)` style, see the docstring).
* **Quota.** Defaults 50 clips and 6 MB (browsers give `storage.local` 10 MB
  in all, and highlights live there too); change them in Options → *Offline
  queue*. When full: first the page body is dropped from the new clip (title,
  link, note, highlights and the selection stay; the message says so), then the
  selection, and then the clip is **refused** (default) or the **oldest queued
  clip is dropped** (`drop-oldest`). A storage error leaves no half-saved
  clip; if a clip cannot be stored at all it is sent directly as before (the
  error then adds *not queued: reason*).
* **Not queued:** interactive templates (they open Emacs and need you there)
  and everything when Options → *Offline queue* is switched off.
* **Phones / Fennec and the VPS.** The Firefox for Android MV3 background may be
  unloaded at any time, so the queue lives in `storage.local` and is kicked
  whenever you open a page, the popup or the menu; alarms are never the only
  trigger (their minimum is about 30 s). `127.0.0.1` on the phone is the phone:
  use the VPS URL. If the VPS answers 502/503/504 behind Caddy or the tunnel is
  down, those are retried like a down receiver.

| Popup | Leader `q` | Phone |
|---|---|---|
| ![popup queue box](docs/img/queue-popup.png) | ![leader queue list](docs/img/queue-leader.png) | ![phone queue list](docs/img/queue-phone.png) |

**Update steps for 0.5.0:** restart the receiver (so it has the ledger; an old
receiver would let a retry after a lost answer duplicate), reload `org-clipper.el`
in Emacs (`M-x load-file` or restart), reload or update the add-on (it adds the
`alarms` permission, which shows no install warning). Options → *Test connection*
warns when the receiver is too old.

## Themes and appearance

Since 0.8 the whole extension is painted from **one theme**: the popup, the options page, the on-page
highlighter bar, annotation editor, leader (which-key) menu and toasts, the reader view, the phone toolbar and
floating button, the offline-queue list, and the six highlight colours (the marks on the page, in the reader, and
the swatches). **Gruvbox is the default** and looks as before; pick another theme, or make your own, in
*Options → Appearance*. Theming only changes how things look: highlights keep their semantic names
(`yellow`, `orange`, `green`, `aqua`, `blue`, `purple`; `red` for old clips), so the Org output
(`[[hl:green][…]]`, colour tags, labels) is identical in every theme.

![Options → Appearance with the custom theme editor](docs/img/themes-options-appearance.png)

### Bundled themes

| Theme | Variants | Why it is here |
|---|---|---|
| **Gruvbox** (default) | dark, light | What the clipper always looked like; warm, low-contrast, Doom-friendly |
| **Catppuccin** | Mocha, Latte | The most popular pastel theme today; very well known in Emacs (`catppuccin-theme`) |
| **Nord** | dark, light | The classic cool, muted theme; has no official light theme, so the light variant is built from the Snow Storm colours (documented in its card) |
| **Dracula** | dark, Alucard-style light | The most installed dark theme anywhere (`dracula-theme` in Emacs); the light variant approximates Dracula Pro's Alucard |
| **Solarized** | dark, light | The reference for scientifically chosen contrast pairs; both variants are official |
| **Tokyo Night** | Night, Day | Popular modern theme with both variants; crisp blues and purples |

Six themes, not four: the first four are the most widely used in editors; Solarized is the one people with
readability needs ask for; Tokyo Night rounds out the "modern" end. Every one has a dark and a light variant, and each
card says where a variant was adapted. Where an official text colour fell below WCAG AA (4.5:1) on its
background, the text colour was darkened or lightened a little (the highlight fill colours keep the canonical hues);
the one exception is Gruvbox light, kept exactly as it has always been, whose dim text, accent and accent-button text
are 4.3:1, 3.3:1 and 3.3:1 (the contrast panel says so; duplicate it and darken the accent if that matters to you).

### Picking a theme

* **Mode**: follow the system (dark / light), or force dark or light. The popup's ◐ button still cycles
  auto / dark / light (for the popup only if you gave it its own mode below).
* **Cards**: click one; everything repaints at once, also open pages (no reload). The preview strip shows the popup,
  the reader (with all six highlight colours), and the on-page bar, leader menu and a toast. *Preview* flips it
  between dark and light.
* **Per-surface overrides** (*Per-surface overrides*): give the popup, the options page, the on-page UI and highlights, or the
  reader view their own theme and/or mode, for example Catppuccin Latte in the reader and Gruvbox everywhere else.
  The reader view's own `b` key (dark / light) still wins for the reader.
* **Reset to Gruvbox** puts back Gruvbox, follow the system and no overrides (your custom themes are kept).

### Making your own

Select any theme and press **Duplicate selected as a custom theme** (built-in themes are read-only).
The editor changes the copy live, in every open page, and saves as you type:

* every colour token (below) with a colour picker and a hex field, for the dark and the light variant separately;
* **corner radius** (0 to 24 px), **spacing** (0.6× to 1.6×), **interface font** and **monospace font**;
* **highlights**: *background* fill, *underline*, or *both*; fill opacity; underline width;
* a **custom CSS** box (rules below);
* a **contrast checker**: text pairings are measured with the WCAG 2.x formula (4.5:1 for text, 3:1 for hints and
  accent colours) and shown with ⚠ next to the token and in a list; body text over each highlight fill is checked
  too (advisory, orange: lower the opacity or use the underline style);
* **Export selected** writes a `.json` file, **Import theme** reads one (also from a friend), **Delete** removes a
  custom theme (two clicks).

The colour tokens:

| Token | Name in the editor | Used for |
|---|---|---|
| **Surfaces** | | |
| `bg0` | Deepest surface | header, footer, panels, code blocks |
| `bg` | Background | popup, page overlays, reader page |
| `bg1` | Raised surface | inputs, buttons, chips |
| `bg2` | Border / hover | borders of overlays, quotes |
| `bg3` | Strong border | rarely used |
| `line` | Divider line | separators in the popup and options |
| **Text and accent** | | |
| `fg` | Text | main text |
| `fg2` | Text (soft) | quotes, secondary text |
| `dim` | Text (dim) | labels, hints, bylines |
| `gray` | Muted | status dot when idle |
| `accent` | Accent | logo, primary button, active states |
| `on-accent` | Text on accent | text on the accent colour |
| `focus` | Focus ring | focused input border |
| **Colours** | | |
| `red` | Red | errors |
| `green` | Green | success |
| `yellow` | Yellow | headings, warnings |
| `blue` | Blue | links, focus |
| `purple` | Purple | visited links |
| `aqua` | Aqua | hints, h4-h6, code |
| `orange` | Orange | reader headings |
| **Highlight colours** | | |
| `hl-yellow` | Highlight: yellow | marks, swatches |
| `hl-orange` | Highlight: orange | marks, swatches |
| `hl-green` | Highlight: green | marks, swatches |
| `hl-aqua` | Highlight: aqua | marks, swatches |
| `hl-blue` | Highlight: blue | marks, swatches |
| `hl-purple` | Highlight: purple | marks, swatches (also "pink") |
| `hl-red` | Highlight: red | marks of older clips |

(The `hl-*` tokens are the highlight colours themselves; `yellow`, `blue`, … are the UI's accent hues. They are
separate so that text colours can be adjusted for contrast without changing the hue of your highlights.)

**Theme file format** (`org-web-clipper-theme`, version 1). Missing tokens come from the theme it is based on;
unknown ones, bad colours and out-of-range numbers are ignored with a note, so a hand-written file cannot break the UI:

```json
{
  "format": "org-web-clipper-theme", "version": 1,
  "name": "Midnight", "basedOn": "gruvbox",
  "dark":  { "bg": "#101820", "fg": "#e8eef5", "accent": "#ff3366", "on-accent": "#101820", "hl-yellow": "#00ff88" },
  "light": { "bg": "#fbf7ee" },
  "shape": { "radius": 6, "space": 1.1, "fontUi": "Inter, sans-serif", "fontMono": "\"Fira Code\", monospace" },
  "highlight": { "opacity": 0.4, "style": "background", "lineWidth": 2 },
  "css": ".bar { border-width: 2px; }"
}
```

**Custom CSS.** Plain style rules, `@media`, `@supports` and `@keyframes`, nothing else. Everything that could load a
resource or run code is removed when you type and again when it is applied: `url()`, `image-set()`, `@import`,
`@font-face`, `expression()`, `behavior`, `-moz-binding`, backslash escapes, `javascript:` and `data:` values; the box
tells you what it dropped. So a theme file can never fetch anything from the network. The snippet applies only to the
clipper's own surfaces and never to the web page: `:host`, `:root`, `html` and `body` mean each surface's root, and
the selectors that matter are the on-page UI's `.bar`, `.pop`, `.toast`, `.wk` (leader menu), `.sw` (swatches), `.t` (buttons),
the reader's `.ocl-r-top`, `.ocl-r-head`, `.ocl-r-body`, `.ocl-r-panel`, `.ocl-r-foot` (scoped to the reader element for you),
and the popup's and options page's own classes. Custom properties you can also read or override:
`--ocl-radius`, `--ocl-radius-sm`, `--ocl-radius-lg`, `--ocl-space`, `--ocl-font-ui`, `--ocl-font-mono`, `--ocl-selection`,
`--ocl-hl-<colour>` (solid) and `--ocl-hl-<colour>-bg` (fill).

**How it is applied (so you know it will not fight a page).** A theme is a set of CSS custom properties. The popup
and options page get them on `<html>`; the on-page UI (open shadow root) and the phone toolbar (closed shadow root) get them on
their host element; the reader element gets them inline. The marks on a page are the only thing that touches a page:
`--ocl-hl-*` are set on that page's `<html>` through the CSS object model (so a strict Content-Security-Policy cannot block
it) and only once the page has a highlight. Where a page's own CSS wins, nothing changes from before 0.8.

### Matching org-reader.el in Emacs

org-reader.el paints `[[hl:COLOR][…]]` with the faces `org-reader-hl-yellow` … `org-reader-hl-red` (Gruvbox
backgrounds by default). To make Emacs look like your browser theme, generate the faces from the same theme:

```bash
node scripts/theme-to-elisp.mjs nord > nord.el            # a built-in theme
node scripts/theme-to-elisp.mjs ~/Downloads/org-web-clipper-theme-custom-midnight.json > midnight.el   # an exported one
```

```elisp
(with-eval-after-load 'org-reader (load "/path/to/nord.el"))
```

Each file is a `custom-set-faces` form with a dark and a light face spec (Emacs picks by `background-mode`); the
background is the browser's mark fill flattened over the theme's background, an underline theme becomes an underlined
face, and `org-reader-note` takes the theme's dim text colour. Ready-made files for the six built-in themes are in
[docs/org-reader-themes/](docs/org-reader-themes/). Your Emacs theme still owns the default face, so pick the
matching Emacs theme too (`catppuccin-theme`, `nord-theme`, `dracula-theme`, `solarized-theme`, `doom-tokyo-night`, `gruvbox-theme`).

Reader view and popup in every bundled theme, in this order (left to right, top to bottom): Gruvbox, Catppuccin, Nord, Dracula, Solarized, Tokyo Night.

![Reader view in every bundled theme (dark)](docs/img/themes-reader-dark.png)
![Reader view in every bundled theme (light)](docs/img/themes-reader-light.png)
![Popup in every bundled theme (dark)](docs/img/themes-popup-dark.png)
![Popup in every bundled theme (light)](docs/img/themes-popup-light.png)

**Update steps for 0.8.0:** install the new extension build (reload it in `chrome://extensions`, or install the
`.xpi`). Nothing changes on the receiver or in Emacs (the version string moves to 0.8.0, a restart is optional). Your existing
settings are kept; the theme setting is `Gruvbox` + whatever dark / light / auto you had.

## Troubleshooting: Emacs busy / empty template list

A clip is an `emacsclient --eval` that runs inside your Emacs. If anything in
it asks a question in the minibuffer, Emacs waits for your answer and does not
answer the receiver, so later requests queue behind it. The usual one is
*"clips.org changed on disk; really edit the buffer? (y, n, r or C-h)"*: the
file was edited elsewhere (Syncthing, git, another Emacs) while its buffer was
open. In 0.2 that made the clip hang, the template list waited behind it, the
popup timed out with nothing cached and showed an empty dropdown; it "fixed
itself" the moment the prompt was answered.

Since 0.3:

* Emacs side: before filing, an unmodified buffer whose file changed on disk
  is reverted silently; a buffer with unsaved edits *and* a changed file is
  refused with a clear error. During a browser clip any prompt
  (`yes-or-no-p`, `y-or-n-p`, `read-string`, lock and supersession questions)
  becomes an error the popup shows instead of a wait; the debugger is off; the
  window-system clipboard is not read (`org-clipper-read-clipboard`; reading it
  cost ~22 s per clip with a slow clipboard owner).
* Receiver: `/templates` never queues behind a clip (1 s lock wait, 3 s Emacs
  timeout) and falls back to its last good list on disk; clips check that
  Emacs answers (2.5 s ping) before filing and fail with *Emacs is not
  answering: it is probably waiting for you in the minibuffer…* (503).
  `GET /health?deep=1` (with the token) reports `emacs_state`.
* Popup: shows the last good list at once, then asks Emacs (6 s timeout),
  retries automatically (1, 2, 3, then every 5 s) and has a Retry button;
  the status line says *Connected*, *Emacs is busy…*, or *Server offline*.

If you see *Emacs is busy*: look at Emacs, answer the question or press
`C-g`. The popup recovers within a few seconds without reopening.

## Server mode (Advanced)

For Emacs users. Server mode sends each clip to a small receiver on your machine or a VPS. The receiver converts it
with pandoc and calls Emacs, so your own `org-capture-templates` file it. Compared with Local mode you get Elisp in
templates, interactive capture (`:interactive t`), [local images](#local-images), tags from your agenda files,
`org-clipper-allowed-roots`, and one Emacs config shared by every browser and phone. Pick *Server* on the Welcome page
or in Options → *Where clips go*.

### Install the receiver and Emacs

1. **Receiver** (needs `python3` ≥ 3.9 and `pandoc`; installs pandoc with apt if missing):

   ```bash
   bash scripts/install-org-clipper.sh            # as your user
   ```

   It copies the receiver to `~/.local/share/org-clipper`, creates
   `~/.config/org-clipper/token` (mode 600, never printed), starts it
   (systemd user unit, or `~/.local/bin/org-clipper-server start` without
   systemd) and builds the Chrome and Firefox packages into `dist/`.
   Emacs must be running a server (`(server-start)`, Doom: on by default with
   `emacsclient`). Use `--port`, `--prefix`, `--allow-origin` as needed.

2. **Doom config**. `config.el` (no `package!` needed, it is a local file):

   ```elisp
   (use-package! org-clipper
     :load-path "~/.local/share/org-clipper/emacs"
     :commands (org-clipper-server-call org-clipper org-clipper-add-template)
     :config
     (org-clipper-use-example-templates))   ; the examples below, or your own
   ```

   To own the starter templates instead, replace `(org-clipper-use-example-templates)` with the
   `(org-clipper-add-template ...)` forms they are made of (see
   [Owning the starter templates](#owning-the-starter-templates-in-your-config)).

   The `:load-path` form is what was tested. A `packages.el` variant such as
   `(package! org-clipper :recipe (:local-repo "~/apps/org-clipper" :files ("emacs/org-clipper.el")))`
   + `doom sync` should also work from a git checkout, but was not tested here.

3. <a id="firefox-install"></a>**Extension**. Download the Chrome zip or the Firefox `.xpi` from the
   [releases](https://github.com/OctavioSardi/org-web-clipper/releases), or
   build both with `python3 scripts/build-extension.py` (writes `dist/`, which
   is rebuildable output and not committed).

   **Chrome / Chromium / Brave / Edge**: `chrome://extensions` → Developer
   mode → **Load unpacked** → pick `dist/chrome/` (or unzip
   `org-web-clipper-chrome-VERSION.zip`, or pick `extension/` directly). The
   manifest pins the extension ID `kjdbnlhlippbdnfaepnohaikmpdidgoj`, which
   the receiver allows by default.

   **Firefox**: the `.xpi` is **not signed by Mozilla**. Regular Firefox
   release/beta only installs signed add-ons permanently, so pick one of:

   * **Temporary add-on (any Firefox)**: `about:debugging#/runtime/this-firefox`
     → *Load Temporary Add-on…* → the `.xpi` (or `dist/firefox/manifest.json`).
     It stays until Firefox restarts.
   * **Permanent, unsigned (Firefox ESR, Developer Edition or Nightly only)**:
     set `xpinstall.signatures.required` to `false` in `about:config`, then
     `about:addons` → ⚙ → *Install Add-on From File…* → the `.xpi`. (Tested on
     ESR 153: refused with the default pref, installed with it off.)
   * **Signed for regular Firefox**: sign it yourself as a self-distributed
     (unlisted) add-on on addons.mozilla.org with your own AMO API key/secret:
     `npx web-ext sign --channel=unlisted --source-dir dist/firefox --api-key $AMO_JWT_ISSUER --api-secret $AMO_JWT_SECRET`.
     That needs your AMO account and keys; the releases here are not signed.

   Firefox gives every install its own `moz-extension://UUID` origin. The
   options page shows it; start the receiver with `--allow-origin
   moz-extension://UUID` (installer: `--allow-origin`, deployer:
   `--org-clipper-allow-origin`), or `--allow-any-extension-origin` (the token
   still protects it). Firefox 140+ grants the `<all_urls>` site access at
   install; if you revoked it, re-enable it in `about:addons` → Permissions.

4. On the *Welcome* page choose **Server** (or Options → *Where clips go* → *Server*): server URL
   `http://127.0.0.1:14580`, paste the token, **Save** (it tests the connection and lists your templates).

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
   :mode 'selection                ; legacy shortcut for :include-content
   :description "Quotes + excerpt into worldbuilding.org"))
```

### Clip options, destinations and site rules (per template)

Everything after the capture spec is a plist. All of it is optional; the
popup shows the options as toggles prefilled from the template, and whatever
you change there applies to that clip only.

```elisp
(after! org-clipper
  ;; colour names → labels (shown in the popup, used for colour tags and "- Color ::")
  (setq org-clipper-color-labels '(("green" . "idea") ("purple" . "question")
                                   ("blue" . "reference") ("orange" . "todo")))
  ;; where the popup may send clips (default: org-directory only)
  (setq org-clipper-allowed-roots '("~/org/" "~/notes/"))

  ;; highlights only, one subheading per highlight, colours as tags,
  ;; preselected on these sites
  (org-clipper-add-template
   "wr" "Reading notes"
   '(entry (file+headline "~/org/reading.org" "Reading notes")
           "* %(org-clipper :title) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)")
   :include-content 'none          ; full | selection | none | auto (from :mode)
   :include-highlights t
   :include-colors t               ; "- Color :: idea" lines
   :color-as-tags t                ; :idea:question: on the entry and on each subheading
   :highlight-style 'subheading    ; quote | subheading | list
   :tags '("reading")              ; prefilled in the popup's Tags field
   :sites '("substack.com" "https://*.medium.com/*" "/arxiv\\.org\\/abs\\//"))

  ;; bookmark storage that also archives the full page
  (org-clipper-add-template
   "wk" "Bookmark + page archive"
   '(entry (file+headline "~/org/clips.org" "Bookmarks")
           "* %(org-clipper :link) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Archived page\" :content)")
   :include-content 'full :include-highlights nil :tags '("bookmark"))

  ;; every clip is its own file: ~/org/clips/20261128-some-title.org
  (org-clipper-add-template
   "wn" "Standalone article"
   '(entry (file "~/org/clips.org")  ; target replaced by :destination
           "* %(org-clipper :title)
%(org-clipper :properties)
%(org-clipper :section \"Highlights\" :highlights)
%(org-clipper :section \"Content\" :body)")
   :destination '(directory "~/org/clips/" :filename-format "%Y%m%d-<slug>.org"))

  ;; always into one note, under a heading (created if missing)
  (org-clipper-add-template
   "wm" "Org manual notes"
   '(entry (file "~/org/clips.org")
           "* %(org-clipper :link) %(org-clipper :tags)\n%(org-clipper :section \"Highlights\" :highlights)")
   :include-content 'none :highlight-style 'list :tags '("org" "manual")
   :sites '("orgmode.org/manual/")
   :destination '(file "~/org/notes/org-manual.org" :headline "Capture")))
```

`:destination` forms: `(file F)` (end of file), `(file F :headline H)`,
`(file F :olp ("A" "B"))`, `(file F :datetree t)`, `(directory D
[:filename-format FMT])`. Without it, the capture template's own target is
used. Standalone files start with a header from
`org-clipper-standalone-header-function` (`:ROAM_REFS:` drawer when
`org-clipper-standalone-roam-refs`, `#+title`, `#+filetags`, `#+date`,
`#+source`), then the entry; names collide safely (`-2`, `-3`…).

In the popup, **Destination** offers *Template default* (shows where that
is), *Existing / new note…* (autocompletes the `.org` files under the allowed
roots via `GET /destinations`; optional heading and date tree) and
*Standalone .org in folder…*. Anything the browser sends is resolved with
symlinks in Emacs and refused unless it is inside `org-clipper-allowed-roots`
(and is an `.org` file for notes); destinations written in `config.el` are
trusted as is.

**Site rules**: the popup picks the template in this order: an unsent draft
for the tab, your rules (Options → Site rules, first match wins), the
templates' `:sites`, the last template you used, `org-clipper-default-template`.
It shows the reason under the template menu (e.g. *Auto: Emacs :sites
“wikipedia.org”*), and choosing another template always works; *pin to site*
saves a domain rule for the current one. Pattern forms: `wikipedia.org`
(domain + subdomains), `github.com/emacs-mirror/` (host + path prefix),
`https://*.substack.com/p/*` (glob on the whole URL), `/regex/flags`. Rules
are stored in the extension (`chrome.storage.local`), with JSON export/import:
`[{"pattern": "gnu.org/software/emacs", "template": "wn"}]`.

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
| `:tags [EXTRA…]` | `:a:b:` from the popup (prefilled with the template's `:tags`), EXTRA strings, and colour-label tags when *colours as tags* is on |
| `:color-tags` | only the colour-label tags |
| `:tags-list` | `a, b` |
| `:date :date-active :time` | clip time (`org-clipper-timestamp-format`) |
| `:properties` | drawer with URL, SITE, AUTHOR, PUBLISHED, DESCRIPTION, IMAGE, CLIPPED |
| `:content [LEVEL]` | main content as Org, top heading at LEVEL (default `org-clipper-content-level` = 2) |
| `:selection [LEVEL]` | the selection as Org |
| `:body [LEVEL]` | the selection when the content option is *Selection*, otherwise content; empty for *Link only* |
| `:highlights [LEVEL]` | every highlight in the chosen style: quote (via `org-clipper-highlight-function`: quote block + Note/Color/Source), subheading (`*** text :tag:` + quote), or list; empty when highlights are off |
| `:highlight-list` | compact `- quote` list with notes as sub-items |
| `:annotations` | only annotated highlights: `- /quote/ :: note` |
| `:highlight-count` | number |
| `:section TITLE FIELD [LEVEL]` | `** TITLE` + FIELD, or nothing when FIELD is empty |
| `:if FIELD PREFIX [SUFFIX]` | PREFIX FIELD SUFFIX, or nothing |

Heading levels are relative to the template: write the entry as `* …` with
sub-sections `** …`; `org-capture` demotes it to the target (date tree, headline).
Clip text is protected from capture expansion: `%?`, `%^{…}` or `%\1` inside a
web page are filed literally. Other knobs: `org-clipper-template-defaults`
(options for templates that set none), `org-clipper-highlight-links`,
`org-clipper-save-buffers` (saves the target file after each clip, good for
Syncthing), and your own `org-clipper-highlight-function`.

### Example templates (`org-clipper-use-example-templates`)

| Key | Label | Target | Options |
|---|---|---|---|
| `wa` | Article (full page) | `~/org/clips.org` date tree | full page, highlights as quotes, tag `clip` |
| `wb` | Bookmark | `clips.org` → `Bookmarks` | link only, no highlights, tag `bookmark` |
| `wk` | Bookmark + page archive | `clips.org` → `Bookmarks` | full page under *Archived page*, highlights as a list, no colours |
| `wn` | Standalone article | `~/org/clips/DATE-slug.org` (one file per clip) | full page, tag `article` |
| `wr` | Reading notes (highlights) | `~/org/reading.org` → `Reading notes` | link only, subheadings with colour tags; `:sites` wikipedia.org, substack.com, medium.com |
| `ww` | Worldbuilding reference | `~/org/worldbuilding.org` → `References` | selection, **interactive**: opens in Doom for editing (`C-c C-c`) |

All live under a `w` “Web clips” prefix in `SPC X`.

These templates are **built-in** (out of the box): `GET /templates` lists them with `"builtin": true`. Anything you
define with `org-clipper-add-template` is `"builtin": false`, including a template that reuses a starter key such as
`wa` (redefining a key makes it yours).

### Owning the starter templates in your config

`(org-clipper-use-example-templates)` is a single call; the templates it installs are not written out anywhere you can
read or edit them. To make them yours, generate them as ordinary Elisp (0.11.0):

* `M-x org-clipper-insert-example-templates` inserts, at point, the six starter templates as standalone
  `(org-clipper-add-template ...)` forms plus `(setq org-clipper-default-template "wa")`. Run it in your `config.el`
  (or inside a `config.org` source block).
* `(org-clipper-example-templates-elisp)` returns the same text as a string, if you want to write it somewhere yourself.

Then remove `(org-clipper-use-example-templates)` and edit the forms freely: targets, template text, options, `:sites`.
A Doom config then looks like:

```elisp
(use-package! org-clipper
  :load-path "~/.local/share/org-clipper/emacs"
  :commands (org-clipper-server-call org-clipper org-clipper-add-template)
  :config
  ;; Org Web Clipper starter templates (from `org-clipper-example-templates-elisp').
  (org-clipper-add-template
   "wa" "Article (full page)"
   `(entry (file+olp+datetree ,(expand-file-name "clips.org" org-directory))
     "* %(org-clipper :title) %(org-clipper :tags) ...")
   :description "Main content, highlights and your note, in a date tree in clips.org")
  ;; ... wb wk wn wr ww ...
  (setq org-clipper-default-template "wa"))
```

These templates report `"builtin": false`, so they stay visible when the extension hides the out-of-the-box ones.

### Disabling the out-of-the-box templates (Server mode)

Options → *Server mode* → **Disable out-of-the-box templates (only show templates defined in your Emacs config)**
(0.11.0, off by default). When it is on, every template Emacs reports as `"builtin": true` is hidden in the popup, the
keyboard leader, quick clip, the reader-view capture sheet, site rules and the default template. Templates you define
with `org-clipper-add-template` stay, even ones that reuse a starter key. It applies at once, also to the cached list
shown while Emacs is busy or offline. A template without the `builtin` flag (an older Emacs package or receiver) counts
as yours. Local mode is not affected (its templates live in Options).

If nothing is left, the popup says *No templates of your own in Emacs* and the hint explains the fix: define a
template with `(org-clipper-add-template ...)` (or insert the starters as above), or turn the option off. Whenever a
template list is known (live or cached), a remembered quick template, active template or draft pointing at a hidden
template is never used as a fallback.

## VPS (remote Emacs)

`deploy-doom-xpra.sh --org-clipper [--org-clipper-src PATH|GIT_URL]
[--org-clipper-allow-origin moz-extension://UUID|any]` runs this
installer for the Doom user (system unit `doom-org-clipper.service`, same
`XDG_RUNTIME_DIR` as `doom-xpra.service` so `emacsclient` finds the Emacs
socket) and, with `--public`, adds to the Caddy site. Without
`--org-clipper-src` it uses an `org-clipper/` folder next to the script, else
clones `https://github.com/OctavioSardi/org-web-clipper.git`.

```caddy
handle_path /clip/* {
    reverse_proxy 127.0.0.1:14580
}
```

Extension server URL: `https://YOUR-DOMAIN/clip`. Without `--public`:
`ssh -L 14580:127.0.0.1:14580 you@vps` and keep `http://127.0.0.1:14580`.

### VPS: minimal safe setup (remote HTTPS)

(0.10.1) The shortest safe way to use Server mode from Firefox, a phone, or any machine other than the VPS itself. Local
mode needs none of this. Never expose the receiver without TLS and a token.

1. **Receiver on the VPS, loopback only**, a long random token, writing into the folder Syncthing already syncs. Create the
   token once (`openssl rand -hex 32 > ~/.config/org-clipper/token; chmod 600 ~/.config/org-clipper/token`; the installer
   does this for you) and start it with
   `org_clipper_server.py --host 127.0.0.1 --port 14580 --base-path /org-clipper --allow-origin moz-extension://UUID`.
   (`--allow-any-extension-origin` also works: the token is still required. The UUID is shown in Options → *This
   extension's origin*.) Point a template at the synced folder, e.g.
   `:destination '(directory "~/org/inbox/" :filename-format "%Y%m%d-<slug>.org")` with `~/org` in
   `org-clipper-allowed-roots`; Emacs files each clip as a note in `~/org/inbox` and Syncthing carries it to the phone.
2. **A TLS reverse proxy** in front (Caddy gets the certificate by itself):

   ```caddy
   your-vps.example.com {
       handle /org-clipper/* {
           reverse_proxy 127.0.0.1:14580
       }
   }
   ```

   (`handle`, not `handle_path`, because `--base-path /org-clipper` is matched by the receiver; use `handle_path` and no
   `--base-path` if you prefer to strip it.) nginx: `location /org-clipper/ { proxy_pass http://127.0.0.1:14580; }` with
   a TLS certificate. Add rate limiting if you like; do not add basic auth in front, the extension sends only its bearer token.
3. **In the extension** (Options → Server mode): *Server URL* `https://your-vps.example.com/org-clipper`, the token, Save
   (the browser asks to let the extension reach that site; allow it) and *Test*. Plain `http://` is accepted only for
   localhost and gets an "unencrypted" warning anywhere else.

What the receiver does for remote use: it **refuses to start** bound to a non-loopback address with a token shorter than 24
characters, **warns** when it is bound to a non-loopback address or the token file is readable by others, and always requires the
token (there is no unauthenticated mode). Clips that fail to reach the VPS wait in the offline queue and are retried.
Firefox needs the extension's `moz-extension://UUID` origin allowed (above); the token is never logged or printed.

**Why the token and not SSO for `/clip`**: the oauth2-proxy session is a
cookie for your domain; the extension calls the server from its own origin
(service worker / popup), so the cookie isn't sent (`credentials: 'omit'` and
third-party cookie rules), and an expired session would answer with an HTML
redirect to Google instead of JSON. The route therefore sits outside the SSO
gate and is protected by a 256-bit bearer token over HTTPS, compared in
constant time; nothing else on the domain changes (Doom itself stays behind SSO).

## Security notes

* Local mode makes no network requests of its own. The page is converted inside the extension, and files are written
  only into the folder you picked (paths with `..` are refused) or into Downloads. Template text is parsed as
  data, so a template, including an imported one, cannot run code. The folder handle stays in the extension's
  IndexedDB. *Forget folder* in Options removes it, and the browser's site settings can revoke access.
* Receiver binds 127.0.0.1 by default; reach it via Caddy (HTTPS) or an SSH tunnel. A non-loopback `--host` prints a warning
  and is refused with a token shorter than 24 characters (0.10.1); plain `http://` to a non-local server URL is flagged in Options.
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
* Destinations from the browser: Emacs expands them, resolves symlinks
  (`file-truename`) and refuses anything outside `org-clipper-allowed-roots`
  (default `org-directory`), non-`.org` note files, and directories as notes.
  The receiver also rejects empty paths, NULs/newlines and non-`.org` files.
* Highlights stay in your browser profile (Options → Export JSON / delete).
* Local images (0.7, opt-in): the receiver only fetches `http(s)` URLs whose every
  resolved address is public (no loopback, private, link-local, CGNAT, multicast
  or reserved ranges, also after redirects), connects to the address it checked,
  keeps only real image bytes under count / size / time caps, sends no token or
  cookies, and spools them mode 600. Emacs writes them only inside
  `org-clipper-allowed-roots`, under hash names. The extension fetches an image
  itself only when the receiver asks (401/403), and posts the bytes only to the
  configured receiver.

## Development and tests

```bash
scripts/test.sh                       # server unittest + ERT + node --test + build (+ web-ext lint with WEB_EXT_DIR)
python3 scripts/build-extension.py    # dist/chrome/, dist/firefox/, dist/*.zip|*.xpi, dist/SHA256SUMS
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e.mjs /tmp/shots   # Chromium + live Emacs (0.2 features)
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e3.mjs /tmp/shots  # Chromium: Emacs-busy fix + keyboard (0.3)
python3 scripts/e2e_firefox.py /tmp/shots                                            # Firefox ESR + live Emacs
python3 scripts/e2e3_firefox.py /tmp/shots                                           # Firefox: Emacs-busy fix + keyboard
PLAYWRIGHT_DIR=… node scripts/e2e9.mjs /tmp/shots     # Chromium, Local mode (0.9): onboarding, OPFS folder, queue + reconnect, downloads, editor, phone
python3 scripts/e2e9_firefox.py /tmp/shots            # Firefox, Local mode: downloads
PLAYWRIGHT_DIR=… node scripts/e2e10.mjs /tmp/shots    # Chromium (0.9.2): folder survives a restart, deleted folder, always-on floating button
PLAYWRIGHT_DIR=… node scripts/e2e11.mjs /tmp/shots    # Chromium (0.10): phone emulation: default floating button, drag, capture sheet, remembered template, launcher popup
python3 scripts/e2e11_firefox.py /tmp/shots         # Firefox (0.10): capture sheet in reader view, Downloads destination
PLAYWRIGHT_DIR=… node scripts/e2e12.mjs /tmp/shots    # Chromium (0.10.1): nested Downloads subfolder; Server mode against an https://vps.test URL behind a TLS proxy
python3 scripts/e2e12_firefox.py /tmp/shots         # Firefox (0.10.1): the same on Firefox ESR (needs openssl for a throwaway certificate)
python3 scripts/parity-local.py                       # Local mode vs Emacs: the same clips filed both ways must be identical
python3 scripts/gen-golden.py                         # regenerate extension-tests/golden/*.org with the receiver + pandoc
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e4.mjs /tmp/shots  # Chromium: reader view, hl: marks, phone UI (0.4)
python3 scripts/e2e4_firefox.py /tmp/shots                                           # Firefox: reader view + clip with hl: marks
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e5.mjs /tmp/shots  # Chromium: offline queue (0.5), isolated receiver + scripts/lossy_proxy.py
python3 scripts/e2e5_firefox.py /tmp/shots                                           # Firefox: offline queue
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e51.mjs /tmp/shots # Chromium: per-clip tags (0.5.1)
python3 scripts/e2e51_firefox.py /tmp/shots                                          # Firefox: per-clip tags
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e6.mjs /tmp/shots  # Chromium: template fields (0.6)
python3 scripts/e2e6_firefox.py /tmp/shots                                           # Firefox: template fields
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e7.mjs /tmp/shots  # Chromium: local images (0.7), isolated receiver + local image site
python3 scripts/e2e7_firefox.py /tmp/shots                                           # Firefox: local images
PLAYWRIGHT_DIR=/path/with/node_modules/playwright node scripts/e2e8.mjs /tmp/shots  # Chromium: themes (0.8), writes /tmp/shots/themes/*.png
python3 scripts/e2e8_firefox.py /tmp/shots                                           # Firefox: themes
node scripts/theme-to-elisp.mjs --all docs/org-reader-themes                        # regenerate the org-reader.el face files
scripts/reset-e2e-org.sh              # test box only: move the e2e outputs out of ~/org
```

* `server/tests`: HTML cleaning, pandoc, HTTP auth/CORS/base path, clip
  options and destination sanitising, `/destinations`.
* `emacs/test`: fields, option precedence (clip > template > defaults),
  highlight styles, colour tags, standalone files, headline targets,
  `/destinations` listing, and path traversal (`../`, absolute paths,
  `~/../..`, symlinks out of the root, non-`.org`).
* `extension-tests`: site-rule matching (domains, path prefixes, globs,
  regexes, precedence), rule import validation, option defaults; leader
  combos, keymap conflicts, typing detection, template rotation and fuzzy
  matching, "nothing selected" handling, and the template list surviving an
  offline / busy / timed-out server.
* `server/tests` (0.3): a fake Emacs that hangs like one stuck in a prompt:
  `/templates` answers from the saved list in under 4 s, clips fail fast with
  503 and the reason, `/templates` does not queue behind a running clip.
* `emacs/test` (0.3): changed-on-disk target reverted, modified + changed
  refused, a prompting template errors instead of blocking, forced content
  not dropped.
* `scripts/e2e3.mjs` / `scripts/e2e3_firefox.py`: changed-on-disk clips.org
  plus a selection clip; Emacs blocked by a real `y-or-n-p` (dropdown filled
  from the saved list at once, busy status line, clip error in ~2.6 s, `C-g`
  pressed in Doom through the xpra HTML5 client, popup heals by itself);
  leader menu, `t`/`T`, fuzzy picker, highlighter keys, `p`/`H`/`l`/`f`,
  popup keys, Options → Keyboard (duplicate refused, new leader live), and
  page keys / text fields left alone.
* `server/tests` (0.4): `hl:` marks (notes, emphasis inside, split text
  nodes merged, links win / split, unsafe text kept plain, colours, headings
  and lists, mark modes in the payload). `emacs/test` (0.4): `:reader-tag`
  (auto / t / nil / popup override / old defaults plist), `label (colour)`,
  the `hl:` link fallback. `extension-tests/reader.test.mjs`: the content
  scripts' copies of the defaults, reader settings clamping, reader keys vs
  highlighter keys, popup key, mark modes, the reader tag in clips, manifest.
* `scripts/e2e4.mjs` / `scripts/e2e4_firefox.py`: a page highlight, leader `r`
  → reader view (page styles off, ads/sidebar dropped, highlight re-anchored,
  nothing executable in the article), `+ ] z j` and focus dimming, highlight
  + note made in reader view, light theme / fonts, clip from reader view into
  a standalone file with `#+filetags: :reader:` and `[[hl:…]]` marks, `Esc`
  → the new highlights are on the page, popup `v`, Options → Reader view
  (clash refused, key saved), and under phone emulation the floating button
  and touch toolbar (all targets ≥ 44 px, tap a colour to highlight).
* `server/tests` (0.5.1): `GET /tags` shape and auth, mode-600 cache, busy Emacs serves the cache (or an empty list) without hanging `/templates`. `emacs/test` (0.5.1): merge order (ad-hoc + template + colour + reader), heading tags vs `#+filetags` on a standalone file, suggestions from alists and agenda files, cap, and `org-clipper-suggest-agenda-tags` nil. `extension-tests`: `oclTagsOf` / clean / merge / completion filter, `g`/`G` keymap, queued clip keeps its tags.
* `scripts/e2e51.mjs` / `scripts/e2e51_firefox.py`: popup types a new tag (autocomplete from `GET /tags`), the heading contains it plus the template defaults; leader `g` then `H` files a highlights-only clip with the tab's tags; Chromium also checks the phone *Tags* button (≥ 44 px).
* `server/tests` (0.6): field sanitising (id shape, NULs, caps, junk types, count cap), fields reach Emacs and `/convert`, a retried clip with fields files once. `emacs/test` (0.6): `/templates` lists `:fields`, `:var` and defaults (including `:site`), values are data (`%^{}`, Lisp-looking text, newlines), required missing fails before capture (nothing written), a bad choice is refused, a non-interactive `%^{}` template is refused clearly, definition errors (reserved or duplicate ids, bad defaults), an interactive template leaves a required field open. `extension-tests/fields.test.mjs`: normalising, defaults / skipped optionals / required validation, carrying answers across a template change, `buildClip`, quick clip defaults, the blocked quick clip's toast, the leader asking only when needed, leader `e`, interactive templates; `queue.test.mjs`: queued clips keep their fields.
* `scripts/e2e6.mjs` / `scripts/e2e6_firefox.py`: popup fills a choice and a text field (the filed Org contains them, Preview shows them), a required field blocks Clip, answers carry across a template change; leader step-through with a required text field and leader `e` with a choice list; quick clip files the defaults and opens no form; a required field with no default blocks the quick clip with a visible toast. Chromium also: fields survive the offline queue (server down → queued → filed later with its answers), `%^{}` refused over HTTP with the clear message, and under phone emulation *Clip* opens the full-width form (44 px buttons, required check, typed value filed).
* `server/tests/test_images.py` (0.7): the address check (loopback, private, link-local, CGNAT, IPv4-mapped, NAT64, 6to4, multicast), literal private hosts and numeric IP forms, `file:` / `data:` / `ftp:` / `javascript:` and userinfo URLs, a host whose DNS answer includes a private address (mocked `getaddrinfo`, never connects), the connection pinned to the checked address, magic-byte sniffing, candidates taken from the Org links; against a local image server: JPEG/PNG/GIF/WebP/AVIF saved mode 600 in a mode-700 spool, same bytes once, HTML served as `image/png`, SVG, too large with and without `Content-Length`, 404, 403, redirect loops, a redirect to a private host, count / total caps, a slow image that hits the time cap without stalling the rest, browser-provided bytes; `POST /clip`: off by default (nothing fetched), Emacs gets the files, the spool is cleaned, 401/403 → 409 `need_images` without calling Emacs, the retry with `image_data`, the receiver's own port blocked, `/convert` lists candidates without downloading. `emacs/test` (0.7): standalone `[[file:attachments/…]]` and `:IMAGE:`, linked images, hash reuse across clips, org-attach (ID added, `org-attach-dir` finds the files), method and folder settings, a bad folder or a symlink out of the roots keeps the remote links, rollback when the capture fails, the option's `auto`. `extension-tests/images.test.mjs`: the option and `auto`, `buildClip`, the 409 round with cookies (non-images and `file:` dropped), browser caps, status text.
* `scripts/e2e7.mjs` / `scripts/e2e7_firefox.py`: a local image site (a PNG, a JPEG, a copy of the PNG, a 6 MiB image, HTML served as an image, an image on the receiver's own port, and a cookie-only image); a template with `:save-images t` files `[[attachment:…]]` links with the files in the entry's attach folder (the cookie-only one via the browser), the rest stay remote; the popup toggle on a standalone template writes `[[file:attachments/…]]` and a second clip reuses the files; a queued clip downloads its images at delivery; a reader-view clip keeps its images; the spool is empty afterwards.
* `server/tests` (0.5): `clip_id` validation, the ledger (record, expiry, size
  cap, mode 600, survives a restart, corrupt file ignored), a repeat answered
  `duplicate` without Emacs, once under concurrency, interactive and failed
  clips not recorded. `emacs/test` (0.5): the clip-id ring (duplicate returns
  the first location, limit, ids per template, no id = no dedupe).
  `extension-tests/queue.test.mjs` (26): a fake receiver and a fake `chrome`:
  write-ahead, FIFO, retryable vs refused, auth stop, backoff schedule, health
  probe, lost answer, restart persistence, quota (slimming, refuse,
  drop-oldest, storage errors), badge, interactive and `queue:false` direct.
* `scripts/e2e5.mjs` / `scripts/e2e5_firefox.py`: an isolated receiver (own
  port, token and state) behind `scripts/lossy_proxy.py`, real Emacs. Receiver
  stopped → selection, full page and link clips from the popup, a link clip with
  the leader key (and, in Chromium under touch emulation, a selection clip from
  the phone toolbar) are queued; badge, popup box, leader `q` list and the phone
  chip show them; Retry / Discard; receiver started → each filed **exactly once,
  in order**; then the **lost answer** (proxy forwards the clip and drops the
  response): the retry is answered *duplicate*, one heading; and once more with
  the receiver ledger deleted (Emacs' own id memory). Chromium also checks the
  Options page and the 44 px phone targets.
* `scripts/e2e.mjs` (Chromium, `dist/chrome`): options-page site rules and
  rule tester, gruvbox dark/light screenshots, mouse-drag highlighting,
  annotations, reload persistence, `:sites` preselection with the reason
  shown, toggles prefilled from the template and overridden, destination
  override into a note under a heading, traversal refused, `:destination`
  file target, *pin to site*, quick-clip bookmark, standalone `.org` file.
* `scripts/e2e_firefox.py` (Selenium + geckodriver, Firefox ESR): temporary
  add-on install of the `.xpi`, host permission check, options page filled in
  through the UI, highlights + an annotation typed into the on-page editor,
  reload persistence, popup clip with overrides into a standalone folder,
  traversal refused, site rule, and the unsigned-install check (refused by
  default, accepted with `xpinstall.signatures.required=false` on ESR).
  Marionette cannot navigate to `moz-extension://` URLs, so the test opens
  extension pages as tabs through the browser chrome context
  (`geckodriver --allow-system-access`); the popup is tested as a tab
  (`popup.html?tab=ID`), not as the toolbar panel.

## Known gaps vs Obsidian Web Clipper

Local mode (0.9): no image saving (images stay web links; Server mode saves them); templates cannot run Lisp (by
design); in Downloads mode a clip cannot be appended to an existing file, so each one is its own file; the browser
may ask for folder access again after a restart (always on Android; on desktop, choose “Allow on every visit” to avoid it); tag suggestions come from recent clips and
`.org` files in the folder (up to 300 files), not from an Org agenda; *Import from receiver* copies options and
destinations but regenerates the template text; folder access needs a Chromium browser (Firefox has no File System
Access API for extensions); the Vivaldi-on-Android flow is untested on a real device.

Themes (0.8): the reader's article font stays the reader's own serif / sans / mono setting (a theme sets UI and mono fonts, not the
article font); the reader view and the on-page menus use their own surface's theme, so a mixed per-surface setup can look mixed;
custom CSS cannot use `url()` (so no background images or web fonts, by design); web pages that restyle every element with `!important`
can still override marks; fonts are only used if installed (no font loading); the org-reader face files are generated, not live,
so after editing a theme you re-run the script and reload; Gruvbox light is kept as shipped and does not pass AA for dim text and accent
(see the contrast panel).

No `{{var|filter}}` pipeline (use Elisp in
`%(...)` instead), no side panel, no AI interpreter, no
undo/redo for highlights, highlights on dynamic pages may not re-anchor if the
text changes. See `docs/obsidian-clipper-study.md` for the study of the original.

Local images (0.7): SVG images keep their web link; image caps are receiver
flags, not Emacs options; images are not deduplicated across folders (each
attach folder has its own copy); an interactive clip that you abort in Emacs
leaves its saved images behind. The roadmap's optional leader `I` (toggle
images for one clip) is not implemented: use a template with `:save-images` or
the popup toggle.
