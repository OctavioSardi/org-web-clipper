# Changelog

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
