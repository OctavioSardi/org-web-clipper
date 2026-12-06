# Changelog

## 0.11.3 (2026-12-05)

Fixes leader template field step-through, makes every clipped highlight visible to Orgwise across all templates and modes, and hardens reader settings persistence and the e2e suite.

* **Leader template fields step-through (`leader e`) fixed.** Stepping through multi-field templates (`Enter`, `Tab`, `Shift+Tab`, `Backspace`, choice clicks, and `Alt+Enter`) now disarms the active input's `blur` cancellation handler before programmatic DOM re-renders instead of cancelling with *"Fields cancelled: nothing clipped"*, while preserving v0.11.2's Vimium `Escape`-blur exit behavior.
* **Orgwise-visible inline `[[hl:…]]` marks across all highlight layouts.** Both Server+Emacs and Local modes now preserve highlight marks in selections, track which highlights actually landed inline in `:content` or `:selection`, and wrap any highlight not already inline in the rendered body as `[[hl:COLOR][text]][fn:: note]` inside `:highlights` (`quote`, `subheading`, `list`) and `:highlight-list`—covering highlights-only (`wr`), list/content-less (`wm`, `:highlight-style 'list`, `:include-content 'none`), selection clips, and highlights stripped by Readability or dropped inside links. Duplicate `- Note ::` lines and list note sub-bullets are omitted whenever `[fn:: note]` is attached inline, and multi-paragraph text, embedded Org links, bracketed text/notes, and list-item truncation are handled safely.
* **Serialized reader settings persistence & deterministic `e2e4`.** `reader.js` now serializes and coalesces `chrome.storage.local` writes and re-applies in-flight/pending patches in `storage.onChanged` so rapid key sequences (`+ + ] z`, `F F b`) never clobber newer changes; Chromium and Firefox `e2e4` tests replace fixed sleeps with explicit waits and focus checks.
* **Resilient `e2e3` Doom unblock cleanup.** Both Chromium and Firefox `e2e3` runners wrap the blocked-Emacs phase in `try/finally`, decouple sending `Control+g` from screenshot capture, and guard the simulated `y-or-n-p` prompt with `(with-timeout …)` so Doom Emacs never stays stuck at a prompt.
* **Secret-safe shared xpra Doom helper.** Centralizes xpra Doom connections in an in-repo helper that passes credentials via `sessionStorage` or the HTML5 prompt (never in the URL) and redacts secrets from thrown errors and logs.
* **Guarded e2e Org reset script.** `reset-e2e-org.sh` refuses to touch files unless the target directory contains `.org-clipper-e2e-sandbox` or the caller explicitly passes `--yes` / `OCL_E2E_ALLOW_ORG_RESET=1`, adds `--org-dir` and `--dry-run` support, and refuses to silently discard modified Emacs buffers unless `--force` is given.
* Tests: Blink-accurate `replaceChildren()` blur tests for `leader e`, out-of-order async storage race tests for `reader.js`, Lua filter / Emacs ERT / Local parity tests for inline highlights across all layouts, and automated CLI/unit tests for the xpra helper and `reset-e2e-org.sh`.

## 0.11.2 (2026-12-04)

Typing inside Org Web Clipper's on-page text-input overlays now coexists cleanly with Vimium and site keyboard shortcuts.

* **Open shadow root for the on-page UI host.** The highlighter/leader UI host now attaches its shadow root in `open` mode
  (preserving full Shadow DOM CSS isolation) so Vimium's `InsertMode` and site shortcut handlers can traverse
  `shadowRoot.activeElement` to the focused `<input>`, `<textarea>`, or `<select>` inside the fuzzy template picker
  (leader `/`), tab tags editor (leader `g`), template fields overlay (leader `e`, step-by-step and form layouts), and
  highlight annotation editor (leader `a` or clicking a mark) instead of intercepting typed letters.
* **Clean `Escape` and `blur` handling when Vimium swallows `Escape`.** When Vimium exits Insert mode on `Escape` by
  blurring the focused input and suppressing the keydown event, single-input overlays (`pick`, `tags`, single-step `fields`)
  exit cleanly on blur without stranding an open overlay, and top-level `Escape` / `Ctrl+G` fallback handlers close
  multi-control forms and the annotation popup even after their input is blurred. Moving focus between controls or clicking
  suggestions, chips, swatches, `<select>`, `<textarea>`, Save, or Delete keeps working normally.
* **Shadow-aware typing guard.** The highlighter's `isTyping` check now traverses open shadow roots so bare highlighter-mode
  keys never fire while typing inside an open-shadow control.
* Tests: Node `vm` tests covering open-shadow `activeElement` traversal across all four input overlays, Vimium-style
  `Escape`-blur dismissal, multi-control focus/click preservation, and top-level `Escape` / `Ctrl+G` fallback exit.

## 0.11.1 (2026-12-04)

`r` in the leader (which-key) menu opens reader view as reliably as the popup's Reader button.

