# Roadmap

> **0.10.0 (mobile first, shipped):** floating button on every touch page, capture controls (template, destination, clip) in reader view, a launcher popup on phones, Downloads-only on Android. See [CHANGELOG.md](CHANGELOG.md).

Designs for the next features, written against **v0.4.1** (`8aeda59`). This is
not a schedule: nothing below is implemented until a version is started.
**All four are done**: 0.5.0 (offline queue), 0.5.1 (per-clip tags), 0.6.0 (template fields) and 0.7.0 (images saved locally), see [CHANGELOG.md](CHANGELOG.md). A fifth, unplanned item came after: **0.8.0 deep theme customization**, and a sixth: **0.9.0 local-first** (no server needed; both at the end of this file). The sections below are the original designs, each with a note on what changed when it was built.

Today a clip is: the extension builds a JSON payload (template, title, tags,
note, options, destination, HTML) → `POST /clip` on `org-clipper-server` →
pandoc HTML→Org → a mode-600 spool file → `emacsclient --eval
(org-clipper-server-call …)` → `org-capture` with
`org-clipper--without-prompts`. The popup already has a tags field and a
destination picker; the leader layer and the phone toolbar do not. Destinations
from the browser are confined to `org-clipper-allowed-roots`. Emacs already
refuses to block on a minibuffer prompt during a non-interactive clip (that
was the blank-dropdown bug in 0.3).

## Suggested order

