;;; org-clipper.el --- Web clips from the browser into org-capture  -*- lexical-binding: t; -*-

;; Copyright (C) 2026 Octavio
;; Author: Octavio
;; Version: 0.1.0
;; Package-Requires: ((emacs "29.1") (org "9.6"))
;; Keywords: outlines, hypermedia, convenience
;; SPDX-License-Identifier: MIT

;;; Commentary:

;; Emacs side of Org Web Clipper.  The browser extension sends a clip to
;; org-clipper-server (a small local HTTP receiver), which converts HTML to
;; Org with pandoc and calls, through `emacsclient --eval':
;;
;;     (org-clipper-server-call REQUEST-FILE RESPONSE-FILE)
;;
;; No org-protocol is involved.  A clip is filed with an ordinary
;; `org-capture-templates' entry.  Inside those templates, read the clip with
;; %(org-clipper FIELD ...), for example:
;;
;;   (org-clipper-add-template "wa" "Web article"
;;     '(entry (file+olp+datetree "~/org/clips.org")
;;             "* %(org-clipper :title) %(org-clipper :tags)
;; %(org-clipper :properties)
;; %(org-clipper :note)
;; %(org-clipper :section \"Highlights\" :highlights)
;; %(org-clipper :section \"Content\" :content)")
;;     :mode 'article)
;;
;; Only keys listed in `org-clipper-templates' are offered to the extension.
;; See `org-clipper' for every field and README.md for the whole setup.

;;; Code:

(require 'org)
(require 'org-capture)
(require 'subr-x)

(defgroup org-clipper nil
  "Capture web pages, highlights and annotations into Org."
  :group 'org-capture
  :prefix "org-clipper-")

(defcustom org-clipper-templates nil
  "Capture templates offered to the browser extension.
Each element is (KEY LABEL . PLIST).  KEY must be a key of a full
entry in `org-capture-templates'; LABEL is shown in the extension.
PLIST may contain:
  :mode         default clip mode the popup preselects: `article',
                `selection', `bookmark' or `highlights'.
  :interactive  non-nil opens the capture buffer in Emacs so you can
                edit before \\[org-capture-finalize]; otherwise the
                clip is filed at once (immediate finish).
  :description  free text shown under the label."
  :type '(repeat (cons (string :tag "Key")
                       (cons (string :tag "Label") (plist :tag "Options")))))

(defcustom org-clipper-default-template nil
  "Key of the template the extension preselects, or nil for the first."
  :type '(choice (const nil) string))

(defcustom org-clipper-save-buffers t
  "Non-nil means save the target buffer after a clip is filed."
  :type 'boolean)

(defcustom org-clipper-content-level 2
  "Org level of the top-most heading inside the clipped :content.
Relative to the template: the first heading of a template is level 1,
`org-capture' then demotes the whole entry to its target level."
  :type 'integer)

(defcustom org-clipper-highlight-function #'org-clipper-format-highlight
  "Function called with one highlight plist, returning an Org string.
Keys: :org (highlight converted to Org), :text, :color, :note, :link,
:created, :id."
  :type 'function)

(defcustom org-clipper-color-labels nil
  "Alist mapping highlight colors to labels, e.g. ((\"green\" . \"idea\")).
Colors are yellow, green, blue, pink, purple."
  :type '(alist :key-type string :value-type string))

(defcustom org-clipper-highlight-links t
  "Non-nil means each highlight gets a link that jumps back to it on the page."
  :type 'boolean)

(defcustom org-clipper-timestamp-format "[%Y-%m-%d %a %H:%M]"
  "Format of the :date field."
  :type 'string)

(defcustom org-clipper-capture-prefix '("w" . "Web clips")
  "Prefix entry added to `org-capture-templates' by `org-clipper-add-template'.
A cons (KEY . DESCRIPTION) or nil."
  :type '(choice (const nil) (cons string string)))

(defvar org-clipper-data nil
  "Plist of the clip being captured (keywords from the JSON payload).")

(defvar org-clipper-last-data nil
  "Plist of the last clip received, kept for debugging.")

;;;; Field access

(defun org-clipper-get (field &optional data)
  "Raw value of FIELD (a keyword) of the current clip, or of DATA."
  (plist-get (or data org-clipper-data) field))

(defun org-clipper--str (v)
  (cond ((null v) "") ((stringp v) v) ((numberp v) (number-to-string v))
        (t (format "%s" v))))

(defconst org-clipper--guard "\u200b"
  "Inserted after % in clip text so `org-capture' leaves it alone.
Removed again by `org-clipper--tidy-capture-buffer' before the entry is filed.")

(defun org-clipper--protect (s)
  "Guard %^, %? and %\\ in clip text S against `org-capture' expansion."
  (replace-regexp-in-string "%\\([?^\\\\]\\)" (concat "%" org-clipper--guard "\\1") s t))

(defun org-clipper-shift-headings (org level)
  "Return ORG with its top-most heading moved to LEVEL."
  (if (string-empty-p org) org
    (let ((min nil))
      (with-temp-buffer
        (insert org)
        (goto-char (point-min))
        (while (re-search-forward "^\\(\\*+\\)[ \t]" nil t)
          (setq min (min (or min 1000) (length (match-string 1)))))
        (when (and min (/= min level))
          (let ((delta (- level min)))
            (goto-char (point-min))
            (while (re-search-forward "^\\(\\*+\\)\\([ \t]\\)" nil t)
              (replace-match (concat (make-string (max 1 (+ delta (length (match-string 1)))) ?*)
                                     (match-string 2))
                             t t))))
        (buffer-string)))))

(defun org-clipper--color-label (color)
  (or (cdr (assoc color org-clipper-color-labels)) color))

(defun org-clipper-format-highlight (h)
  "Default formatter for highlight plist H: a quote block plus metadata."
  (let* ((org (string-trim (org-clipper--str (or (plist-get h :org) (plist-get h :text)))))
         (note (string-trim (org-clipper--str (plist-get h :note))))
         (color (org-clipper--str (plist-get h :color)))
         (link (org-clipper--str (plist-get h :link)))
         (meta (delq nil
                     (list (unless (string-empty-p note)
                             (concat "- Note :: " (replace-regexp-in-string "\n" "\n  " note)))
                           (unless (or (string-empty-p color) (equal color "yellow"))
                             (concat "- Color :: " (org-clipper--color-label color)))
                           (when (and org-clipper-highlight-links (not (string-empty-p link)))
                             (concat "- Source :: " (org-link-make-string link "jump to highlight")))))))
    (concat "#+begin_quote\n" org "\n#+end_quote"
            (if meta (concat "\n" (string-join meta "\n")) ""))))

(defun org-clipper--highlights (&optional only-annotated)
  (seq-filter (lambda (h) (or (not only-annotated)
                              (not (string-empty-p (string-trim (org-clipper--str (plist-get h :note)))))))
              (org-clipper-get :highlights)))

(defun org-clipper--one-line (s n)
  (let ((s (replace-regexp-in-string "[ \t\n]+" " " (string-trim (org-clipper--str s)))))
    (if (> (length s) n) (concat (substring s 0 (1- n)) "…") s)))

(defun org-clipper--tags (extra)
  (let ((tags (delete-dups (append extra (org-clipper-get :tags) nil))))
    (if tags (concat ":" (string-join tags ":") ":") "")))

(defun org-clipper--properties ()
  (let ((rows (delq nil
                    (mapcar (lambda (p)
                              (let ((v (string-trim (org-clipper--str (org-clipper-get (cdr p))))))
                                (unless (string-empty-p v)
                                  (format ":%s: %s" (car p) (replace-regexp-in-string "\n" " " v)))))
                            '(("URL" . :url) ("SITE" . :site) ("AUTHOR" . :author)
                              ("PUBLISHED" . :published) ("DESCRIPTION" . :description)
                              ("IMAGE" . :image))))))
    (string-join (append '(":PROPERTIES:") rows
                         (list (format ":CLIPPED: %s" (format-time-string "[%Y-%m-%d %a %H:%M]"))
                               ":END:"))
                 "\n")))

(defun org-clipper-field (field &rest args)
  "Value of FIELD for the current clip as an Org string (unescaped).
See `org-clipper' for the list of fields."
  (pcase field
    ((or :title :url :author :published :site :description :image :lang
         :domain :note :mode :template :selection-text :favicon)
     (string-trim (org-clipper--str (org-clipper-get
                                     (if (eq field :selection-text) :selection_text field)))))
    (:words (org-clipper--str (org-clipper-get :words)))
    (:content (org-clipper-shift-headings (org-clipper--str (org-clipper-get :content))
                                          (or (car args) org-clipper-content-level)))
    (:selection (org-clipper-shift-headings (org-clipper--str (org-clipper-get :selection))
                                            (or (car args) org-clipper-content-level)))
    (:body (let ((sel (org-clipper--str (org-clipper-get :selection))))
             (if (and (equal (org-clipper-get :mode) "selection") (not (string-empty-p sel)))
                 (apply #'org-clipper-field :selection args)
               (apply #'org-clipper-field :content args))))
    (:link (let ((url (org-clipper-field :url)) (title (org-clipper-field :title)))
             (cond ((string-empty-p url) title)
                   (t (org-link-make-string url (if (string-empty-p title) nil
                                                  (replace-regexp-in-string "[][]" " " title)))))))
    (:tags (org-clipper--tags args))
    (:tags-list (string-join (org-clipper-get :tags) ", "))
    (:date (format-time-string org-clipper-timestamp-format))
    (:date-active (format-time-string "<%Y-%m-%d %a %H:%M>"))
    (:time (format-time-string "%H:%M"))
    (:properties (org-clipper--properties))
    (:highlights (mapconcat org-clipper-highlight-function (org-clipper--highlights) "\n\n"))
    (:highlight-list
     (mapconcat (lambda (h)
                  (let ((note (string-trim (org-clipper--str (plist-get h :note)))))
                    (concat "- " (org-clipper--one-line (or (plist-get h :org) (plist-get h :text)) 400)
                            (if (string-empty-p note) ""
                              (concat "\n  - " (replace-regexp-in-string "\n" "\n    " note))))))
                (org-clipper--highlights) "\n"))
    (:annotations
     (mapconcat (lambda (h)
                  (format "- /%s/ :: %s"
                          (org-clipper--one-line (plist-get h :text) 160)
                          (replace-regexp-in-string "\n" "\n  " (string-trim (plist-get h :note)))))
                (org-clipper--highlights t) "\n"))
    (:highlight-count (number-to-string (length (org-clipper-get :highlights))))
    (:section
     ;; (org-clipper :section TITLE FIELD [LEVEL]) -> "** TITLE\nVALUE" or ""
     (let* ((title (nth 0 args)) (sub (nth 1 args)) (level (or (nth 2 args) 2))
            (val (if (memq sub '(:content :selection :body))
                     (org-clipper-field sub (1+ level))
                   (org-clipper-field sub))))
       (if (string-empty-p (string-trim val)) ""
         (concat (make-string level ?*) " " title "\n" val))))
    (:if
     ;; (org-clipper :if FIELD "prefix" ["suffix"]) -> prefix VALUE suffix, or ""
     (let ((val (org-clipper-field (nth 0 args))))
       (if (string-empty-p (string-trim val)) ""
         (concat (or (nth 1 args) "") val (or (nth 2 args) "")))))
    (_ (user-error "org-clipper: unknown field %S" field))))

;;;###autoload
(defun org-clipper (field &rest args)
  "Value of clip FIELD, for use as %(org-clipper FIELD ...) in a capture template.
Fields:
  :title :url :site :domain :author :published :description :image :lang
  :note :mode :words :selection-text     plain metadata
  :link                 [[url][title]]
  :tags [EXTRA...]      \":a:b:\" from the popup, plus EXTRA tag strings
  :tags-list            \"a, b\"
  :date :date-active :time   time of the clip
  :properties           property drawer (URL, SITE, AUTHOR, PUBLISHED, CLIPPED)
  :content [LEVEL]      main content converted to Org (headings start at LEVEL)
  :selection [LEVEL]    selected part of the page as Org
  :body [LEVEL]         :selection in selection mode, else :content
  :highlights           every highlight, via `org-clipper-highlight-function'
  :highlight-list       compact list, notes as sub-items
  :annotations          only annotated highlights: - /quote/ :: note
  :highlight-count
  :section TITLE FIELD [LEVEL]   heading TITLE + FIELD, or \"\" if FIELD is empty
  :if FIELD PREFIX [SUFFIX]      PREFIX FIELD SUFFIX, or \"\" if FIELD is empty"
  (let ((s (apply #'org-clipper-field field args)))
    (when org-clipper-data (org-capture-put :org-clipper t))
    (org-clipper--protect s)))

;;;; Defining templates

;;;###autoload
(defun org-clipper-add-template (key label spec &rest props)
  "Define capture template KEY with LABEL and SPEC, and expose it to the extension.
SPEC is the rest of an `org-capture-templates' entry: (TYPE TARGET
TEMPLATE . PROPERTIES).  PROPS go to `org-clipper-templates' (:mode,
:interactive, :description).  Re-running replaces earlier definitions."
  (when (and org-clipper-capture-prefix (> (length key) 1)
             (string-prefix-p (car org-clipper-capture-prefix) key)
             (not (assoc (car org-clipper-capture-prefix) org-capture-templates)))
    (setq org-capture-templates
          (append org-capture-templates
                  (list (list (car org-clipper-capture-prefix) (cdr org-clipper-capture-prefix))))))
  (setq org-capture-templates
        (append (assoc-delete-all key org-capture-templates)
                (list (append (list key label) spec))))
  (setq org-clipper-templates
        (append (assoc-delete-all key org-clipper-templates)
                (list (append (list key label) props))))
  key)

;;;###autoload
(defun org-clipper-use-example-templates ()
  "Install the four example templates under the \"w\" prefix."
  (interactive)
  (let ((clips (expand-file-name "clips.org" org-directory))
        (reading (expand-file-name "reading.org" org-directory))
        (world (expand-file-name "worldbuilding.org" org-directory)))
    (org-clipper-add-template
     "wa" "Article (full page)"
     `(entry (file+olp+datetree ,clips)
             "* %(org-clipper :title) %(org-clipper :tags \"clip\")
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)
%(org-clipper :section \"Content\" :body)"
             :empty-lines 1)
     :mode 'article :description "Main content, highlights and your note, in a date tree in clips.org")
    (org-clipper-add-template
     "wb" "Bookmark"
     `(entry (file+headline ,clips "Bookmarks")
             "* %(org-clipper :link) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :description)
%(org-clipper :note)")
     :mode 'bookmark :description "Link, metadata and note only")
    (org-clipper-add-template
     "wr" "Reading notes (highlights)"
     `(entry (file+headline ,reading "Reading notes")
             "* %(org-clipper :title) %(org-clipper :tags \"reading\")
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)
%(org-clipper :section \"Annotations\" :annotations)"
             :empty-lines 1)
     :mode 'highlights :description "Only your highlights and annotations, in reading.org")
    (org-clipper-add-template
     "ww" "Worldbuilding reference"
     `(entry (file+headline ,world "References")
             "* REF %(org-clipper :title) %(org-clipper :tags \"worldbuilding\")
%(org-clipper :properties)
%?
%(org-clipper :note)
%(org-clipper :section \"Excerpt\" :selection)
%(org-clipper :section \"Highlights\" :highlights)"
             :empty-lines 1)
     :mode 'selection :interactive t
     :description "Opens in Emacs to edit; selection + highlights in worldbuilding.org")
    (unless org-clipper-default-template (setq org-clipper-default-template "wa"))
    org-clipper-templates))

;;;; Capture

(defun org-clipper--tidy-capture-buffer ()
  "Squeeze blank lines left by empty fields (only in org-clipper captures)."
  (when (org-capture-get :org-clipper t)
    (save-excursion
      (goto-char (point-min))
      (while (search-forward (concat "%" org-clipper--guard) nil t)
        (replace-match "%" t t))
      (goto-char (point-min))
      (while (re-search-forward "\n\\([ \t]*\n\\)\\{2,\\}" nil t)
        (replace-match "\n\n"))
      (goto-char (point-min))
      ;; no blank line between a heading / drawer end and what follows
      (while (re-search-forward "^\\(\\*+ .*\\|[ \t]*:END:\\)\n\\([ \t]*\n\\)+" nil t)
        (replace-match "\\1\n"))
      (ignore-errors (org-align-tags t)))))

(add-hook 'org-capture-prepare-finalize-hook #'org-clipper--tidy-capture-buffer)

(defun org-clipper--template-entry (key)
  (let ((tpl (assoc key org-capture-templates)))
    (unless (and tpl (nth 2 tpl))
      (error "Capture template %S is not defined in `org-capture-templates'" key))
    tpl))

(defun org-clipper--target-desc (tpl)
  (let ((target (nth 3 tpl)))
    (when (consp target)
      (let ((f (nth 1 target)))
        (cond ((stringp f) (abbreviate-file-name f))
              ((symbolp f) (symbol-name f)))))))

(defun org-clipper--templates ()
  (vconcat
   (delq nil
         (mapcar (lambda (e)
                   (let* ((key (car e)) (props (cddr e))
                          (tpl (assoc key org-capture-templates)))
                     (when (and tpl (nth 2 tpl))
                       (list :key key :label (or (cadr e) (cadr tpl))
                             :mode (format "%s" (or (plist-get props :mode) "article"))
                             :interactive (if (plist-get props :interactive) t :false)
                             :description (or (plist-get props :description) "")
                             :target (or (org-clipper--target-desc tpl) "")))))
                 org-clipper-templates))))

(defun org-clipper--stored-location ()
  (let ((m org-capture-last-stored-marker))
    (when (and (markerp m) (marker-buffer m))
      (with-current-buffer (marker-buffer m)
        (org-with-wide-buffer
         (goto-char m)
         (list :file (abbreviate-file-name (or (buffer-file-name (buffer-base-buffer)) (buffer-name)))
               :heading (or (ignore-errors
                              (unless (org-before-first-heading-p)
                                (org-link-display-format (org-get-heading t t t t))))
                            "")
               :line (line-number-at-pos)))))))

(defun org-clipper--save (loc)
  (when (and org-clipper-save-buffers loc)
    (let ((m org-capture-last-stored-marker))
      (when (and (markerp m) (marker-buffer m))
        (with-current-buffer (or (buffer-base-buffer (marker-buffer m)) (marker-buffer m))
          (when (and (buffer-file-name) (buffer-modified-p))
            (save-buffer)))))))

(defun org-clipper-capture (data key &optional interactive)
  "File clip DATA (a plist) with capture template KEY.
Non-interactive templates finish immediately.  Return a result plist."
  (let* ((tpl (copy-tree (org-clipper--template-entry key))))
    (setq org-clipper-last-data data)
    (if interactive
        (progn
          (run-at-time 0 nil
                       (lambda ()
                         (let ((org-clipper-data data))
                           (when-let ((f (selected-frame))) (ignore-errors (select-frame-set-input-focus f)))
                           (org-capture nil key))))
          (list :ok t :interactive t :message "Opened the capture buffer in Emacs"))
      (unless (plist-get (nthcdr 5 tpl) :immediate-finish)
        (setcdr (nthcdr 4 tpl) (append (list :immediate-finish t) (nthcdr 5 tpl))))
      (let ((org-clipper-data data)
            (org-capture-templates (cons tpl (assoc-delete-all key (copy-sequence org-capture-templates)))))
        (save-window-excursion
          (org-capture nil key)))
      (let ((loc (org-clipper--stored-location)))
        (org-clipper--save loc)
        (append (list :ok t :interactive :false :message "Clipped") loc)))))

(defun org-clipper--dispatch (req)
  (pcase (plist-get req :op)
    ("templates"
     (let ((tpls (org-clipper--templates)))
       (list :ok t :templates tpls
             :default (or org-clipper-default-template (caar org-clipper-templates) :null)
             :hint (if (zerop (length tpls))
                       "No templates exposed: call (org-clipper-use-example-templates) or org-clipper-add-template in config.el"
                     "")
             :emacs emacs-version :org (org-version))))
    ("clip"
     (let* ((key (plist-get req :template))
            (entry (assoc key org-clipper-templates)))
       (unless entry
         (error "Template %S is not exposed in `org-clipper-templates'" key))
       (org-clipper-capture (plist-get req :data) key (plist-get (cddr entry) :interactive))))
    (op (error "Unknown op %S" op))))

;;;###autoload
(defun org-clipper-server-call (request-file response-file)
  "Entry point for org-clipper-server: read REQUEST-FILE, write RESPONSE-FILE."
  (let ((resp
         (condition-case err
             (let ((req (with-temp-buffer
                          (set-buffer-multibyte t)
                          (let ((coding-system-for-read 'utf-8))
                            (insert-file-contents request-file))
                          (json-parse-buffer :object-type 'plist :array-type 'list
                                             :null-object nil :false-object nil))))
               (org-clipper--dispatch req))
           (error (list :ok :false :error (error-message-string err))))))
    (let ((coding-system-for-write 'utf-8))
      (with-temp-file response-file
        (insert (json-serialize resp))))
    (plist-get resp :ok)))

(provide 'org-clipper)
;;; org-clipper.el ends here