* **Leader keys work on tabs injected on demand.** Tabs open before an install, update or reload, and Firefox/Zen tabs
  reached through active-tab access, get the highlighter injected when the leader shortcut is pressed. That injection
  left out the physical colour-key helper (`content/color-key.js`), so the menu opened and `Esc` closed it, but `r` and
  every other bound key threw *oclColorIndexFromEvent is not defined* until the page was reloaded. The helper is now
  injected with the theme and the highlighter in manifest order, a tab already injected by 0.11.0 without it is repaired
  on the next leader or highlighter call, and a missing helper counts as "not a colour key" instead of aborting the key.
  `1`–`6` (AZERTY and numpad included) behave the same as on tabs loaded at page start.
* **Coexistence with Vimium and site keyboard shortcuts.** While the leader menu, preview or queue overlay is open, a
  temporary visually-hidden read-only `<input>` under `<html>` holds focus so keyboard-navigation extensions (Vimium,
  Tridactyl, Surfingkeys) and site capture-phase shortcut handlers (Reddit, GitHub, Gmail) enter insert/typing mode and
  pass single keys like `r` straight through instead of reloading the page or triggering site shortcuts. Any active page
  text selection is snapshotted and restored when the menu closes (including when Vimium eats `Esc` by blurring the
  input).
* **Iframe focus no longer swallows leader keys.** Opening the leader menu while focus is inside an iframe (embeds,
  videos, ad frames, including shadow-hosted iframes) pulls focus back to the top window and restores it if cancelled
  with `Esc`/`Ctrl+G`. When focus is already in an editable field, focus is left alone.
* **The on-page UI comes back after SPA re-renders.** If a page script detaches the overlay host, the leader menu or the
  next toast re-attaches it.
* **Reader view failures say why.** `r` waits for the reader to toggle and shows an error toast if it throws. When
  Readability cannot be loaded, the toast gives the reason: the background's scripting or permission error, or
  *Extension was reloaded: refresh the page* when the tab's content script belongs to an older extension instance.