| Version | Feature | Why this order | Size |
|---|---|---|---|
| **0.5.0** ✅ done | [Offline queue](#1-offline-queue-v050) | Unblocks clipping on a phone or when the VPS / Emacs is down; later features can retry on the same path | Medium |
| **0.5.1** ✅ done | [Per-clip tags](#2-per-clip-tags-v051) | Small, useful immediately (especially leader / highlights-only clips). Can join 0.5.0 if the queue stays on track | Small–medium |
| **0.6.0** ✅ done | [Template fields at clip time](#3-template-fields-at-clip-time-v060) | Reuses the prompt / input patterns from tags; a bigger UX surface | Medium–large |
| **0.7.0** ✅ done | [Images saved locally](#4-images-saved-locally-v070) | Largest and most security-sensitive (downloads, allowed roots, VPS, Syncthing). Benefits from a working queue | Large |

0.5.1 is a follow-up, not a blocker: if tags are ready in the same window as
the queue, they can ship in 0.5.0. Images stay last on purpose.

---

## 1. Offline queue (v0.5.0) — ✅ done

> **Shipped in 0.5.0.** This section is the original design; what was built is in
> README → *Offline queue*. Differences: every clip is written to the queue first
> (write-ahead) rather than only on failure; the receiver ledger and an Emacs
> id ring both dedupe; `Q` retries all; interactive templates are not queued.

### Goal / user story

*As someone who clips from a phone, or from a laptop while the VPS or Emacs is
down, I want a clip I make now to be filed later, automatically, without
creating a duplicate if the retry races a success I did not see.*

Today a failed `POST /clip` is a toast and the payload is gone. The template
list already caches and retries (0.3); clips do not. Firefox on Android
(Fennec / Gecko, `gecko_android` 142+) makes this worse: `127.0.0.1` is the
phone, the real server is on the VPS, and the MV3 background script does not
stay alive.

### UX

**Popup.** The connection line already says *Connected* / *Emacs is busy* /
*Server offline*. When a clip cannot be filed, keep that error, and add “Saved
to the queue — it will retry when Emacs is reachable.” A short *Queue* row
(count, *Retry now*, *Review*) opens a list: title, site, template, time,
last error, *Retry* / *Discard* per item, *Retry all* / *Discard all*. A
successful retry uses the same “Clipped → file · heading” message as a live
clip. The toolbar badge shows the count (gruvbox, same family as the ✓ / !
badge in `background.js`).

**Leader layer.** `c` / `f` / `s` / `l` / `H` already toast success or
failure. On queue: *Queued (N) — will retry when Emacs is reachable.* New
keys (defaults, overridable in Options → Keyboard): `q` open a compact queue
list in the overlay (j/k, Enter retry, `x` discard, Esc close); maybe `Q`
retry all. Do not add a fifth browser shortcut (Chrome’s limit of four
suggested keys is already full: popup, quick clip, highlighter, leader).

**Phone toolbar.** Today *Clip* calls `leader` `clip` / `clip_selection` and
toasts. The same button queues on failure. The floating button (or the reader
top bar) shows a small count when the queue is non-empty; tapping it opens a
simple list (retry / discard) rather than depending on the desktop popup,
which is awkward on a phone. Do not assume a persistent background.

**Quick clip** (Alt+Shift+K, context menu) uses the same queue. No extra
prompts (see [fields](#3-template-fields-at-clip-time-v060) and
[tags](#2-per-clip-tags-v051)).

### Template / config surface

No new Elisp template keys. Extension Options: *Queue clips when the server
or Emacs is unreachable* (on by default), optional cap (count or megabytes),
*drop the oldest* vs *refuse new clips*. The receiver and `org-clipper.el`
only need to honour an idempotency key (below).

### Data flow

1. `buildClip` + `POST /clip` as today (`timeoutMs` already 45 s in
   `background.js`; the receiver pings Emacs, then `emacs_call` with
   `--clip-timeout`, default 30 s).
2. On `offline`, `502/503`, “server timed out”, or `emacs_state: busy|down`,
   persist the **already-built clip JSON** (not a second copy of the live
   page) in `chrome.storage.local` under a prefix such as `queue:` (or one
   `queue` list), plus a stable `clip_id` (UUID minted once when the item is
   first queued).
3. Retry with backoff (for example 5 s, 15 s, 1 min, 5 min, cap at 15 min)
   when `/health` or `/health?deep=1` looks good, when the user retries, and
   when the extension starts. Reuse the same `clip_id`.
4. **Idempotency:** the payload includes `clip_id`. `org-clipper-capture`
   writes it to a property (e.g. `:CLIP_ID:`) and/or a small elisp ring of
   recent ids. A second `POST /clip` with the same id returns the original
   `{ok, file, heading, line}` and does **not** insert another heading. The
   receiver can also remember recent ids next to `templates-cache.json`
   (mode 600) so a retry does not need Emacs if the first call already
   filed. A *new* clip of the same page (the user clipped twice on purpose)
   gets a new id.
5. FIFO: do not start item 2 while item 1 is in flight. The receiver already
   serialises Emacs calls with a lock; the extension should still send one
   at a time so a burst of retries does not pile up 45 s timeouts.

### Edge cases

* Emacs busy (minibuffer prompt): queue, do not tight-loop; the 0.3 toast
  already tells the user to answer or press `C-g`.
* `:interactive t` templates open a capture buffer in Emacs. Those should
  **not** be queued for a silent retry (they need the frame). Fail as today,
  or queue only after the user confirmed they want a non-interactive
  fallback — default is “don’t queue interactive clips.”
* Payload size: the server accepts up to `MAX_BODY` (25 MiB) of HTML;
  `chrome.storage.local` is **10 MB** and is already used for settings,
  `templates` cache, `draft:<tabId>`, and `hl:<url>` highlights. A queued
  item should store the built clip (extracted HTML, not the whole DOM). If
  one item will not fit, refuse to queue and say so; prefer dropping
  `content_html` and keeping title, url, note, highlights, rather than
  evicting someone else’s highlights. Do not share keys with the `hl:`
  prefix.
* Offline for days: keep the item, show the age, let the user discard.
* Service worker death: the queue lives in `storage.local`, not in memory.
  Use `chrome.alarms` when it exists; **do not rely on it** (see phone).
* Partial success (pandoc ran, Emacs wrote the file, the HTTP response was
  lost): this is exactly what `clip_id` is for.

### Security

Same bearer token, CORS, and origin allow-list as `POST /clip`. Queued
payloads stay in the extension profile (not synced). Do not log the token or
the HTML. Discarding a queued item must wipe it from storage. A queued clip
is not re-extracted later (the page may have changed, and we must not invent
new content); we file what was captured.

### Tests to add

* Unit: enqueue on the existing failure states; retry sends the same
  `clip_id`; a 200 with that id is dropped from the queue; a second success
  is not stored twice; over-quota refuses or strips content as specified.
* Server / ERT: `clip_id` on a second call returns the first location and
  does not add a heading (including after a restart of the receiver).
* e2e (Chromium + Firefox): stop the receiver, clip, badge / popup show 1,
  start the receiver, automatic or manual retry files once; a second
  automatic retry does not duplicate. Phone-emulation: queue survives a
  service-worker restart.

### Rough size

Medium: background retry + storage + badge, popup and leader list, Elisp /
receiver idempotency, tests on both browsers. About a 0.5 series of work, not
a drive-by.

---

## 2. Per-clip tags (v0.5.1) — ✅ done

> **Shipped in 0.5.1.** This section is the original design; what was built is in
> README → *Per-clip tags*. Differences: the per-tab set from leader `g` is an
> override sent as-is (template defaults are the starting point when you open the
> prompt); quick clip does not use it.

### Goal / user story

*As someone who often files a highlight (or a standalone note) with a generic
template, I want to attach tags of my own at clip time — not only the
template’s default tags — and I want those tags suggested from the tags I
already use in Org.*

What already exists (keep it, do not reinvent):

* The popup has a Tags field (`#tags`). `tagsOf` splits on spaces or commas.
  If the user does not edit it, it is filled from the template’s `:tags`
  (`org-clipper-template-defaults` / per-template plist). A draft remembers
  `tags` / `tagsDirty`.
* `buildClip` sends `tags: [...]`. The receiver sanitises each tag
  (`[^\w@#%-]` → `_`, at most 50).
* `org-clipper--tags` merges, in order: extras passed to
  `%(org-clipper :tags)`, the template `:tags` if the clip sent no options,
  the clip’s `:tags`, colour-label tags when `:color-as-tags` is on, and the
  `:reader-tag` (`org-clipper-reader-tag`, default `reader`) when that option
  applies.
* **Where they land:** `%(org-clipper :tags)` is `":a:b:"` for a heading. For
  a standalone file, `org-clipper-standalone-header` writes
  `#+filetags: :a:b:`. That split stays.

The gap: leader `c` / `f` / `s` / `l` / `H`, quick clip, the context menu,
and the phone *Clip* button only send `options.tags` (the template defaults).
There is no autocomplete from Org. There is no “clip with no template” path:
a template key is always required. “A standalone highlight with no template”
means: a highlights-only clip (`H`, or `include_content: none` plus
highlights) or a `wn`-style standalone file, with **ad-hoc tags** the
template did not pre-fill.

### UX

**Popup.** Keep the Tags field. Add autocomplete from `GET /tags` (see
below): a datalist or a small menu, matching as he types, Space or comma
commits a tag. Hint text can say heading tags vs `#+filetags` when the
destination is a standalone folder. `g` already focuses the field.

**Leader layer.** New key (default `g`, overridable; `g` is free in the
leader map today): a tag prompt in the overlay, same style as the fuzzy
template picker (`/`): type, completions, Tab/Enter add, Backspace removes
the last, Esc closes and keeps the set. A toast can show `Tags: reading
research`. The set is remembered **per tab** (like the active template in
`storage.session`), and is sent with the next `c` / `f` / `s` / `l` / `H`.
`G` could clear it. Default tags from the template are the starting point,
not a ceiling.

**Phone toolbar.** After *Clip* (or a new *Tags* button on the toolbar /
reader bar), a simple tag field with large targets and the same
completions. If the user skips it, the template defaults go through as
today. Do not hide *Clip* behind tags.

**Quick clip.** No prompt. Template `:tags` only, unless the user has pinned
ad-hoc tags for that site (optional, not required for 0.5.1).

### Template / config surface

* Elisp: no change to `:tags`. New `GET /tags` (and an `op: "tags"` in
  `org-clipper-dispatch`) returns a sorted, de-duplicated list from
  `org-tag-alist`, `org-tag-persistent-alist`, and optionally tags found in
  `org-agenda-files` (capped, e.g. 500, so a huge agenda does not stall
  `/templates`). Do not block `/templates` on this; the popup can fetch
  `/tags` lazily and cache it next to the template list.
* Extension Options: none required. Maybe “also scan agenda files” if the
  Elisp side is configurable (`org-clipper-suggest-agenda-tags`, default t).
* Capture templates keep writing `%(org-clipper :tags)` (heading) or rely on
  the standalone header (`#+filetags`). No new `%(org-clipper …)` field is
  required; `:tags-list` already exists for a comma-separated form.

### Data flow

Unchanged path: `tags` in the JSON, `clean` in the receiver, merge in
`org-clipper--tags`, then heading `:%s:` or `#+filetags`. Ad-hoc tags are
just more strings in `data.tags`. Colour and reader tags still append after,
so a user tag does not suppress `:reader:` on a full-page standalone clip.

### Edge cases

* Duplicate of a template default: `delete-dups` already handles it.
* Invalid Org tag characters: keep the receiver’s sanitise; show a gentle
  rewrite in the UI rather than a hard fail.
* `/tags` while Emacs is busy: same pattern as `/templates` — serve a cache
  or an empty list, never a blank clip UI.
* Interactive templates (`:interactive t`): still open Emacs; the tags
  already in the payload should pre-fill `%(org-clipper :tags)`.
* A true “no template” clip (no key at all) is **not** in 0.5.1. If we ever
  add a bare standalone destination, it can reuse this same tags field.

### Security

`/tags` is bearer-token and origin-locked, like `/templates`. It returns
tag strings only, not file contents. Agenda scanning stays in Emacs, inside
the user’s `org-agenda-files`, and is capped. Paths are not accepted from
the browser for this op.

### Tests to add

* ERT: merge order (ad-hoc + template + colour + reader); standalone header
  gets `#+filetags`; a heading entry gets `:%s:`; sanitise still applied.
* Server: `/tags` shape and auth; busy Emacs serves a cache or 503 without
  hanging `/templates`.
* Extension unit: `tagsOf`, completion filtering.
* e2e: popup types a new tag, clip heading contains it; leader `g` then `H`
  files a highlights clip with that tag and the template’s defaults; `/tags`
  suggestions appear when Emacs is up.

### Rough size

Small–medium: one new op, autocomplete, leader/phone prompt, tests. A
follow-up release if 0.5.0 is already long; otherwise the same train.

---

## 3. Template fields at clip time (v0.6.0) — ✅ done

> **Shipped in 0.6.0.** This section is the original design; what was built is in
> README → *Template fields*. Differences: the answer syntax is
> `%(org-clipper :var "id")` (alias `:field`); `:default` takes a string or one of
> `:title :url :site :domain :author :description :published`; `:multiline t` was
> added; interactive templates never block on a required field; the leader keeps
> the page selection while it asks; leader `e` stores answers for the next leader
> clip from that tab (cleared after use). Also found and fixed on the way: the
> phone *Clip* button had stopped working in 0.5.1.

### Goal / user story

*As someone whose capture templates use `%^{Prompt}` (a type, a status, a
short “why”), I want to fill those in in the browser — with the keyboard,
with defaults, with a choice list — and I want quick clip to stay one key
and never stall Emacs in the minibuffer.*

Today `%^{…}` and friends only work with `:interactive t`, which opens the
capture buffer in Emacs. Non-interactive clips bind `yes-or-no-p`,
`read-string`, `completing-read`, etc. to an error (`org-clipper--without-prompts`).
That must stay: a prompt in Emacs is how the dropdown went blank. The new
prompts live **in the extension**, before `POST /clip`. The capture template
then uses `%(org-clipper :var "status")` (name TBD) rather than `%^{Status}`.
Existing `%^{}` in a non-interactive template should still error clearly
(“this template prompts in Emacs; set `:interactive t` or use `:fields`”).

### UX

**Popup.** When the selected template has `:fields`, a *Fields* fieldset
appears under Tags / Note: one control per field (text, choice `<select>` or
combobox, optional checkbox). Defaults are pre-filled. Tab order follows the
existing popup keys (`j` / `k`, and a mnemonic if we have a spare letter).
*Clip* validates required fields and focuses the first missing one.
*Preview* should include the field values in the Org preview.

**Leader layer.** If the template has required fields with no default, `c` /
`f` / `s` / `l` / `H` open a small step-through (one field at a time, same
overlay typography as the template picker): type or j/k on a choice list,
Enter next, `C-g` / Esc cancel, `C-j` or a *use default* key to accept the
default. Optional fields can be skipped. If every required field has a
default, the clip goes out immediately (toast can list the defaults used). A
key such as `e` (“edit fields”) can open the same flow before clipping.
Keep this short: these are a handful of fields, not a form builder.

**Phone.** If the template has required fields without defaults, *Clip*
opens a simple full-width form (large inputs, choice as a native select);
*Skip* / *Use defaults* when every field is optional or defaulted. Do not
block a link-only clip behind a long form.

**Quick clip and the context menu.** Always use defaults (and skip optional
fields). Never open a form. If a required field has no default, fail with a
clear toast (“Template *Reading notes* needs a Status — open the popup or
the leader”) rather than inventing a value or opening Emacs.

### Template / config surface

Per-template plist, for example:

```elisp
(org-clipper-add-template "wr" "Reading notes"
  `(entry (file+headline ,reading "Reading notes")
          "* %(org-clipper :title) %(org-clipper :tags)
:PROPERTIES:
:STATUS: %(org-clipper :var \"status\")
:END:
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)")
  :mode 'highlights
  :tags '("reading")
  :fields
  '((status "Status" :choices ("to-read" "reading" "done") :default "to-read")
    (why    "Why clip this?" :default "")))
```

Suggested keys per field: a symbol/string `id`, a prompt label, optional
`:choices` (list of strings), `:default` (string, or a well-known clip field
such as `:title`), `:required`. Keep v1 small: no nested forms, no arbitrary
Elisp in the default (a `%^{}`-style `%\\1` back-reference is later).
`GET /templates` already returns each template’s `:options`, `:sites`,
`:destination`; add `:fields`.

New (or extended) `%(org-clipper :var ID)` / `:field ID` in
`org-clipper-field`. Unknown ids return `""`, not an error that aborts the
capture, unless `:required` was set and the payload omitted it (then fail
before `org-capture`, with a message the extension can show).

Extension Options: none required beyond the existing Keyboard page if we add
`e` / skip defaults.

### Data flow

`POST /clip` gains `fields: { "status": "to-read", "why": "…" }`. The
receiver sanitises keys and values (length caps, no NULs). Emacs reads them
only through `org-clipper-field`. `org-clipper--without-prompts` stays on
for the capture itself. `/convert` (preview) should accept `fields` so the
popup preview matches what will be filed.

### Edge cases

* Changing template in the popup mid-draft: drop or remap field values that
  no longer exist; keep values whose ids still match.
* Interactive templates: fields already in the payload should appear in the
  capture buffer via `%(org-clipper :var …)`; leftover `%^{}` still prompt
  in Emacs (that is the point of `:interactive`).
* Queue (0.5.0): a queued clip must include the field values that were
  chosen; do not re-prompt on retry.
* Names that collide with built-in fields (`title`, `tags`, `note`): either
  forbid those ids or make `:var` only look at `fields`. Prefer forbidding,
  and keep `note` / `title` / `tags` as the first-class popup inputs they
  already are.

### Security

Field ids and values are data, never Lisp. The same spool-file rule as the
rest of the clip. Choice lists come from Emacs (the template), not from the
page. Length-cap values in the receiver (similar to `note`, already 200 k).

### Tests to add

* ERT: `:var` interpolation; required field missing fails before capture;
  `%^{}` in a non-interactive template still errors clearly; defaults applied
  when the payload omits an optional field.
* Server: `fields` sanitise; `/templates` includes `:fields`.
* Extension unit: default / skip / required validation.
* e2e: popup fills a choice field and the filed Org contains it; leader
  step-through with one text field; quick clip uses the default and does not
  open a form; a required field with no default blocks quick clip with a
  visible error.

### Rough size

Medium–large: Elisp schema + `/templates` shape, popup fieldset, leader
step-through, phone form, preview, quick-clip policy, tests on both
browsers. Do this after tags so the overlay prompt is already a pattern.

---

## 4. Images saved locally (v0.7.0) — ✅ done

> **Shipped in 0.7.0.** This section is the original design; what was built is in
> README → *Local images*. Differences: the size / count / time caps are
> **receiver flags** (`--image-max-count`, `--image-max-bytes`,
> `--image-max-total`, `--image-timeout`), not Emacs defcustoms, because the
> receiver is what downloads; `attach` does not call `org-attach-attach` but
> pre-generates the entry's ID, copies the files into `org-attach-dir-from-id`
> and writes `[[attachment:…]]` links before capture (the ID goes on the entry
> right after it); names are the first 16 hex digits of the SHA-256; **SVG is
> skipped** (remote link) in v1; the "needs cookies" fallback is a
> `409 {need_images}` round trip from the receiver, which also works for queued
> clips (the service worker fetches with `credentials: 'include'`, no `cookies`
> permission); `--image-allow-host` was added for tests / LAN image servers.
> The optional leader `I` toggle was not built (template option + popup toggle
> instead). org-reader.el got `org-reader-inline-images`.

### Goal / user story

*As someone who files full-page clips (and sometimes reads them offline or
in org-reader.el), I want the article’s images stored next to the note, with
links rewritten to the local files, without filling the disk or writing
outside my Org directory.*

Today the HTML cleaner already resolves lazy `src` / `srcset`, drops `data:`
URLs, and absolutises `img[src]` and `a[href]`. pandoc then emits remote
links (`[[https://cdn.example/x.jpg]]` or `[[https://…][alt]]`). The
`:image` metadata field is the Open Graph / page image URL, not a file.
Nothing is downloaded. There is no `org-attach` integration.

### UX

**Popup.** A toggle *Save images locally*, in the clip-options box, off
unless the template turns it on. A tiny status after a clip: *Saved 4
images (1 skipped, too large)*. Preview can keep remote URLs (downloading
in preview would be surprising and slow) or show a note that images will be
saved on clip.

**Leader layer.** No extra key required if this is a template option.
Optional `I` to toggle “save images” for this clip (toast *Images: on*),
remembered per tab like the active template. Failure to fetch an image must
not fail the clip: file the Org with the remaining remote URL (or a
placeholder) and say how many were skipped.

**Phone.** No extra control on the small toolbar. Honour the template
default. A long download should not look like a hung clip: toast *Saving
images…* or rely on the queue (0.5) if the receiver is slow.

**Quick clip.** Honour the template default; no prompt.

### Template / config surface

Per-template (and `org-clipper-template-defaults`):

```elisp
:save-images t          ; or `nil', or `auto' (only when include-content is full)
:image-method attach    ; `attach' (org-attach) or `directory'
:image-dir "attachments"  ; relative directory for `directory' (under the note)
```

Global defcustoms, for example:

* `org-clipper-save-images` — default nil (opt-in).
* `org-clipper-image-method` — `attach` or `directory`.
* `org-clipper-image-max-count` — e.g. 20 per clip.
* `org-clipper-image-max-bytes` — e.g. 5 MiB per file.
* `org-clipper-image-max-total` — e.g. 20 MiB per clip.
* `org-clipper-image-dir` — `"attachments"` (sibling of a standalone file,
  or under the target note’s directory for a `file` destination).

`GET /templates` already returns `:options`; add these so the popup toggle
can show the template default and mark it “changed” like the other toggles.
The receiver `clean_options` already has a closed list of bools and enums;
extend it carefully.

**Where files go**

* `directory`: `…/<note-dir>/attachments/<sha256-12>.<ext>` (or a name from
  the URL if it is unique and safe). For a standalone clip, that is next to
  the new `.org` file, which is already created under an allowed root.
* `attach`: after the heading exists, call `org-attach-attach` (or
  `org-attach-store-link`) so the files live where Org expects
  (`org-attach-id-dir`, or a per-entry attach dir). The Org link should be
  the normal attachment link (`[[attachment:…]]` or `file:` as Org would
  write it). `org-attach` is the better default for clips that land *under
  a heading* in an existing note; a sibling `attachments/` folder is
  clearer for **standalone** files (`wn`, a folder destination). The
  template can pick; `auto` can mean “attach for file+headline, directory
  for standalone.”

Links in the converted Org are rewritten from the remote URL to the local
path after (or during) download, including the `:IMAGE:` property if that
URL was saved.

### Data flow — which side downloads?

**The receiver downloads by default.** The files must appear on the machine
where Emacs writes the `.org` file. For a VPS setup that is the VPS, not
the phone or laptop running the extension. Syncthing (or git) then syncs
`~/org` **including** the new attachments, the same way it already syncs
`clips.org`. If the extension downloaded on the phone, it would have no
path into `~/org` on the VPS.

Flow: after HTML→Org, collect image URLs from the content (and maybe the
metadata `:image`), fetch them in the receiver, write under the resolved
destination (Emacs can tell the receiver the target directory, or Emacs can
do the final attach once the bytes are in a spool). Prefer: receiver
fetches to a mode-600 spool, Emacs (or the receiver after
`org-clipper--safe-path`) places them in the final directory, then links
are rewritten, then `org-capture` runs (or capture runs and attach happens
immediately after, still inside `org-clipper-capture`, still
non-interactive). Do not leave half-written files on a failed clip.

**The extension fetches only as a fallback**, for images that the receiver
cannot get (401/403, or a clear “needs cookies” class):

* The service worker may `fetch` URLs covered by `host_permissions`
  (`<all_urls>`), which is **not** subject to the page’s CORS.
* It does **not** automatically see the page’s first-party cookies. Same-
  origin images can be fetched from the **content script** (the page’s
  cookie jar). Cross-origin CDNs are usually public even when the article
  is behind a login.
* Do **not** add a `cookies` permission in v1 unless a real site forces it;
  that is a wider grant and should be a conscious Options opt-in later.
* The extension would POST bytes (or a short-lived spool) to the receiver,
  still under the size caps. Never put multi-megabyte images in the
  `emacsclient` command line; use files, as we already do for clip JSON.

Dedup: `sha256` of the body. If that hash already exists in the target
directory (or attach dir), reuse the file and do not write a second copy.
The same image used twice in one article becomes one file and two links.

### Edge cases

* **VPS + Syncthing:** writing under `org-directory` (already an allowed
  root) is the whole point. Do not write to `/tmp` and hope. Warn in the
  README: the attachments directory must be in the same synced tree as the
  notes, or the links will be dead on the other machine. The 0.3
  “changed on disk” path already deals with Syncthing touching `clips.org`;
  many new files in `attachments/` should not reopen that prompt if we
  attach after the target buffer is saved, or if we only create new files.
* **Allowed roots:** the final path must pass `org-clipper--safe-path`
  (symlinks resolved, `.org` rule does not apply to images, but the
  directory must sit inside a root). No `..`, no absolute paths from the
  page, no writing a “filename” that is a path.
* **SSRF:** the receiver must not fetch `file:`, `data:`, `javascript:`,
  localhost, link-local, or RFC1918 addresses, even if a page put them in
  `<img src>`. Allow only `http`/`https`. Cap redirects (and refuse
  redirects to a blocked target). This is mandatory.
* **Limits:** over count / bytes: skip that image, keep the remote link,
  report the skip. Zero successful downloads is still a successful clip.
* **Types:** sniff magic bytes, do not trust the URL suffix. Allow a small
  set (jpeg, png, gif, webp, svg, avif). For SVG, consider storing only if
  it has no script / foreignObject, or skip SVG in v1 and keep the remote
  link (safest).
* **Names:** derived from the hash, not from unsanitised URL path segments.
* **Selection-only / link-only / highlights-only:** usually no article
  images; do not scan the whole original page. Metadata `:image` can still
  be optional.
* **Reader view:** clip what is shown (already the 0.4 rule); images in the
  reader HTML are the ones to consider.
* **Dedup across clips:** v1 can be per directory. A global store is later.
* **Failed fetch / timeout:** skip, do not fail the clip. Timeouts must be
  bounded so a clip cannot sit on one hung CDN for minutes (the queue can
  retry the whole clip only if we have not already filed it — better to
  file without that image).
* **Interactive templates:** still save images, then open the buffer.

### Security

Besides SSRF and allowed roots: no token in image requests; do not follow
the page to internal hosts; cap size so a huge image cannot fill the disk
or the spool; mode 600 on spools, normal umask on files that will be
synced; do not log full URLs with signed query strings if we can help it
(or truncate). The extension must not POST image bytes to any host other
than the configured receiver.

### Tests to add

* Server: rewrite a fixture HTML/Org with two images; hash dedup; skip
  oversize; refuse `http://127.0.0.1/…` and `file:`; refuse a path outside
  the roots; SVG policy; timeout does not abort the clip.
* ERT: attach vs directory layout; standalone file gets
  `[[file:attachments/…]]` (or equivalent) under the allowed root;
  `org-clipper--safe-path` on the image directory; `:IMAGE:` rewritten when
  that URL was saved.
* e2e: a local test page with two images (one tiny, one over the cap);
  standalone clip; the `.org` links to a file that exists next to it; the
  huge image is still a remote link; a second clip of the same image reuses
  the hash. Chromium and Firefox. A unit-level SSRF test is more important
  than an e2e against localhost services.

### Rough size

Large: download + sniff + rewrite, two layout styles, SSRF and root checks,
VPS/Syncthing documentation, optional extension fallback, popup toggle,
tests. This is a 0.7, not a tack-on to 0.5.

---

## Later / ideas

Not in the four features above. Recorded so they are not lost; none of these
should jump the queue without a new decision.

* **Clip-from-Emacs / reopen with highlights.** Open the original URL from
  a heading (the `:URL:` / `ROAM_REFS` we already write) and have the
  extension re-apply stored highlights, or pull highlights back from the
  Org `[[hl:colour][…]]` marks. Touches org-reader.el as much as the
  clipper. Useful, but a different product surface.
* **Re-clip merge.** Clipping the same URL again updates the existing
  heading or standalone file (new highlights added, not a second heading).
  Needs a stable identity (`ROAM_REFS` / `:URL:`) and careful UI so a
  deliberate second clip is still possible.
* **Read-later inbox.** A one-key “file the link now, read later” that
  lands in a fixed heading or a `wn`-style stub, maybe with a `to-read`
  tag. Mostly a default template plus a leader key; do not invent a second
  inbox if a template already does it. Pairs naturally with [fields](#3-template-fields-at-clip-time-v060)
  (`status`) and [tags](#2-per-clip-tags-v051).
* **Metadata, DOI, BibTeX.** Scholarly pages sometimes have a DOI in
  JSON-LD or meta tags; we already read author / published / description.
  A `:doi` field or a `bibtex` export is a neat extra, not a reason to
  delay the four features above.
* **YouTube / PDF.** Special extractors (transcript, description, PDF text
  or a file attachment). The current path is HTML + Readability + pandoc;
  PDFs and players would be a separate intake.
* **org-roam.** Standalone files already get `:ROAM_REFS:` when
  `org-clipper-standalone-roam-refs` is on (`t` by default). A roam node
  title, `org-roam-capture`, or backlinks would be incremental on top of
  that, not a new store.
* **Optional clear-after-clip.** Highlights already persist in
  `chrome.storage.local` under `hl:<url>` and are re-applied on revisit
  (page and reader view), with no cap except the 10 MB quota. An *optional*,
  off-by-default “clear this page’s highlights after a successful clip”
  (and a size hint in Options) is enough if storage ever becomes a
  nuisance. Do not prune by age or count in the background; people use
  those marks when they come back to the article.

If a later idea starts to look like “the main work,” it gets its own
section in this file and a version, rather than slipping into 0.5–0.7
unannounced.

---

## 5. Theme customization (v0.8.0) — ✅ done (not in the original plan)

Asked for after 0.7.0: do not be stuck with Gruvbox; theme the menus and the highlights; ship a few popular themes and let
a power user customize everything visually. Built as one theme system (`extension/theme.js`) that turns a plain-data theme
into CSS custom properties for every surface; Options → Appearance has the picker, live preview, per-surface overrides and a
custom theme editor with a WCAG contrast checker, sanitized CSS and JSON import / export. What was built, the format and the
rules are in the README ("Themes and appearance"). Ideas not done: theme the reader's article font, share themes through a
URL, follow the time of day, an Emacs-side live sync of faces.

---

## 6. Local-first: no server needed (v0.9.0)

> **Shipped in 0.9.0**, with a 0.9.1 follow-up on folder reconnect (session grants
> die when the popup closes; the popup is now the permission tap, with “Allow on
> every visit” where the browser offers it) and Reader view access (button at the
> top of the popup, always-on floating 📖). This section is the original design; what was built is in
> [CHANGELOG.md](CHANGELOG.md) and the README ([Quick start](README.md#quick-start-local-mode-no-emacs-needed),
> [Local mode](README.md#local-mode)). Changes while building it:
> * The popup preview shows the exact entry and target file.
> * Templates have *Blank lines around* (org-capture's `:empty-lines`). It was added after
>   `scripts/parity-local.py` showed the only differences from Emacs were blank lines.
> * The queue has a `flush` action: reconnecting the folder files what is waiting at once, without waiting for
>   the backoff.
> * Downloads use a `text/x-org` type, because with `text/plain` Chrome renamed the files to `.txt`.

Asked for after 0.8.0: "Can we make it work without a server as well? Local approach first and foremost, and the server
as a more advanced feature. Not everyone will have Emacs in a VPS." Plus: Vivaldi on Android runs Chromium extensions
and can pin them to the toolbar, so the phone story should be Vivaldi + local mode.

### Goal / user story

* Install the extension, pick a folder (or accept "Downloads/org-clips"), clip. No Python, no pandoc, no Emacs, no token.
* The receiver + Emacs path stays, unchanged, as **Server mode** (Advanced): org-capture templates, local images,
  `org-clipper-allowed-roots`, the Doom/Emacs integration.
* Existing users who have a receiver configured keep Server mode after the update; new installs start in Local mode
  through a first-run page that offers both.

### Design

* **Mode switch** (`settings.mode`: `local` | `server`). `oclFetch` (common.js) is the one place the extension talks to
  the receiver (`/templates`, `/clip`, `/convert`, `/tags`, `/destinations`, `/health`). In Local mode it answers
  those same paths from a local backend (`extension/local.js`) with the same JSON shapes, so the popup, leader, phone
  toolbar, reader view, offline queue, tags and fields work in both modes without a second code path.
* **HTML → Org in JavaScript** (`extension/org-convert.js`, no dependencies, runs in the service worker, pages and
  node): a port of the receiver's cleaner, a small HTML tree builder, a pandoc-like Org writer (headings, lists,
  links, emphasis, code / src blocks, quotes, tables, images as links, definition lists, `[[hl:colour][…]]` marks with
  `[fn:: note]`) with pandoc's 80-column greedy wrapping, and a port of `tidy_org`. Golden tests run the real
  receiver (pandoc 3.1) on HTML fixtures and compare.
* **Local templates** (`extension/local-templates.js`): a port of the Elisp field engine. Template text uses the same
  `%(org-clipper :field …)` syntax as Server-mode templates, parsed as data (a keyword, strings, numbers): there is no
  Lisp evaluation, and anything else is printed back as an error marker. Fields, tags, properties, highlight styles,
  `:section`, `:if`, `:var`, `complete-template` (Content / Highlights appended when the text does not print them).
  Four built-in templates (article in its own file, bookmark, reading notes, a date tree journal) that can be edited,
  duplicated, exported / imported as JSON, or imported once from a receiver's `/templates`.
* **Writing files**
  * Chromium with the File System Access API (desktop, and Android Chromium 132+): pick a folder once
    (`showDirectoryPicker`), the handle lives in IndexedDB; a template writes either a standalone file per clip or
    appends under a heading of a file in that folder (`headline`, `olp`, `datetree`). The browser forgets the grant
    when it restarts (always on Android): clips then wait in the offline queue and the popup shows "Reconnect folder"
    (one tap, a user gesture is required by the browser).
  * Everywhere else (Firefox, Firefox for Android, or no folder chosen): `chrome.downloads` into a Downloads
    subfolder, one file per clip, conflict-safe names. A "file + heading" template becomes a file per clip there,
    and the result says so.
* **Server-only**: saving images locally (needs the receiver to download), Emacs-side interactive templates, Elisp in
  templates. The UI says so in Local mode.

### Edge cases

* Permission lost mid-session → queue, not an error. Folder deleted → the clip stays queued with the error.
* Appending to a file another program changed: read-modify-write of the whole file at clip time (no cached copy).
* The same clip retried (queue) → a ledger of filed clip ids answers "already filed", like the receiver's.
* Big pages: the converter is linear; the queue's size limits still apply.

### Tests to add

Unit tests (parser, writer, tidy, templates, datetree / olp insertion, file names), golden converter tests against
pandoc, Chromium e2e (a stored OPFS directory stands in for the picked folder; plus the downloads fallback), Firefox
e2e (downloads), and the existing regression suites in Server mode.

### Rough size

Large: a converter, a template engine, two writers, onboarding, an editor, docs.
