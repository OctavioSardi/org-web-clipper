# Investigation report

**Question:** What features does Obsidian Web Clipper 1.8.5 have, and how do highlights persist, so an Org-mode clone can match them?

**Purpose:** learning

**Done when:** feature inventory with evidence

## What we looked at

- obsidian-clipper (directory)
- obsidian-clipper (js-app)

## What we found

### Obsidian Web Clipper 1.8.5 is a 122-file TypeScript web-extension app; content script, popup, side panel, reader, settings pages wired via DOM events (js_app_map).

- **Confidence:** Worked it out (derived)
- **Evidence:**
  - `ev_14c0210c9ebcb93903d0f46463f132e8c23f940d92b99069564ba50cfe64cd50` — Web app obsidian-clipper 1.8.5: 122 source files, 0 IPC channel(s) (0 paired), 0 window(s), 7 endpoint(s), 0 route(s). (path=/home/box/apps/study/obsidian-clipper)

### Highlights persist in browser.storage.local under key highlights, keyed by normalized page URL (saveHighlights -> getPageUrl, url-utils.normalizeUrl, storage.local.get(highlights)).

- **Confidence:** Worked it out (derived)
- **Evidence:**
  - `ev_ff89052bc3e3b0b1d9542e00f42715a8160d35cdf8666deaa564b6053b550c0f` — saveHighlights (src/utils/highlighter.ts:1018) calls 8 function(s), has 2 caller(s) and touches 0 thing(s).

### Text selection highlighting splits by block, merges overlaps, sorts, and keeps a 30-step undo/redo history (handleTextSelection -> mergeOverlappingHighlights, addToHistory).

- **Confidence:** Worked it out (derived)
- **Evidence:**
  - `ev_031674721e5663a1195a51ed8f281b531a0ef0b30e11c7a1f54cbac00c09cb9f` — handleTextSelection (src/utils/highlighter.ts:564) calls 10 function(s), has 1 caller(s) and touches 0 thing(s).

### Saving hands the note to Obsidian through an obsidian:// URL (obsidian://new?file=..., obsidian://daily?) built in saveToObsidian; the Org clone replaces this hop with an HTTP receiver + emacsclient.

- **Confidence:** Worked it out (derived)
- **Evidence:**
  - `ev_fc2f2a647242e1f02774969894d1234c365e531f4360173bd8fd651dacd74c10` — saveToObsidian (src/utils/obsidian-note-creator.ts:46) calls 7 function(s), has 0 caller(s) and touches 0 thing(s).

### Templates can auto-select by URL/regex/schema.org triggers (triggers.matchPattern).

- **Confidence:** Worked it out (derived)
- **Evidence:**
  - `ev_409f553874a29db65881333a3163957cb980e9ba113e6db2b48d71d3f7361cc3` — matchPattern (src/utils/triggers.ts:145) calls 1 function(s), has 0 caller(s) and touches 0 thing(s).

### An optional Interpreter sends page content plus prompt variables to an LLM provider (sendToLLM touches 2 network endpoints); this needs a user API key.

- **Confidence:** Worked it out (derived)
- **Evidence:**
  - `ev_4d9992683c34ad32f4ad331e87451083b3f32fdfe334a123c005addb9984c912` — sendToLLM (src/utils/interpreter.ts:17) calls 20 function(s), has 1 caller(s) and touches 2 thing(s).

### Template variables pass through a filter pipeline ({{var|filter}}) implemented by applyFilters.

- **Confidence:** Worked it out (derived)
- **Evidence:**
  - `ev_2bf14ff343bf7ec4110b3d018d2be5b081a779e9b5e3989abbbe0cc708a9f797` — applyFilters (src/utils/filters.ts:44) calls 1 function(s), has 0 caller(s) and touches 0 thing(s).

## Open questions

_None outstanding._

## How this was done

- **Mode:** Deep (the original's code and files could be read)
- **Engines:** builtin
- **Limitations:**
  - Callers marked 'same name (inferred)' match by name only and may be wrong.
  - Calls and touches are read from syntax; values flowing between functions are not tracked.
  - Static reading only: code built at run time (eval, computed requires, remote content) is invisible; IPC pairs need literal channel names.
  - the kind is detected from the first bytes and, to break ties, the file name

## Handoff

Inventory done; Org clone built at /home/box/apps/org-clipper. Open: triggers, filters, reader mode, interpreter not ported.

## Evidence ledger

- `ev_5dde113256961fe8242306967e9b6a0d395e0f7cdd5bc1dd79010c78a498515b` **core_target_triage** — obsidian-clipper is a folder (an app bundle, an unpacked app or a project). (Best guess)
- `ev_14c0210c9ebcb93903d0f46463f132e8c23f940d92b99069564ba50cfe64cd50` **js_app_map** — Web app obsidian-clipper 1.8.5: 122 source files, 0 IPC channel(s) (0 paired), 0 window(s), 7 endpoint(s), 0 route(s). (Worked it out)
- `ev_ff89052bc3e3b0b1d9542e00f42715a8160d35cdf8666deaa564b6053b550c0f` **js_function_explain** — saveHighlights (src/utils/highlighter.ts:1018) calls 8 function(s), has 2 caller(s) and touches 0 thing(s). (Worked it out)
- `ev_031674721e5663a1195a51ed8f281b531a0ef0b30e11c7a1f54cbac00c09cb9f` **js_function_explain** — handleTextSelection (src/utils/highlighter.ts:564) calls 10 function(s), has 1 caller(s) and touches 0 thing(s). (Worked it out)
- `ev_fc2f2a647242e1f02774969894d1234c365e531f4360173bd8fd651dacd74c10` **js_function_explain** — saveToObsidian (src/utils/obsidian-note-creator.ts:46) calls 7 function(s), has 0 caller(s) and touches 0 thing(s). (Worked it out)
- `ev_409f553874a29db65881333a3163957cb980e9ba113e6db2b48d71d3f7361cc3` **js_function_explain** — matchPattern (src/utils/triggers.ts:145) calls 1 function(s), has 0 caller(s) and touches 0 thing(s). (Worked it out)
- `ev_4d9992683c34ad32f4ad331e87451083b3f32fdfe334a123c005addb9984c912` **js_function_explain** — sendToLLM (src/utils/interpreter.ts:17) calls 20 function(s), has 1 caller(s) and touches 2 thing(s). (Worked it out)
- `ev_2bf14ff343bf7ec4110b3d018d2be5b081a779e9b5e3989abbbe0cc708a9f797` **js_function_explain** — applyFilters (src/utils/filters.ts:44) calls 1 function(s), has 0 caller(s) and touches 0 thing(s). (Worked it out)