* Tests: Node `vm` tests that run `ensureHighlighter`'s real script list in a simulated page and press leader keys
  through the page's listeners (clean tab, 0.11.0-injected tab, focused iframe, a rejecting reader), and for the
  Readability error messages. Checked in headless Chromium against the built extension: a dynamically injected tab
  (leader `r` opens reader view, the popup's Reader closes it, `1`–`6` still pick colours) and a tab whose iframe held
  focus, both without page errors.

## 0.11.0 (2026-12-04)

Own your templates in Emacs, and hide the out-of-the-box ones in Server mode.

* **Built-in templates are tagged.** The starter templates installed by `(org-clipper-use-example-templates)`
  (`wa`, `wb`, `wk`, `wn`, `wr`, `ww`) are now marked `:builtin`, and `GET /templates` reports `"builtin": true` for
  them. Templates you define with `(org-clipper-add-template ...)` are `"builtin": false`, including ones that reuse a
  starter key such as `wa` (redefining a key makes it yours).
* **Options → Server mode → *Disable out-of-the-box templates*.** Off by default. When on, the starter templates are
  hidden everywhere in the extension (popup, keyboard leader, quick clip, reader-view capture sheet, site rules and the
  default template); your own templates stay. Toggling applies at once, online or offline (the cache keeps Emacs' full
  list and the filter is applied on the way out). A template without the flag (older Emacs package or receiver) counts
  as yours. Local mode is not affected.
* **Clear empty states, no hidden fallbacks.** With the option on and no templates of your own, the popup says *No
  templates of your own in Emacs* and the hint explains how to define one or turn the option off. Whenever a template
  list is known (live or cached), a remembered quick template, active template or popup draft pointing at a hidden
  template is not used.
* **Starter templates as your own Elisp.** `org-clipper-example-templates-elisp` returns the six starter templates as
  standalone, editable `(org-clipper-add-template ...)` forms (plus `(unless org-clipper-default-template (setq org-clipper-default-template "wa"))`), and
  `M-x org-clipper-insert-example-templates` inserts them at point. Paste them into your config in place of
  `(org-clipper-use-example-templates)` to inspect and change them the Emacs way. Both are generated from the same
  definitions the helper installs, so they cannot drift.
* Tests: Emacs ERT for the `:builtin` flag, overrides and the generated Elisp (evaluates to the same templates, all
  user-owned); Node tests for the filter, the empty states and stale-cache filtering; a receiver test that the `builtin`
  flag survives its template cache.

## 0.10.1 (2026-11-29)

Choose where clips go on Firefox and Android, use a remote server from there, and share to other apps.

* **Downloads subfolder.** Firefox (and Firefox for Android) cannot give an extension a folder picker, so the folder that
  *can* be chosen is a subfolder of Downloads. Options → *Downloads subfolder* (default `org-clips`; nested like
  `org/inbox`) is used by every Downloads write, shown in the reader capture sheet with *Change folder…* and *Copy path*,
  and in the phone launcher. The hint says what to give Syncthing: `Downloads/<subfolder>` (on Android usually
  `/storage/emulated/0/Download/<subfolder>`). The value is sanitised: relative only, no `..` anywhere, no absolute or
  drive paths, illegal characters become `_`, repeated slashes collapse, and an empty or invalid value falls back to `org-clips`.
* **Server mode over HTTPS on Firefox and Android.** Checked end to end against a remote `https://` URL with a path prefix:
  the bearer token header, extension origin check, mixed content and the offline queue (an outage is queued and filed once).
  The Server URL field reads *Server URL (e.g. https://your-vps/org-clipper)* and is normalised; plain `http://` to a
  non-local host warns, URLs with credentials are refused; Save and Test ask the browser for access to that origin from the
  tap (Firefox needs the user gesture), and a blocked request says so instead of "failed to fetch".
* **Receiver:** a non-loopback `--host` prints a warning and is refused with a token under 24 characters; a group/other
  readable token file warns. The token is never logged.
* **README:** the minimal safe VPS setup (loopback receiver, TLS reverse proxy, token, a template filing into the synced
  `~/org/inbox`), the Firefox folder limits, and Syncthing notes.
* **Share to app (best effort).** On touch devices the capture sheet has **Share to app**: the clip as Org text (page URL
  on the first line, so apps like [Bloom](https://github.com/rrajath/bloom) get it as `%shared_url`) through the Android
  share sheet; no share sheet, or a refusal, copies the text to the clipboard with a message. Not tested on a real device.
* Tests: sanitizer and path building, remote-URL handling, share text and fallbacks, receiver remote-use checks, and e2e
  scripts (`e2e12`, Chromium and Firefox) for the nested subfolder and for Server mode against a non-localhost HTTPS name.

## 0.10.0 (2026-11-29)

Mobile first. The toolbar popup is awkward on Firefox for Android, so the phone UI moved onto the page.

* **The floating button is always there on touch devices.** No more `isProbablyReaderable` gate: every page on a
  phone or tablet gets the 📖 button (Options → Reader view still has *Never*). It is 64 px, sits bottom-right above
  the system bar (safe-area inset) and **can be dragged** anywhere; the spot is remembered. It still lives under
  `<html>` with the 0.9.2 keeper, so pages cannot remove it.
* **Capture controls in reader view.** The top bar (font size, theme, highlighter) gets a 📋 button and, in the
  corner, the floating button turns into 📋 on a phone. Both open a **capture sheet**: a bottom sheet on phones (a
  dropdown on desktop) with the **template** picker (the same templates as the popup), **where clips are saved**
  (`Downloads/org-clips` on Firefox / Android; the folder or Downloads on Chromium with folder access), the highlighter
  toggle, **Clip page** and (with text selected) **Clip selection**. Large targets (44–52 px), the bar wraps, and the
  settings panel (Aa) is a bottom sheet on phones too.
* **Remembered choices.** The last template picked in reader view (`readerTemplate`) is the active template of the next
  reader view you open; the destination choice is saved as before (`localWriter`).
* **The toolbar popup on a phone is a small launcher**: it opens reader view on the current page, tells you where
  clips land, and links to Options. The full form is still one tap away (*Full popup*) and unchanged on desktop.
* **Android: Downloads, no folder prompt anywhere.** A fresh install on Android starts in Local mode with the
  Downloads writer; the welcome page and Options never offer a folder picker there and say
  “Downloads/org-clips (point Syncthing at that folder)”.
* Removed the now unused `Readability-readerable.js`.

## 0.9.2 (2026-11-28)

Fixes for 0.9.1: the permission loop, a folder that disappears or is forgotten, and the floating reader button.

* **“Allow” kept coming back: a missing folder.** The saved folder handle pointed at a directory that no longer
  existed (deleted or moved). Every access then failed with `NotFoundError`, and the popup treated it like a
  permission problem and asked again, forever. Now the extension tells the two apart: it probes the folder after
  access is granted, and a missing folder gets its own state. The popup and Options say “the clip folder no longer
  exists or was moved”, offer **Choose folder** (opens Options, where the folder picker works) and **never ask for
  permission again** for that handle. Clips wait in the queue (or are downloaded, if *If the folder is locked,
  download the clip* is on) and are filed as soon as you pick a folder. If the folder comes back, the state heals by
  itself. Subfolders inside the chosen folder are still created on demand.
* **No permission prompt when the popup opens.** 0.9.1 asked on every open. That is gone: access is requested only
  from a click (*Clip to Org* or *Reconnect folder*). If the browser cannot show the prompt from the toolbar popup,
  Reconnect opens the reconnect page in a tab, where it can.
* **The extension remembers the folder's name** in plain storage next to the handle, and asks the browser to keep
  its storage (`unlimitedStorage`, `navigator.storage.persist()`). If a browser ever returns no handle after a
  restart, the popup says “the browser no longer has access to the clip folder ‘org’, choose it again” instead of
  silently going back to Downloads/org-clips.
* **Floating 📖 with “Always show” on.** The button now lives directly under `<html>` with `!important` inline
  styles, so page scripts that replace `<body>`, `body > *` rules, or CSS that hides unknown elements can't remove or
  hide it. It is put back when a page script removes it and re-checked on `pageshow`, tab focus, navigation (SPA
  included), resize, and every 2.5 s. It is injected into tabs that were open before the install, update or reload
  when you switch it on. On a pinch-zoomed phone page it is pinned to the visible viewport.

## 0.9.1 (2026-11-28)

Reconnect the local folder less often, and make Reader view easy to reach.

* **Why “Reconnect folder” kept coming back.** A grant from *Choose a folder* lasts only while an extension page
  (the popup, Options, onboarding) stays open. The Manifest V3 service worker is not a tab, so the session grant is
  dropped as soon as the popup closes. The code also never called `requestPermission()` on the stored handle, which
  is the call Chrome 122+ (desktop) needs to offer **Allow on every visit** — the option that keeps access after a
  restart. Android still cannot keep the grant across a browser restart; one allow per session is the platform limit.
* **What changed.** After a folder is picked, and whenever the popup opens or you tap *Clip to Org* / *Reconnect
  folder*, the extension calls `requestPermission()` in that page (those taps are a user gesture). Choose *Allow on
  every visit* when you see it. Reconnect no longer opens a new tab: it happens in the popup and then files the queue
  at once. If the service worker still cannot see a grant that the popup just received, the popup writes the file
  itself. Options can turn on *If the folder is locked, download the clip instead of waiting* so a keyboard clip is
  never stuck in the queue.
* **Reader view button** moved to a bar under the popup header, visible without scrolling, on desktop and on a phone
  (44 px target). The old button at the bottom of the popup is gone.
* **Always show the floating 📖 button:** a prominent checkbox in Options → Reader view and next to the popup button.
  With it on (`fab: 'on'`), the button appears on every page, including desktop and pages that do not look like
  articles. In *auto* mode the page is checked again as it loads (mutations, `load`, delayed passes), so a late
  article still gets the button.

## 0.9.0 (2026-11-28)

Local first: the clipper works without a server. The receiver + Emacs path is now **Server mode** (Advanced).

* **Mode setting** (Options → *Where clips go*): **Local** (the default for new installs) or **Server**. Installs that
  already have a receiver token stay in Server mode. A first-run **Welcome** page asks: choose a folder, download clips,
  or connect a server (URL + token, tested before it is saved). Every receiver call still goes through one gateway
  (`oclFetch`). In Local mode `local.js` answers the same paths with the same JSON, so the popup, leader key, phone
  toolbar, reader view and offline queue run unchanged in both modes.
* **HTML→Org in the extension** (`org-convert.js`, no dependencies): a port of the receiver's cleaner, pandoc's HTML
  reader and Org writer, `hl-marks.lua` and `tidy_org`. It handles lists and nesting, code blocks with languages,
  tables (header rules, captions, spans), figures, definition lists, escapes, 80-column wrapping, the
  `[[hl:COLOR][…]][fn:: note]` marks and Python-style `urljoin`. **Golden tests** compare it with pandoc 3.1 on 17 fixtures
  (regenerate with `scripts/gen-golden.py`). Ten real pages matched byte for byte during development.
* **Local templates** (`local-templates.js`): the Emacs field engine ported (`:title :link :tags :properties :body
  :highlights :annotations :section :if :var …`, highlight styles, colour tags, reader tag, template fields with
  choices and required values, `%U %u %T %t %?`). The template text is **parsed as data, never evaluated**: only
  `%(org-clipper :keyword "string" n …)` is accepted, and Lisp, nested and quoted forms are refused. The built-in
  templates `wn wa wb wk wr` mirror the Emacs examples. `scripts/parity-local.py` files the same clips through Emacs and
  through Local mode and requires identical files (it is part of `scripts/test.sh`).
* **Options → Local templates**: list, editor (fields, tags, destination, content, reader tag, highlight style, sites
  for site rules, blank lines around, template text) with **live preview** and validation, default template,
  **JSON export / import** (validated), **Import from receiver** (one-shot; the template text is generated because
  the receiver does not send Elisp), reset to built-ins.
* **Writing files**:
  * Chromium (File System Access API, desktop and Android 132+): a picked folder, its handle kept in IndexedDB. A
    template writes either one file per clip (`clips/YYYYMMDD-slug.org` with `#+title` / `#+filetags` / `ROAM_REFS`;
    an existing name gets `-2`) or into a file: at the end, under a heading, under an outline path or in a date tree,
    with headings created as needed and tags realigned. Writes are serialized. The clip id ledger means a retried clip
    is never filed twice.
  * When folder access is lost (after a restart, and always on Android): the clip waits in the queue (503), the
    popup shows **Reconnect folder**, and a one-tap page restores access and files the queue at once (new
    `flush` queue action).
  * Fallback: `chrome.downloads` into `Downloads/<subfolder>/` (default `org-clips`), with conflict-safe names. A
    template that writes under a heading saves the entry as its own file, with a notice. Firefox always uses this.
* **Popup**: a Local status line (folder or downloads), the exact entry and target file in *Preview*, *Save images*
  disabled with a "(Server mode)" note, neutral wording ("Clipped → org/clips/…", "filed when the folder is
  reachable"), and destination hints relative to the folder. Tag suggestions come from recent clips, template tags
  and the folder's `.org` files.
* **Vivaldi on Android** documented: load the unpacked folder, pin it, the Welcome page, reconnecting after a restart.
  Onboarding buttons have 44 px touch targets. The popup and onboarding fit a 412 px screen.
* **README** restructured: Quick start (Local, no Emacs) first, then Local mode, with Server mode as *Advanced*.
* `downloads` permission added (Local mode's fallback writer).
* Receiver: the spooled images of a clip are removed *before* the answer is sent (a test saw the spool still there
  now and then).
* Cached template lists and tag suggestions remember which mode produced them, so a list from Local mode is
  never used in Server mode (or the other way around) right after a switch.
* Tests: `extension-tests/local.test.mjs` (12: parser safety, entries, fields, insertion, standalone names, server
  import, the local API with an in-memory folder and fake downloads), `org-convert.test.mjs` (23), the Emacs parity
  harness, `scripts/e2e9.mjs` (Chromium, 59 checks: onboarding, OPFS folder, every built-in template, fields,
  quick clip, permission loss → queue → reconnect, downloads, Options editor / import / export, reader view, phone
  emulation, import from a receiver, switching modes), `scripts/e2e9_firefox.py` (Firefox, 13 checks: downloads).

## 0.8.0 (2026-11-28)

Deep theme customization. One theme system paints every surface; Gruvbox stays the default.

* **Theme engine** (`extension/theme.js`, dependency-free, shared by the popup, options page, content scripts and the
  node tests): a theme is plain data (27 colour tokens per dark / light variant, shape, highlight settings, CSS snippet)
  turned into CSS custom properties. Precedence: per-surface override > global theme and mode; the reader's own
  dark / light key still wins in the reader. A theme without one variant falls back to the other.
* **Everything is themed**: popup, options page, on-page highlighter bar, annotation editor, leader menu, toasts,
  queue list, template-field forms, reader view (page, panels, marks, selection), phone toolbar, floating button and
  queue chip, and the six highlight colours (page marks, reader marks, swatches everywhere). The hard-coded Gruvbox
  colours in `theme.css`, `highlighter.css`, the highlighter's shadow UI and the reader are now `var(--token, gruvbox)`,
  so nothing renders unstyled before the script runs; a test pins the fallbacks to the Gruvbox built-in.
* **Bundled themes**: Gruvbox (default), Catppuccin (Mocha / Latte), Nord, Dracula (with an Alucard-style light), Solarized
  (dark / light) and Tokyo Night (Night / Day). All have both variants; text colours that fell below WCAG AA were nudged
  (documented per theme); highlight fill opacity is per theme.
* **Options → Appearance**: theme cards with a live preview (popup, reader with all six colours, on-page UI), mode
  (system / dark / light), per-surface overrides, *Reset to Gruvbox*.
* **Custom themes**: duplicate any theme, edit every token with a colour picker and hex field (both variants), corner
  radius, spacing, interface and monospace fonts, highlight style (background / underline / both), opacity and underline
  width; changes are live in every open page and tab. Export / import JSON (`org-web-clipper-theme`, validated: bad
  colours, unknown tokens, silly fonts and out-of-range numbers are repaired, ids never overwrite, a file can never claim a
  built-in id); delete (two clicks).
* **Custom CSS** per theme, sanitized on typing, on import and again when applied: no `url()`, `image-set()`, `@import`,
  `@font-face`, `expression()`, escapes or other resource loaders; selectors are re-scoped so it only reaches the
  clipper's own surfaces (shadow roots, the reader element, extension pages), never the page.
* **WCAG contrast checker**: 15 text / surface pairings (4.5:1 text, 3:1 hints and accent hues) plus body text over each
  highlight fill (advisory), warnings next to the offending tokens and in a list.
* **Page marks and CSP**: marks are coloured through `--ocl-hl-*` properties set on the page's `<html>` with the CSS object
  model, only once the page has a highlight, so strict page CSPs cannot block it and untouched pages stay untouched.
* **org-reader.el**: `scripts/theme-to-elisp.mjs` turns a theme (built-in id or exported file) into a `custom-set-faces`
  form for `org-reader-hl-*`; ready-made files for the six themes in `docs/org-reader-themes/`.
* Highlight names stay semantic (`[[hl:green][…]]`, colour tags, labels): the Org output does not change with the theme.
* Settings: `themeId`, `surfaces`, `customThemes` (the old `theme` setting remains the mode); the reader's theme
  selector is now "like the extension / dark variant / light variant".
* Tests: `extension-tests/theme.test.mjs` (15), `scripts/e2e8.mjs` (Chromium, 125 checks), `scripts/e2e8_firefox.py`
  (Firefox, 54 checks), screenshots of every theme in the popup and the reader in `docs/img/`.
* Known gaps: see README (reader article font is still its own setting; Gruvbox light keeps its original colours and does
  not reach AA for dim text and accent).

## 0.7.0 (2026-11-28)

Images saved locally.

* Opt-in per template (`:save-images t|auto`), globally
  (`org-clipper-save-images`, default nil) or per clip (popup *Save images*
  toggle, marked when it differs from the template). `auto` saves only for
  full-page clips.
* The receiver downloads the images of the clipped HTML that pandoc turned into
  Org image links, before taking the Emacs lock: `http`/`https` only, no
  userinfo, at most 3 redirects; every resolved address must be public (loopback,
  RFC 1918, link-local / cloud metadata, CGNAT, multicast, reserved, IPv4-mapped,
  NAT64 and 6to4 forms refused, on every hop) and the socket connects to the
  checked address (no DNS rebinding); magic-byte sniffing keeps JPEG, PNG, GIF,
  WebP and AVIF (SVG keeps its web link); caps `--image-max-count` (20),
  `--image-max-bytes` (5 MiB), `--image-max-total` (20 MiB), `--image-timeout`
  (20 s for the whole clip); no token or cookies sent; files spooled mode 600
  under hash names and removed after the Emacs call.
* Emacs places them: `org-attach` for entries under a heading (an `:ID:` is
  added, or `:DIR:` when the template set its own ID; links
  `[[attachment:…]]`), or an `attachments/` folder beside standalone files and
  for interactive / non-entry templates (relative `[[file:attachments/…]]`
  links, fine for Syncthing and a VPS with another path).
  `org-clipper-image-method` / `:image-method` (auto, attach, directory),
  `org-clipper-image-dir` / `:image-dir`. The folder must be inside
  `org-clipper-allowed-roots`. Same bytes = same file (SHA-256 names), reused
  by later clips in the same folder. The `:IMAGE:` property is rewritten when
  that image was saved. Files written for a capture that then fails are removed.
* Never fails a clip: an image that is blocked, too large, not an image, slow
  or missing keeps its remote link, and the result says why. Popup message and
  toasts: *3 images saved locally (2 skipped: too large, not an image)*.
  Preview notes how many images would be saved, without downloading.
* Images behind a login: the receiver answers 401/403 images with
  `409 {need_images}`; the extension fetches just those with the browser's
  cookies (at most 10, 5 MiB each, 8 MiB total, real images only) and sends
  the clip again with `image_data`. No new permission.
* Offline queue: images are downloaded when the clip is delivered. Reader-view
  clips save the images shown in the reader.
* Clip requests wait up to 75 s (was 45 s), for slow image hosts.
* `--image-allow-host HOST:PORT` (repeatable) opens one private host:port, for
  tests or a LAN image server.
* org-reader.el (companion change): `org-reader-inline-images` shows image
  links inline while reading, capped at `org-reader-image-max-width`.

## 0.6.0 (2026-11-28)

Template fields.

* Templates can declare `:fields` in `org-clipper-templates` /
  `org-clipper-add-template`: `(ID LABEL :choices (…) :default "x"|:title
  :required t :multiline t)`. The extension fetches them with `GET /templates`
  and asks in the browser; the capture template prints the answer with
  `%(org-clipper :var "id")` (alias `:field`). Answers are data, never Lisp:
  the receiver sanitises ids and values, a value is one line unless
  `:multiline`, `%`-sequences typed into a field are filed literally.
* Popup: a *Template fields* box (text, `<select>` for choices, defaults
  prefilled, `e` focuses it); Clip with a required field empty marks and
  focuses it; Preview lists the values; answers whose ids still exist are kept
  when you change the template.
* Leader: a clip goes out at once when every required field has a default,
  otherwise a one-field-at-a-time step-through opens (type or ↑↓ / j k on a
  choice list, Enter next, Tab default, Alt+Enter defaults for the rest,
  Backspace back, Esc cancel); the page selection is kept. `e` sets the answers
  for the next leader clip from that tab.
* Phone: *Clip* opens a full-width form (native selects, 44 px buttons) only
  when a required field has no default.
* Quick clip and the context menu use the defaults and never open a form or
  Emacs; a required field with no default stops them with a clear toast.
* Fields are part of the clip body, so they survive the offline queue and the
  `clip_id` retry.
* Checked in Emacs before anything is captured: a value not in `:choices` or an
  empty `:required` field fails the clip with a message; `org-clipper-add-template`
  rejects reserved (`title`, `tags`, `note`, …), duplicate or malformed ids.
* A non-interactive template that still asks `%^{…}` is refused up front with a
  message that points at `:interactive t` and `:fields`.
* New `/clip` and `/convert` body key `fields` (`{id: text}`, at most 30 entries,
  4000 characters each). New leader key `e` (`edit_fields`, configurable).
* Fixed: the phone toolbar *Clip* button did nothing since 0.5.1.
* Update: restart the receiver, reload `org-clipper.el`, reload or update the
  add-on. Templates without `:fields` are unchanged.

## 0.5.1 (2026-11-28)

Per-clip tags.

* Ad-hoc tags on any clip, including highlights-only (`H`) and standalone
  files, not only the template's `:tags`. They merge with the template, colour
  and reader tags (duplicates dropped). Invalid characters are rewritten to `_`.
* Popup Tags field autocompletes from `GET /tags` (Space or comma adds a tag).
  The hint says heading tags vs `#+filetags`. `g` still focuses the field.
* Leader `g` opens a tag prompt (type, completions, Tab/Enter add, Backspace
  drops the last, Esc keeps the set); `G` clears it. The set is remembered per
  tab and sent with the next `c` / `f` / `s` / `l` / `H`. Quick clip and the
  context menu still use only the template's `:tags`.
* Phone *Tags* button on the touch toolbar (44 px) opens the same prompt. Clip
  is not hidden behind tags.
* `GET /tags` (token and origin locked, like `/templates`) returns suggestions
  from `org-tag-alist`, `org-tag-persistent-alist`, and (by default) tags in
  `org-agenda-files`, capped at 500 (`org-clipper-suggest-agenda-tags`,
  `org-clipper-suggest-tags-limit`). Cached; a busy Emacs serves the last list
  or an empty one, never blanks the UI.
* Tags are part of the clip payload, so they survive the offline queue.
* Update: restart the receiver, reload `org-clipper.el`, reload or update the add-on.

## 0.5.0 (2026-11-28)

Offline queue.

* A clip that cannot be filed (receiver, VPS, Emacs or network down) is kept in
  `storage.local` and retried in order with backoff (5 s, 15 s, 1 min, 5 min,
  then 15 min) instead of being lost. Every clip is written to the queue first
  and sent from there (survives the worker dying); if it cannot be stored it
  is sent directly as before.
* No duplicates: each clip has a `clip_id`. The receiver keeps a ledger
  (`clip-ids.json`, mode 600, 2000 ids, 30 days) and answers a repeat
  `duplicate: true` without asking Emacs; Emacs keeps a ring of recent ids
  (`org-clipper-clip-id-limit`, default 500). A lost HTTP answer never creates
  a second heading. `:clip-id` is a template field.
* UI: toolbar badge with the count (red when a clip was refused), popup box with
  *Retry now* / *Review* and per-clip Retry / Discard, leader `q` (list: `j`/`k`,
  Enter, `x` `x`) and `Q` (retry all), a phone *⏳ N* chip, Options → *Offline
  queue* (on/off, limits, overflow policy, list).
* Quota: 50 clips / 6 MB by default; when full the page body, then the
  selection, are dropped from the new clip, then it is refused or (option) the
  oldest queued clip is dropped.
* Refused clips (400 / 401 / 403 / 404 / 413 / 422 / 500) are marked, do not
  block the rest, and can be retried or discarded. Interactive templates are not
  queued. New `alarms` permission (no install warning). `/health` reports
  `idempotent_clips`; Options → Test connection warns about an old receiver.
* Existing behaviour is unchanged when everything is up (same messages).
* Tests: server 47, ERT 27, node 52 (26 new queue tests), Chromium and Firefox
  e2e of the whole story, including the lost-answer duplicate case.
* Update: restart the receiver, reload `org-clipper.el`, reload or update the add-on.

## 0.4.1 (2026-11-28)

* Fix: in highlighter mode (and in the leader menu) the 1–6 keys did not
  change the highlight colour on keyboard layouts where the number row does
  not type "1"–"6" unshifted (AZERTY and similar), or when the browser reports
  `event.key` as `"Unidentified"`. The keys now follow the physical `Digit1`–
  `Digit6` / `Numpad1`–`Numpad6` keys, so 3 always picks green. Clicking a
  swatch was already fine.
* 1–6 also work when focus is on the highlighter bar itself.
* Tests: colour-key unit tests, and Chromium + Firefox e2e that press 3 then
  highlight and assert a green mark, on the page and in reader view (Chromium
  also sends an AZERTY-like Digit4/Digit5 event).


## 0.4.0 (2026-11-28)

Reader view.

* Readability on a clone of the page, sanitised in an inert document, shown
  in a gruvbox reading view (light DOM, page styles off while it is open,
  everything restored on close). Serif / sans / mono, size, width, line
  height, dark / light, optional focus dimming of all but the current block;
  settings saved for every page (toolbar, keys, Options → Reader view).
* Highlights and notes work in reader view and are stored per page: the ones
  made there are anchored on the page when it closes, and the other way round.
* Clipping from reader view (toolbar, `c`, popup, leader, Alt+Shift+K) clips
  the reader article.
* Keys: leader `r` (new *Reader* group), popup `v`, inside reader view
  `Esc`/`q` `+` `-` `]` `[` `z` `j` `k` `F` `b` `h` `c`; all configurable.
  Context menu *Reader view on/off*; browser command without a default key.
* Phones (Firefox for Android): floating reader button on article pages and a
  touch toolbar on selection (colours, note, clip; 44 px targets). Needs an
  AMO-signed build and a reachable server (VPS `/clip`); see README.

Highlights inside the clipped text.

* New default: highlights become `[[hl:COLOR][text]][fn:: note]` in the page
  content (`<mark data-hl data-hl-id data-note>` from the extension, a pandoc
  Lua filter `server/hl-marks.lua` in the receiver), rendered in colour by
  org-reader.el. Bold and none remain (Options / popup *Marks*); the 0.3
  *Inline marks* setting maps to bold.
* `- Color :: label (colour)` when a colour has a label.
* org-clipper.el registers a plain `hl:` link face when org-reader.el is not
  loaded.

Reader tag.

* `:reader-tag` template option (`auto` by default: on for full-page clips;
  the example `wn` sets `t`, `wk` sets `nil`): adds the tag `reader`
  (`org-clipper-reader-tag`), a file tag in standalone files, so org-reader.el
  opens the clip in reading mode. Popup toggle *Reader tag*; options missing
  from a customized `org-clipper-template-defaults` fall back to the built-in
  defaults.

Tests: Python (hl: marks), ERT (reader tag, labels, link fallback), node
(reader settings and keys, defaults in sync, mark modes), and Chromium /
Firefox ESR end-to-end runs of the reader view (`scripts/e2e4*.mjs|py`).

## 0.3.0 (2026-11-28)

Fix: the template dropdown could go blank after a clip.

* Root cause: a clip runs inside Emacs (`emacsclient --eval`). When the target
  file had changed on disk, `org-capture` asked *"clips.org changed on disk;
  really edit the buffer?"* in the minibuffer and Emacs waited. The receiver
  queued `/templates` behind that clip, the popup's request timed out with
  nothing cached, and the list stayed empty until the question was answered.
* Emacs: unmodified stale target buffers are reverted before filing, modified
  + stale ones are refused with a clear error; prompts during browser clips
  become errors (no waiting), the debugger is off, and the system clipboard is
  not read (`org-clipper-read-clipboard`, it cost ~22 s per clip on a slow
  clipboard owner).
* Receiver: threaded; `/templates` never waits for a clip and falls back to the
  last good list (`templates-cache.json`, mode 600); clips ping Emacs first
  and fail in seconds with the reason (503 + `emacs_state`); `--clip-timeout`;
  `GET /health?deep=1`.
* Popup: last good list rendered at once, never blank; status line (connected
  / Emacs busy / offline) with Retry, automatic retries with backoff; your
  pick survives refreshes.
* *Selection* with nothing selected no longer silently clips the whole page:
  it clips your highlights (and says so) or shows "Nothing is selected".

Keyboard layer.

* In-page leader key (Alt+Shift+Space, configurable; also the Alt+Shift+L
  browser shortcut) with a which-key style gruvbox menu: highlighter, colours,
  annotate, delete, clip full / selection / link / highlights / as-is,
  next/previous template with a toast naming the target, fuzzy template
  picker, pin to site, preview, options.
* Highlighter mode keys (`y`, `1`–`6`, `a`, `d`, `Esc`); keys never act in text
  fields or outside the menu / highlighter mode.
* Active template per tab, shared by the keys, the popup and quick clip.
* Popup mnemonics (`f s l H t T / P r j k i g n h m c p o ?`, Enter,
  Ctrl+Enter) and a key help panel.
* Options → Keyboard: leader capture, per-action keys with conflict checks,
  list of the browser shortcuts and a link to the browser's shortcut page.
* Templates that do not print content or highlights get *Content* /
  *Highlights* sections appended when a clip carries them.
* Manifest commands: `leader` (Alt+Shift+L) added; *Highlight selection*
  keeps no default key (Chrome's four-key limit; use `y`).
* Tests: ERT 19, server 24, extension unit 12, Chromium e2e 46 checks
  (`e2e3.mjs`) + 21 (0.2 suite), Firefox e2e 20 checks (`e2e3_firefox.py`) + 14.

## 0.2.0 (2026-11-28)

* Per-template clip options in Elisp (`:include-content`, `:include-highlights`,
  `:include-colors`, `:color-as-tags`, `:highlight-style` quote/subheading/list,
  `:tags`), exposed by `GET /templates`, shown as popup toggles that can be
  overridden per clip and honoured by the receiver and the Org fields.
* Destinations: `:destination (file …)` / `(directory …)` per template, or picked
  in the popup (existing/new note, heading, date tree, standalone `.org` per
  clip with `#+title`/`#+filetags`/`ROAM_REFS`). `GET /destinations` lists Org
  files under `org-clipper-allowed-roots`; paths from the browser outside those
  roots are refused (symlinks resolved).
* Site rules: options-page editor (domain, host+path, glob, regex; JSON
  export/import), `:sites` on templates, popup preselection with the reason
  shown, "pin to site".
* Gruvbox theme (dark/light, follows the system or forced) for the popup,
  options page, on-page toolbar, annotation editor and toasts; six gruvbox
  highlight colours, colour labels from `org-clipper-color-labels`.
* Firefox build (MV3, background scripts, gecko id, data collection
  declaration) tested in Firefox ESR; `web-ext lint` clean apart from two
  warnings in the vendored Readability.js. Build writes `dist/chrome`,
  `dist/firefox`, the zip, the unsigned `.xpi` and `SHA256SUMS`.
* New example templates `wk` (bookmark + page archive) and `wn` (standalone).
* Tests: ERT 15, server 22, extension unit 5, Chromium e2e (21 checks), Firefox
  e2e (14 checks).

## 0.1.0

* First version: Chrome MV3 extension (Readability, highlighter with
  annotations, popup, context menus, shortcuts), Python receiver with pandoc
  HTML→Org, `org-clipper.el` capture fields and example templates, installer,
  VPS deployer integration.
