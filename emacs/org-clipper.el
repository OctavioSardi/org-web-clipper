;;; org-clipper.el --- Web clips from the browser into org-capture  -*- lexical-binding: t; -*-

;; Copyright (C) 2026 Octavio
;; Author: Octavio
;; Version: 0.11.3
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
(require 'cl-lib)
(require 'seq)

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
  :description  free text shown under the label.
  :builtin      set by `org-clipper-use-example-templates' on its starter
                templates; the extension can hide those (Options ->
                Server mode).  Leave it out in your own templates.
  :sites        list of site patterns that preselect this template in
                the popup: a domain (\"wikipedia.org\"), a URL glob
                (\"https://github.com/*/issues/*\") or a /regex/.
  :fields       questions asked in the browser at clip time (popup form,
                leader step-through, phone form): a list of
                (ID LABEL [:choices (\"a\" \"b\")] [:default STRING-OR-:title]
                          [:required t] [:multiline t]).
                Read the answers in the capture template with
                %(org-clipper :var \"ID\").  Quick clips and the context menu
                use the defaults and never ask; a :required field with no
                default makes them fail with a clear message.  Example:
                  :fields ((status \"Status\" :choices (\"to-read\" \"reading\")
                                  :default \"to-read\")
                           (why \"Why clip this?\"))
Clip options (defaults for the popup toggles, which can override them
per clip; see `org-clipper-template-defaults'):
  :include-content     `full', `selection', `none' or `auto' (from :mode)
  :include-highlights  non-nil: put highlights in :highlights
  :include-colors      non-nil: write each highlight's colour
  :color-as-tags       non-nil: colour labels become Org tags
  :highlight-style     `quote', `subheading' or `list'
  :tags                default tags (list of strings)
  :reader-tag          t: add the tag \"reader\" (a file tag in standalone
                       files) so org-reader.el opens the clip in reading
                       mode; `auto' (default): only when the full page is
                       clipped
  :save-images         t: save the article's images next to the clip (see
                       `org-clipper-save-images'); `auto': full page only
  :image-method        `attach', `directory' or `auto' (see
                       `org-clipper-image-method')
  :image-dir           folder for `directory', relative to the note
Destination (where the clip is filed; nil keeps the capture template's
own target).  The popup can override it per clip, but only with paths
under `org-clipper-allowed-roots':
  :destination  (file \"~/org/reading.org\")                 end of the file
                (file \"~/org/reading.org\" :headline \"Inbox\")
                (file \"~/org/reading.org\" :olp (\"Reading\" \"Web\"))
                (file \"~/org/journal.org\" :datetree t)
                (directory \"~/org/clips/\" :filename-format \"%F-<slug>.org\")
                a directory makes each clip a standalone .org file with
                a #+title / #+filetags / property header."
  :type '(repeat (cons (string :tag "Key")
                       (cons (string :tag "Label") (plist :tag "Options")))))

(defcustom org-clipper-default-template nil
  "Key of the template the extension preselects, or nil for the first."
  :type '(choice (const nil) string))

(defcustom org-clipper-clip-id-limit 500
  "How many recently filed clip ids Emacs remembers (0 turns the check off).
The browser extension gives every clip an id and re-sends the same id when it
retries (offline queue, lost response).  A clip whose id is remembered is not
filed a second time; the first result is returned with :duplicate t."
  :type 'integer)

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

(defcustom org-clipper-template-defaults
  '(:include-content auto :include-highlights t :include-colors t
    :color-as-tags nil :highlight-style quote :tags nil
    :reader-tag auto)
  "Clip options used when neither the clip nor the template sets them."
  :type 'plist)

(defcustom org-clipper-reader-tag "reader"
  "Tag added by the :reader-tag clip option.
org-reader.el turns reading mode on for files with this file tag (see
`org-reader-auto-enable-tags')."
  :type 'string)

(defconst org-clipper-colors '("yellow" "orange" "green" "aqua" "blue" "purple" "red")
  "Highlight colours the extension uses (gruvbox accents).")

(defcustom org-clipper-color-labels nil
  "Alist mapping highlight colours to labels, e.g. ((\"green\" . \"idea\")).
Labels are shown in the extension and used for colour tags.  Colours:
yellow, orange, green, aqua, blue, purple, red."
  :type '(alist :key-type string :value-type string))

(defcustom org-clipper-highlight-links t
  "Non-nil means each highlight gets a link that jumps back to it on the page."
  :type 'boolean)

(defcustom org-clipper-allowed-roots nil
  "Directories the extension may choose destinations in (nil: `org-directory').
A destination sent by the popup is refused unless it resolves (after
symlinks) inside one of these.  Destinations written in config.el via
:destination are trusted."
  :type '(repeat directory))

(defcustom org-clipper-standalone-filename-format "%Y%m%d-<slug>.org"
  "Default file name for standalone clips: `format-time-string' with <slug>."
  :type 'string)

(defcustom org-clipper-standalone-header-function #'org-clipper-standalone-header
  "Function returning the header (string) of a new standalone clip file."
  :type 'function)

(defcustom org-clipper-standalone-roam-refs t
  "Non-nil: standalone files get a :ROAM_REFS: property with the URL."
  :type 'boolean)

(defcustom org-clipper-destination-scan-limit 400
  "Maximum number of Org files listed to the popup."
  :type 'integer)

(defcustom org-clipper-suggest-agenda-tags t
  "Non-nil: GET /tags also includes tags found in `org-agenda-files'.
Capped by `org-clipper-suggest-tags-limit'.  Scanning stays in Emacs;
the browser never sends paths for this op."
  :type 'boolean)

(defcustom org-clipper-suggest-tags-limit 500
  "Maximum number of tag suggestions returned by GET /tags."
  :type 'integer)

(defcustom org-clipper-timestamp-format "[%Y-%m-%d %a %H:%M]"
  "Format of the :date field."
  :type 'string)

(defcustom org-clipper-save-images nil
  "Whether clips save the article's images next to the Org text (0.7).
nil keeps remote image links, t saves them, `auto' saves them only for
full-content clips.  A template's :save-images and the popup toggle win
over this.  The receiver downloads the images (public addresses only, see
its --image-* flags); Emacs places them per `org-clipper-image-method'
and rewrites the links to local ones."
  :type '(choice (const :tag "Keep remote links" nil) (const :tag "Save" t)
                 (const :tag "Only for full-content clips" auto)))

(defcustom org-clipper-image-method 'auto
  "Where saved images go.
`attach': the clip heading's org-attach directory (`attachment:' links);
`directory': `org-clipper-image-dir' beside the target file (relative
`file:' links, which survive Syncthing and a different path on a VPS);
`auto': `directory' for standalone files and interactive or non-entry
templates, `attach' otherwise.  A template's :image-method wins."
  :type '(choice (const auto) (const attach) (const directory)))

(defcustom org-clipper-image-dir "attachments"
  "Folder, relative to the target file, for the `directory' image method.
A template's :image-dir wins.  Must stay inside `org-clipper-allowed-roots'."
  :type 'string)

(defcustom org-clipper-capture-prefix '("w" . "Web clips")
  "Prefix entry added to `org-capture-templates' by `org-clipper-add-template'.
A cons (KEY . DESCRIPTION) or nil."
  :type '(choice (const nil) (cons string string)))

(defvar org-clipper-data nil
  "Plist of the clip being captured (keywords from the JSON payload).")

(defvar org-clipper-last-data nil
  "Plist of the last clip received, kept for debugging.")

(defvar org-clipper--filed-ids nil
  "Recently filed clips, newest first: a list of (CLIP-ID . RESULT-PLIST).")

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
  (or (cdr (assoc color org-clipper-color-labels))
      (and (equal color "pink") "purple") ; colour name used before 0.2
      color))

(defun org-clipper--color-label-full (color)
  "COLOR's label, followed by \"(COLOR)\" when the label is not the colour.
org-reader.el reads both forms back to paint the highlight."
  (let ((label (org-clipper--color-label color)))
    (if (or (equal label color) (equal color "pink")) label
      (format "%s (%s)" label color))))

(defun org-clipper--color-tag (color)
  (replace-regexp-in-string "[^[:alnum:]_@#%]+" "_" (org-clipper--color-label color)))

;;;; Clip options

(defun org-clipper--template-props (&optional key)
  (cddr (assoc (or key (org-clipper-get :template)) org-clipper-templates)))

(defun org-clipper--json-key (opt)
  (intern (concat ":" (replace-regexp-in-string "-" "_" (substring (symbol-name opt) 1)))))

(defun org-clipper--auto-content (mode)
  (pcase (format "%s" (or mode "article"))
    ("article" "full") ("selection" "selection") (_ "none")))

(defconst org-clipper--builtin-defaults
  '(:include-content auto :include-highlights t :include-colors t
    :color-as-tags nil :highlight-style quote :tags nil :reader-tag auto)
  "Fallback for options missing from `org-clipper-template-defaults'.")

(defun org-clipper-option (opt &optional key)
  "Effective clip option OPT (e.g. :include-colors) for the current clip.
The clip's own options (popup toggles) win over the template's PLIST in
`org-clipper-templates', which wins over `org-clipper-template-defaults'.
Enum values come back as strings (\"full\", \"quote\"...)."
  (let* ((sent (org-clipper-get :options))
         (jkey (org-clipper--json-key opt))
         (props (org-clipper--template-props key))
         (v (cond ((and (listp sent) (plist-member sent jkey)) (plist-get sent jkey))
                  ((plist-member props opt) (plist-get props opt))
                  ((plist-member org-clipper-template-defaults opt)
                   (plist-get org-clipper-template-defaults opt))
                  ((eq opt :save-images) org-clipper-save-images)
                  ;; options newer than a customized defaults plist
                  (t (plist-get org-clipper--builtin-defaults opt)))))
    (pcase opt
      (:include-content
       (let ((c (format "%s" (or v "auto"))))
         (if (equal c "auto")
             (org-clipper--auto-content (or (org-clipper-get :mode) (plist-get props :mode)))
           c)))
      (:highlight-style (format "%s" (or v "quote")))
      (:tags (append v nil))
      ((or :reader-tag :save-images)
       (cond ((memq v '(nil :false)) nil)
             ((equal (format "%s" v) "auto")
              (equal (org-clipper-option :include-content key) "full"))
             (t t)))
      (_ (and v (not (eq v :false)) t)))))

(defun org-clipper--true-p (v) (and v (not (eq v :false))))

(defun org-clipper--hl-color (color)
  (let ((c (downcase (string-trim (org-clipper--str color)))))
    (if (member c '("yellow" "orange" "green" "aqua" "blue" "purple" "red" "pink")) c "yellow")))

(defun org-clipper--hl-clean-note (note)
  (let ((s (string-trim (org-clipper--str note))))
    (unless (string-empty-p s)
      (setq s (replace-regexp-in-string "\\[" "(" s))
      (setq s (replace-regexp-in-string "\\]" ")" s))
      (setq s (string-trim (replace-regexp-in-string "[ \t\n\r]+" " " s)))
      (unless (string-empty-p s) s))))

(defun org-clipper--hl-sanitize-text (text)
  (let ((s (string-trim (org-clipper--str text))))
    (while (string-match-p "\\[\\[" s)
      (setq s (replace-regexp-in-string "\\[\\[" "[" s)))
    (while (string-match-p "\\]\\]" s)
      (setq s (replace-regexp-in-string "\\]\\]" "]" s)))
    (setq s (string-trim (replace-regexp-in-string "\\]+\\'" "" s)))
    (unless (string-empty-p s) s)))

(defun org-clipper--hl-split-links (para)
  "Split PARA into segments: (:link . s) or (:text . s)."
  (let ((pos 0) (len (length para)) segs)
    (while (and (< pos len) (string-match "\\[\\[[^\n]*?\\]\\]" para pos))
      (let ((start (match-beginning 0))
            (end (match-end 0)))
        (when (> start pos)
          (push (cons :text (substring para pos start)) segs))
        (push (cons :link (substring para start end)) segs)
        (setq pos end)))
    (when (< pos len)
      (push (cons :text (substring para pos)) segs))
    (nreverse segs)))

(defun org-clipper--hl-prepare-para (color para)
  "Prepare PARA for wrapping with COLOR.
Return (wrapped-count . piece-list) where each piece is either a string
or (:hl . \"[[hl:COLOR][inner]]\") and (:raw . str)."
  (let ((pieces nil) (count 0))
    (dolist (seg (org-clipper--hl-split-links para))
      (if (eq (car seg) :link)
          (push (cons :raw (cdr seg)) pieces)
        (let* ((s (cdr seg))
               (lead (if (string-match "\\`[ \t]*" s) (match-string 0 s) ""))
               (trail (if (string-match "[ \t]*\\'" s) (match-string 0 s) ""))
               (san (org-clipper--hl-sanitize-text s)))
          (if san
              (progn
                (unless (string-empty-p lead) (push (cons :raw lead) pieces))
                (push (cons :hl (concat "[[hl:" color "][" san "]]")) pieces)
                (setq count (1+ count))
                (unless (string-empty-p trail) (push (cons :raw trail) pieces)))
            (push (cons :raw s) pieces)))))
    (cons count (nreverse pieces))))

(defun org-clipper--hl-wrap-paras (color text note-suffix)
  "Wrap non-empty paragraphs of TEXT in [[hl:COLOR][...]].
Attach NOTE-SUFFIX to the last wrapped piece.  Return (wrapped . count)."
  (let* ((col (org-clipper--hl-color color))
         (paras (split-string (string-trim (org-clipper--str text)) "\n[ \t]*\n+"))
         (prepared (mapcar (lambda (p) (org-clipper--hl-prepare-para col p)) paras))
         (total (apply #'+ (mapcar #'car prepared)))
         (last-para-idx -1))
    (when (> total 0)
      (dotimes (i (length prepared))
        (when (> (car (nth i prepared)) 0)
          (setq last-para-idx i)))
      (let ((idx 0) out-paras)
        (dolist (prep prepared)
          (let ((pieces (cdr prep))
                (last-hl-idx -1))
            (when (= idx last-para-idx)
              (let ((j 0))
                (dolist (pc pieces)
                  (when (eq (car pc) :hl) (setq last-hl-idx j))
                  (setq j (1+ j)))))
            (let ((j 0) buf)
              (dolist (pc pieces)
                (push (cdr pc) buf)
                (when (and (= idx last-para-idx) (= j last-hl-idx)
                           (not (string-empty-p note-suffix)))
                  (push note-suffix buf))
                (setq j (1+ j)))
              (push (apply #'concat (nreverse buf)) out-paras)))
          (setq idx (1+ idx)))
        (cons (string-join (nreverse out-paras) "\n\n") total)))))

(defun org-clipper--hl-wrap-text (color org-text plain-text note)
  "Wrap ORG-TEXT (falling back to PLAIN-TEXT if purely a link) in [[hl:COLOR][...]].
Return (formatted . note-inlined-p)."
  (let* ((clean-note (org-clipper--hl-clean-note note))
         (suffix (if clean-note (concat "[fn:: " clean-note "]") ""))
         (res (org-clipper--hl-wrap-paras color org-text suffix)))
    (unless res
      (setq res (org-clipper--hl-wrap-paras color plain-text suffix)))
    (if res
        (cons (car res) (and clean-note t))
      (cons (string-trim (org-clipper--str org-text)) nil))))

(defun org-clipper--highlight-in-body-p (h)
  "Non-nil if H is already inline in the rendered body of the current entry."
  (when (equal (org-clipper--str (org-clipper-get :inline_highlights)) "org")
    (let ((ic (org-clipper-option :include-content)))
      (unless (equal ic "none")
        (let* ((sel-p (org-clipper--nonempty (org-clipper-get :selection)))
               (cnt-p (org-clipper--nonempty (org-clipper-get :content)))
               (body-sel (and (equal ic "selection") sel-p))
               (renders-sel (and sel-p
                                 (or (org-clipper-get :_has-selection)
                                     (and (org-clipper-get :_has-body) body-sel))))
               (renders-cnt (and cnt-p
                                 (or (org-clipper-get :_has-content)
                                     (and (org-clipper-get :_has-body) (not body-sel))))))
          (or (and renders-cnt (org-clipper--true-p (plist-get h :in_content)))
              (and renders-sel (org-clipper--true-p (plist-get h :in_selection)))))))))

(defun org-clipper--render-highlight-text (h &optional max-len)
  "Return (text . note-inlined-p) for highlight H, optionally truncated to MAX-LEN."
  (let* ((raw-org (string-trim (org-clipper--str (or (plist-get h :org) (plist-get h :text)))))
         (raw-plain (string-trim (org-clipper--str (plist-get h :text)))))
    (when max-len
      (setq raw-org (org-clipper--one-line raw-org max-len))
      (setq raw-plain (org-clipper--one-line raw-plain max-len)))
    (if (and (equal (org-clipper--str (org-clipper-get :inline_highlights)) "org")
             (not (org-clipper--highlight-in-body-p h)))
        (org-clipper--hl-wrap-text (plist-get h :color) raw-org raw-plain (plist-get h :note))
      (cons raw-org nil))))

(defun org-clipper--quote (h &optional text)
  (concat "#+begin_quote\n"
          (or text (string-trim (org-clipper--str (or (plist-get h :org) (plist-get h :text)))))
          "\n#+end_quote"))

(defun org-clipper--highlight-meta (h &optional omit-note)
  (let* ((note (string-trim (org-clipper--str (plist-get h :note))))
         (color (org-clipper--str (plist-get h :color)))
         (link (org-clipper--str (plist-get h :link))))
    (delq nil
          (list (unless (or omit-note (string-empty-p note))
                  (concat "- Note :: " (replace-regexp-in-string "\n" "\n  " note)))
                (when (and (org-clipper-option :include-colors) (not (string-empty-p color)))
                  (concat "- Color :: " (org-clipper--color-label-full color)))
                (when (and org-clipper-highlight-links (not (string-empty-p link)))
                  (concat "- Source :: " (org-link-make-string link "jump to highlight")))))))

(defun org-clipper-format-highlight (h)
  "Default formatter for highlight plist H: a quote block plus a metadata list."
  (let* ((rendered (org-clipper--render-highlight-text h))
         (meta (org-clipper--highlight-meta h (cdr rendered))))
    (concat (org-clipper--quote h (car rendered)) (if meta (concat "\n" (string-join meta "\n")) ""))))

(defun org-clipper--format-subheading (h level)
  (let* ((title (org-clipper--one-line (plist-get h :text) 70))
         (tag (and (org-clipper-option :color-as-tags)
                   (not (string-empty-p (org-clipper--str (plist-get h :color))))
                   (concat " :" (org-clipper--color-tag (plist-get h :color)) ":")))
         (rendered (org-clipper--render-highlight-text h))
         (meta (org-clipper--highlight-meta h (cdr rendered))))
    (concat (make-string level ?*) " " (replace-regexp-in-string "[][]" " " title) (or tag "") "\n"
            (org-clipper--quote h (car rendered))
            (if meta (concat "\n" (string-join meta "\n")) ""))))

(defun org-clipper--format-list-item (h)
  (let* ((rendered (org-clipper--render-highlight-text h 400))
         (note (string-trim (org-clipper--str (plist-get h :note))))
         (color (org-clipper--str (plist-get h :color))))
    (concat "- " (car rendered)
            (if (and (org-clipper-option :include-colors) (not (string-empty-p color)))
                (format " (%s)" (org-clipper--color-label color)) "")
            (if (or (cdr rendered) (string-empty-p note)) ""
              (concat "\n  - " (replace-regexp-in-string "\n" "\n    " note))))))

(defun org-clipper--render-highlights (&optional level)
  (when (org-clipper-option :include-highlights)
    (let ((hs (org-clipper--highlights)))
      (pcase (org-clipper-option :highlight-style)
        ("subheading" (mapconcat (lambda (h) (org-clipper--format-subheading
                                              h (or level org-clipper-content-level)))
                                 hs "\n"))
        ("list" (mapconcat #'org-clipper--format-list-item hs "\n"))
        (_ (mapconcat org-clipper-highlight-function hs "\n\n"))))))

(defun org-clipper--highlights (&optional only-annotated)
  (seq-filter (lambda (h) (or (not only-annotated)
                              (not (string-empty-p (string-trim (org-clipper--str (plist-get h :note)))))))
              (org-clipper-get :highlights)))

(defun org-clipper--one-line (s n)
  (let ((s (replace-regexp-in-string "[ \t\n]+" " " (string-trim (org-clipper--str s)))))
    (if (> (length s) n) (concat (substring s 0 (1- n)) "…") s)))

(defun org-clipper--color-tags ()
  (when (and (org-clipper-option :color-as-tags) (org-clipper-option :include-highlights))
    (delete-dups (delq nil (mapcar (lambda (h)
                                     (let ((c (org-clipper--str (plist-get h :color))))
                                       (unless (string-empty-p c) (org-clipper--color-tag c))))
                                   (org-clipper--highlights))))))

(defun org-clipper--tags (extra)
  (let* ((sent-options (listp (org-clipper-get :options)))
         (tags (delete-dups (append extra
                                    ;; template default tags: the popup already merged them
                                    (unless (and sent-options (org-clipper-get :options))
                                      (org-clipper-option :tags))
                                    (append (org-clipper-get :tags) nil)
                                    (org-clipper--color-tags)
                                    (and (org-clipper-option :reader-tag)
                                         (list org-clipper-reader-tag))))))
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
    (:clip-id (org-clipper--str (org-clipper-get :clip_id)))
    (:content (if (equal (org-clipper-option :include-content) "none") ""
                (org-clipper-shift-headings (org-clipper--str (org-clipper-get :content))
                                            (or (car args) org-clipper-content-level))))
    (:selection (if (equal (org-clipper-option :include-content) "none") ""
                  (org-clipper-shift-headings (org-clipper--str (org-clipper-get :selection))
                                              (or (car args) org-clipper-content-level))))
    (:body (let ((sel (org-clipper--str (org-clipper-get :selection))))
             (if (and (equal (org-clipper-option :include-content) "selection")
                      (not (string-empty-p sel)))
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
    (:highlights (or (org-clipper--render-highlights (car args)) ""))
    (:color-tags (let ((tags (org-clipper--color-tags)))
                   (if tags (concat ":" (string-join tags ":") ":") "")))
    (:highlight-list
     (mapconcat (lambda (h)
                  (let* ((rendered (org-clipper--render-highlight-text h 400))
                         (note (string-trim (org-clipper--str (plist-get h :note)))))
                    (concat "- " (car rendered)
                            (if (or (cdr rendered) (string-empty-p note)) ""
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
            (val (if (memq sub '(:content :selection :body :highlights))
                     (org-clipper-field sub (1+ level))
                   (org-clipper-field sub))))
       (if (string-empty-p (string-trim val)) ""
         (concat (make-string level ?*) " " title "\n" val))))
    (:if
     ;; (org-clipper :if FIELD "prefix" ["suffix"]) -> prefix VALUE suffix, or ""
     (let ((val (org-clipper-field (nth 0 args))))
       (if (string-empty-p (string-trim val)) ""
         (concat (or (nth 1 args) "") val (or (nth 2 args) "")))))
    ((or :var :field) (org-clipper--var (car args)))
    (_ (user-error "org-clipper: unknown field %S" field))))

;;;###autoload
(defun org-clipper (field &rest args)
  "Value of clip FIELD, for %(org-clipper FIELD ...) in a capture template.
Fields:
  :title :url :site :domain :author :published :description :image :lang
  :note :mode :words :selection-text     plain metadata
  :clip-id              the extension's id for this clip (UUID); handy as a property
  :link                 [[url][title]]
  :tags [EXTRA...]      \":a:b:\" from the popup (or the template's :tags),
                        EXTRA tag strings and (:color-as-tags) colour labels
  :color-tags           only the colour-label tags
  :tags-list            \"a, b\"
  :date :date-active :time   time of the clip
  :properties           property drawer (URL, SITE, AUTHOR, PUBLISHED, CLIPPED)
  :content [LEVEL]      main content converted to Org (headings start at LEVEL)
  :selection [LEVEL]    selected part of the page as Org
  :body [LEVEL]         :selection when the clip's content option is
                        `selection', else :content (\"\" when it is `none')
  :highlights [LEVEL]   every highlight in the :highlight-style (quote via
                        `org-clipper-highlight-function', subheading, list);
                        \"\" when :include-highlights is off
  :highlight-list       compact list, notes as sub-items
  :annotations          only annotated highlights: - /quote/ :: note
  :highlight-count
  :section TITLE FIELD [LEVEL] heading TITLE + FIELD, or \"\" if FIELD is empty
  :if FIELD PREFIX [SUFFIX]      PREFIX FIELD SUFFIX, or \"\" if FIELD is empty
  :var ID               value of the template's :fields entry ID, as typed or
                        chosen in the browser (default when skipped); \"\" if the
                        template has no such field"
  (let ((s (apply #'org-clipper-field field args)))
    (when org-clipper-data (org-capture-put :org-clipper t))
    (org-clipper--protect s)))

;;;; Template fields (asked in the browser at clip time)

;; A template can declare :fields; the extension fetches them with the
;; templates and asks for the values in its popup, its leader menu or its phone
;; form.  The values travel in the clip as {id: text}: data, never Lisp.  A
;; template reads them with %(org-clipper :var "id").

(defconst org-clipper--reserved-field-ids
  '("title" "tags" "note" "url" "author" "site" "domain" "published"
    "description" "image" "lang" "mode" "content" "selection" "highlights"
    "template" "options" "destination" "words" "clip-id" "clip_id" "fields"
    "date" "time" "link" "body" "properties")
  "Field ids a template may not use: they name built-in clip data.")

(defconst org-clipper--default-from
  '(:title :url :site :domain :author :description :published)
  "Clip fields a template field's :default may name (e.g. :default :title).")

(defun org-clipper--field-id-string (id)
  "ID (a symbol, keyword or string) as a string, or nil."
  (cond ((keywordp id) (substring (symbol-name id) 1))
        ((symbolp id) (and id (symbol-name id)))
        ((stringp id) id)))

(defun org-clipper--field-problem (spec)
  "Why field SPEC, (ID LABEL . PLIST), is not usable; nil when it is."
  (let* ((id (and (consp spec) (org-clipper--field-id-string (car spec))))
         (plist (and (consp spec) (cddr spec)))
         (choices (plist-get plist :choices))
         (def (plist-get plist :default)))
    (cond
     ((not (and id (string-match-p "\\`[A-Za-z][A-Za-z0-9_-]\\{0,39\\}\\'" id)))
      (format "field id %S must start with a letter and use letters, digits, - and _ only" (car-safe spec)))
     ((member (downcase id) org-clipper--reserved-field-ids)
      (format "field id %S is reserved (it names built-in clip data)" id))
     ((not (stringp (cadr spec)))
      (format "field %S needs a label string, e.g. (%s \"Label\")" id id))
     ((and choices (not (and (listp choices) (seq-every-p #'stringp choices))))
      (format "field %S: :choices must be a list of strings" id))
     ((and def (not (stringp def)) (not (memq def org-clipper--default-from)))
      (format "field %S: :default must be a string or one of %S" id org-clipper--default-from))
     ((and choices (stringp def) (not (string-empty-p def)) (not (member def choices)))
      (format "field %S: :default %S is not one of its :choices" id def)))))

(defun org-clipper--validate-fields (key fields)
  "Signal a clear error when template KEY's FIELDS list is not usable."
  (let ((seen nil))
    (dolist (f fields)
      (when-let ((why (org-clipper--field-problem f)))
        (user-error "org-clipper: template %S: %s" key why))
      (let ((id (org-clipper--field-id-string (car f))))
        (when (member (downcase id) seen)
          (user-error "org-clipper: template %S: duplicate field id %S" key id))
        (push (downcase id) seen)))))

(defun org-clipper--fields-spec (&optional key)
  "Normalized :fields of template KEY (default: the clip's template).
A list of plists (:id :label :choices :default :default-from :required :multiline)
for the usable fields; unusable ones are skipped (see `org-clipper-add-template',
which reports them when the template is defined)."
  (let (out)
    (dolist (f (plist-get (org-clipper--template-props key) :fields))
      (unless (org-clipper--field-problem f)
        (let* ((plist (cddr f)) (def (plist-get plist :default)))
          (push (list :id (org-clipper--field-id-string (car f))
                      :label (cadr f)
                      :choices (plist-get plist :choices)
                      :default (if (stringp def) def "")
                      :default-from (and (keywordp def) (substring (symbol-name def) 1))
                      :required (and (plist-get plist :required) t)
                      :multiline (and (plist-get plist :multiline) t))
                out))))
    (nreverse out)))

(defun org-clipper--fields-json (key)
  (vconcat
   (mapcar (lambda (f)
             (list :id (plist-get f :id) :label (plist-get f :label)
                   :choices (vconcat (plist-get f :choices))
                   :default (plist-get f :default)
                   :default_from (or (plist-get f :default-from) "")
                   :required (if (plist-get f :required) t :false)
                   :multiline (if (plist-get f :multiline) t :false)))
           (org-clipper--fields-spec key))))

(defun org-clipper--field-default (f data)
  "Default value of normalized field F for clip DATA."
  (let ((from (plist-get f :default-from)))
    (if from
        (org-clipper--str (plist-get data (intern (concat ":" from))))
      (plist-get f :default))))

(defun org-clipper--field-values (key data &optional lenient)
  "Resolve template KEY's fields for clip DATA: an alist (ID . VALUE).
The value is what the clip sent, else the field's default.  Unless LENIENT,
signal an error (before anything is captured) when a value is not one of the
field's :choices or a :required field is empty."
  (let ((sent (plist-get data :fields)) (label (cadr (assoc key org-clipper-templates))))
    (mapcar
     (lambda (f)
       (let* ((id (plist-get f :id))
              (k (intern (concat ":" id)))
              (raw (and (listp sent) (plist-member sent k) (plist-get sent k)))
              (v (if (plist-member sent k) (org-clipper--str raw) (org-clipper--field-default f data)))
              (v (replace-regexp-in-string "\0" "" v))
              (v (string-trim (if (plist-get f :multiline) v
                                (replace-regexp-in-string "[ \t]*[\r\n]+[ \t]*" " " v)))))
         (unless lenient
           (when (and (plist-get f :choices) (not (string-empty-p v))
                      (not (member v (plist-get f :choices))))
             (user-error "Template %s: %S is not one of the choices for %s (%s)"
                         (or label key) v (plist-get f :label)
                         (mapconcat #'identity (plist-get f :choices) ", ")))
           (when (and (plist-get f :required) (string-empty-p v))
             (user-error "Template %s needs a value for %s (field %s): fill it in the popup or the leader menu; quick clips only use defaults"
                         (or label key) (plist-get f :label) id)))
         (cons id v)))
     (org-clipper--fields-spec key))))

(defun org-clipper--var (id)
  "Value of template field ID for the current clip (\"\" when unknown)."
  (let ((id (org-clipper--field-id-string id))
        (res (plist-get org-clipper-data :fields-resolved)))
    (cond ((null id) "")
          (res (or (cdr (assoc id res)) ""))
          (t (let ((sent (plist-get org-clipper-data :fields)))
               (org-clipper--str (and (listp sent) (plist-get sent (intern (concat ":" id))))))))))

(defun org-clipper--check-no-prompts (key tpl)
  "Refuse, with a pointer to :fields, a non-interactive template that asks in Emacs."
  (let ((text (nth 4 tpl)))
    (when (and (stringp text) (string-match "%\\^\\({[^}]*}\\|[[:alpha:]]\\)" text))
      (user-error "Template %s asks a question in Emacs (%s), so it cannot be filed from the browser.  Set :interactive t to answer in Emacs, or ask in the browser with :fields and %%(org-clipper :var \"id\")"
                  (or (cadr (assoc key org-clipper-templates)) key) (match-string 0 text)))))

;;;; Defining templates

;;;###autoload
(defun org-clipper-add-template (key label spec &rest props)
  "Define capture template KEY with LABEL and SPEC, and expose it to the extension.
SPEC is the rest of an `org-capture-templates' entry: (TYPE TARGET
TEMPLATE . PROPERTIES).  PROPS go to `org-clipper-templates' (:mode,
:interactive, :description, :sites and the clip options :include-content,
:include-highlights, :include-colors, :color-as-tags, :highlight-style,
:tags; see `org-clipper-templates').  Re-running replaces earlier definitions."
  (org-clipper--validate-fields key (plist-get props :fields))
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

;;;; Starter (example) templates

(defconst org-clipper--example-template-forms
  '((org-clipper-add-template
     "wa" "Article (full page)"
     `(entry (file+olp+datetree ,(expand-file-name "clips.org" org-directory))
             "* %(org-clipper :title) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)
%(org-clipper :section \"Content\" :body)"
             :empty-lines 1)
     :mode 'article :tags '("clip")
     :description "Main content, highlights and your note, in a date tree in clips.org")
    (org-clipper-add-template
     "wb" "Bookmark"
     `(entry (file+headline ,(expand-file-name "clips.org" org-directory) "Bookmarks")
             "* %(org-clipper :link) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :description)
%(org-clipper :note)")
     :mode 'bookmark :include-highlights nil :tags '("bookmark")
     :description "Link, metadata and note only")
    (org-clipper-add-template
     "wk" "Bookmark + page archive"
     `(entry (file+headline ,(expand-file-name "clips.org" org-directory) "Bookmarks")
             "* %(org-clipper :link) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :description)
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)
%(org-clipper :section \"Archived page\" :content)"
             :empty-lines 1)
     :include-content 'full :highlight-style 'list :include-colors nil :tags '("bookmark" "archive")
     :reader-tag nil
     :description "Bookmark that also stores the full page (and highlights as a list)")
    (org-clipper-add-template
     "wn" "Standalone article (own .org file)"
     ;; the file target is replaced by :destination
     `(entry (file ,(expand-file-name "clips.org" org-directory))
             "* %(org-clipper :title)
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)
%(org-clipper :section \"Content\" :body)")
     :include-content 'full :tags '("article") :reader-tag t
     :destination `(directory ,(expand-file-name "clips/" org-directory))
     :description "Each clip becomes its own file in clips/ (#+title, #+filetags, ROAM_REFS)")
    (org-clipper-add-template
     "wr" "Reading notes (highlights)"
     `(entry (file+headline ,(expand-file-name "reading.org" org-directory) "Reading notes")
             "* %(org-clipper :title) %(org-clipper :tags)
%(org-clipper :properties)
%(org-clipper :note)
%(org-clipper :section \"Highlights\" :highlights)
%(org-clipper :section \"Annotations\" :annotations)"
             :empty-lines 1)
     :mode 'highlights :highlight-style 'subheading :color-as-tags t :tags '("reading")
     :sites '("wikipedia.org" "substack.com" "medium.com")
     :description "Only your highlights (one subheading each, colour tags), in reading.org")
    (org-clipper-add-template
     "ww" "Worldbuilding reference"
     `(entry (file+headline ,(expand-file-name "worldbuilding.org" org-directory) "References")
             "* REF %(org-clipper :title) %(org-clipper :tags)
%(org-clipper :properties)
%?
%(org-clipper :note)
%(org-clipper :section \"Excerpt\" :selection)
%(org-clipper :section \"Highlights\" :highlights)"
             :empty-lines 1)
     :mode 'selection :interactive t :tags '("worldbuilding")
     :description "Opens in Emacs to edit; selection + highlights in worldbuilding.org"))
  "The starter templates (wa wb wk wn wr ww), as `org-clipper-add-template' forms.
The single source for both `org-clipper-use-example-templates' (which
evaluates them) and `org-clipper-example-templates-elisp' (which prints them).")

;;;###autoload
(defun org-clipper-use-example-templates ()
  "Install the example templates (wa wb wk wn wr ww) under the \"w\" prefix.
They are marked :builtin, so the extension can hide them; redefining a key
with `org-clipper-add-template' makes it yours (not built-in).  To own and
edit them in your config instead, see `org-clipper-insert-example-templates'."
  (interactive)
  (dolist (form org-clipper--example-template-forms)
    (let* ((key (eval form t))
           (e (assoc key org-clipper-templates)))
      (setcdr (cdr e) (plist-put (cddr e) :builtin t))))
  (unless org-clipper-default-template (setq org-clipper-default-template "wa"))
  org-clipper-templates)

(defun org-clipper--example-form-string (form)
  "Print the `org-clipper-add-template' FORM readably.
KEY and LABEL first, then SPEC, then one PROPS pair per line."
  (pcase-let ((`(,fn ,key ,label ,spec . ,props) form)
              (print (lambda (x) (let ((print-quoted t) (print-escape-newlines nil)
                                       (print-length nil) (print-level nil))
                                   (prin1-to-string x)))))
    (concat (format "(%s %s %s\n %s" fn (funcall print key) (funcall print label)
                    (pcase spec
                      ;; `(TYPE TARGET TEMPLATE . PROPS): the template on its own line
                      (`(\` (,type ,target ,template . ,rest))
                       (format "`(%s %s\n   %s%s)" type
                               ;; inside the backquote so ,(...) prints as such
                               (substring (funcall print (list '\` target)) 1)
                               (funcall print template)
                               (mapconcat (lambda (x) (concat " " (funcall print x))) rest "")))
                      (_ (funcall print spec))))
            (mapconcat (lambda (pair) (format "\n %s %s" (funcall print (car pair))
                                              (funcall print (cadr pair))))
                       (seq-partition props 2) "")
            ")")))

;;;###autoload
(defun org-clipper-example-templates-elisp ()
  "Return the starter templates (wa wb wk wn wr ww) as Elisp for your config.
The string holds standalone `org-clipper-add-template' forms, the same
definitions `org-clipper-use-example-templates' installs, but user-owned
\(not built-in), plus the default template setup.  Paste it in place of
\(org-clipper-use-example-templates) and edit freely."
  (concat ";; Org Web Clipper starter templates (from `org-clipper-example-templates-elisp').\n"
          (mapconcat #'org-clipper--example-form-string org-clipper--example-template-forms "\n\n")
          "\n\n(unless org-clipper-default-template (setq org-clipper-default-template \"wa\"))\n"))

;;;###autoload
(defun org-clipper-insert-example-templates ()
  "Insert the starter templates as editable Elisp forms at point.
They are `org-clipper-add-template' calls (see
`org-clipper-example-templates-elisp').
Use it in your config (or a `config.org' source block) instead of calling
`org-clipper-use-example-templates', so the templates are yours to edit."
  (interactive)
  (insert (org-clipper-example-templates-elisp)))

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

(defun org-clipper--template-options (key)
  "Clip options of template KEY as a JSON-ready plist (popup defaults)."
  (let ((org-clipper-data (list :template key)))
    (list :include_content (org-clipper-option :include-content key)
          :include_highlights (if (org-clipper-option :include-highlights key) t :false)
          :include_colors (if (org-clipper-option :include-colors key) t :false)
          :color_as_tags (if (org-clipper-option :color-as-tags key) t :false)
          :highlight_style (org-clipper-option :highlight-style key)
          :reader_tag (if (org-clipper-option :reader-tag key) t :false)
          :save_images (if (org-clipper-option :save-images key) t :false)
          :tags (vconcat (mapcar (lambda (x) (format "%s" x)) (org-clipper-option :tags key))))))


(defun org-clipper--tag-name (x)
  "Return a usable Org tag name from an alist entry X, or nil."
  (let ((s (cond ((and (stringp x) x))
                 ((and (consp x) (stringp (car x)) (car x))))))
    (when (and s (string-match-p "\\`[[:alnum:]_@#%]+\\'" s))
      s)))

(defun org-clipper--file-tag-names (file)
  "Tags appearing as filetags or heading tags in FILE, without visiting it."
  (when (and (stringp file) (file-readable-p file))
    (with-temp-buffer
      (insert-file-contents file nil nil 2000000)
      (let (tags)
        (goto-char (point-min))
        (while (re-search-forward "^[ \t]*#\\+filetags:[ \t]*\\(.+\\)$" nil t)
          (dolist (x (split-string (match-string 1) ":" t "[ \t]+"))
            (push x tags)))
        (goto-char (point-min))
        (while (re-search-forward "^\\*+ .*[ \t]\\(:[[:alnum:]_@#%:]+\\)[ \t]*$" nil t)
          (dolist (x (split-string (match-string 1) ":" t))
            (push x tags)))
        tags))))

(defun org-clipper--suggest-tags ()
  "Sorted, de-duplicated tag names for GET /tags, capped by `org-clipper-suggest-tags-limit'."
  (let* ((limit (max 1 (or org-clipper-suggest-tags-limit 500)))
         (seen (make-hash-table :test #'equal))
         (out '()))
    (cl-labels ((add (x)
                  (let ((s (org-clipper--tag-name x)))
                    (when (and s (not (gethash s seen)) (< (hash-table-count seen) limit))
                      (puthash s t seen)
                      (push s out)))))
      (dolist (a (append org-tag-persistent-alist org-tag-alist nil))
        (add a))
      (when org-clipper-suggest-agenda-tags
        (dolist (f (ignore-errors (org-agenda-files t t)))
          (when (and f (< (hash-table-count seen) limit))
            (if-let ((buf (find-buffer-visiting f)))
                (dolist (c (with-current-buffer buf (org-get-buffer-tags)))
                  (add (car c)))
              (dolist (s (org-clipper--file-tag-names f))
                (add s)))))))
    (vconcat (sort out #'string<))))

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
                             :builtin (if (plist-get props :builtin) t :false)
                             :description (or (plist-get props :description) "")
                             :target (or (org-clipper--target-desc tpl) "")
                             :sites (vconcat (mapcar (lambda (x) (format "%s" x))
                                                     (plist-get props :sites)))
                             :options (org-clipper--template-options key)
                             :fields (org-clipper--fields-json key)
                             :destination (org-clipper--destination-json key)))))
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

;;;; Never block on a prompt

;; A clip runs inside an `emacsclient --eval'.  If anything in it asks a
;; question in the minibuffer ("clips.org changed on disk; really edit?",
;; "save file?", a lock, a debugger), Emacs waits for a key, the eval never
;; returns, and every later request from the browser queues behind it.  So
;; non-interactive clips run with prompts turned into errors the extension
;; can show, and stale target buffers are reverted first when that is safe.

(define-error 'org-clipper-would-prompt "Emacs would have asked a question")

(defun org-clipper--refuse-prompt (&rest args)
  (let ((q (car args)))
    (signal 'org-clipper-would-prompt
            (list (format "Emacs wanted to ask %S; clip not filed. Deal with it in Emacs and retry"
                          (string-trim (if (stringp q) q (format "%s" (or q "a question")))))))))

(defcustom org-clipper-read-clipboard nil
  "When non-nil, browser clips let `org-capture' read the system clipboard.
`org-capture' always asks the window system for PRIMARY, CLIPBOARD and
SECONDARY (for %x and %c).  When the clipboard owner is slow to answer
(a browser, a remote X client, xpra, some Wayland bridges) every request
can wait up to `x-selection-timeout' (5 s) and a clip takes 20 s or more.
Clips from the browser carry their own text, so by default we skip it."
  :type 'boolean :group 'org-clipper)

(defmacro org-clipper--without-prompts (&rest body)
  "Run BODY; any minibuffer question signals `org-clipper-would-prompt'."
  (declare (indent 0) (debug t))
  `(cl-letf (((symbol-function 'yes-or-no-p) #'org-clipper--refuse-prompt)
             ((symbol-function 'y-or-n-p) #'org-clipper--refuse-prompt)
             ((symbol-function 'read-from-minibuffer) #'org-clipper--refuse-prompt)
             ((symbol-function 'read-string) #'org-clipper--refuse-prompt)
             ((symbol-function 'completing-read) #'org-clipper--refuse-prompt)
             ((symbol-function 'read-char-choice) #'org-clipper--refuse-prompt)
             ((symbol-function 'read-char-from-minibuffer) #'org-clipper--refuse-prompt)
             ((symbol-function 'read-multiple-choice) #'org-clipper--refuse-prompt)
             ((symbol-function 'ask-user-about-supersession-threat)
              (lambda (fn) (org-clipper--refuse-prompt
                            (format "%s changed on disk; really edit the buffer?"
                                    (file-name-nondirectory (or fn "file"))))))
             ((symbol-function 'ask-user-about-lock)
              (lambda (fn opponent) (org-clipper--refuse-prompt
                                     (format "%s is locked by %s" fn opponent)))))
     (let ((debug-on-error nil) (debug-on-quit nil) (debug-on-signal nil))
       ,@body)))

(defmacro org-clipper--without-clipboard (&rest body)
  "Run BODY without reading window-system selections.
See `org-clipper-read-clipboard'."
  (declare (indent 0) (debug t))
  `(if org-clipper-read-clipboard
       (progn ,@body)
     (cl-letf (((symbol-function 'org-get-x-clipboard) #'ignore))
       (let ((interprogram-paste-function nil))
         ,@body))))

(defun org-clipper--target-file (target)
  "File of capture TARGET (a list like (file+headline F H)), when it is knowable."
  (let ((f (and (consp target) (nth 1 target))))
    (cond ((stringp f) (expand-file-name f org-directory))
          ((and (symbolp f) (boundp f) (stringp (symbol-value f)))
           (expand-file-name (symbol-value f) org-directory)))))

(defun org-clipper--refresh-target (file)
  "Make FILE's buffer safe to capture into without questions.
Unmodified buffers that changed on disk are reverted silently; a buffer
with unsaved edits that also changed on disk is an error."
  (when-let ((buf (and file (get-file-buffer file))))
    (with-current-buffer buf
      (unless (verify-visited-file-modtime buf)
        (if (buffer-modified-p)
            (error "%s has unsaved edits in Emacs and also changed on disk; save or revert it in Emacs, then retry"
                   (abbreviate-file-name file))
          (revert-buffer t t t))))))

;;;; Local images (0.7)

(declare-function org-attach-dir-from-id "org-attach" (id &optional existing))
(declare-function org-id-add-location "org-id" (id file))
(declare-function org-id-new "org-id" (&optional prefix))

;; The receiver downloads a clip's images into a private spool and sends
;; (:url :file :name :sha256 :bytes) for each.  Here they are copied where
;; the clip lands and the [[URL]] links in the converted text are rewritten.
;; Names are content hashes, so the same image is stored once per folder.
;; Image trouble never fails a clip: what cannot be placed keeps its link.

(defun org-clipper--image-setting (prop var key)
  (let ((props (org-clipper--template-props key)))
    (if (plist-member props prop) (plist-get props prop) (symbol-value var))))

(defun org-clipper--in-roots-p (path)
  (let ((true (file-name-as-directory (file-truename (expand-file-name path)))))
    (seq-some (lambda (r) (or (file-in-directory-p true r) (equal true r))) (org-clipper--roots))))

(defun org-clipper--image-method (key tpl dest interactive)
  (let ((m (format "%s" (org-clipper--image-setting :image-method 'org-clipper-image-method key)))
        (simple (or interactive (not (eq (nth 2 tpl) 'entry)))))
    (cond ((equal m "directory") 'directory)
          ((equal m "attach") (if simple 'directory 'attach))
          ((or simple (equal (plist-get dest :type) "directory")) 'directory)
          (t 'attach))))

(defun org-clipper--image-subdir (key)
  (let ((d (org-clipper--str (org-clipper--image-setting :image-dir 'org-clipper-image-dir key))))
    (when (or (string-empty-p d) (file-name-absolute-p d) (string-prefix-p "~" d)
              (member ".." (split-string d "[/\\\\]")) (string-match-p "[\0\n]" d))
      (error "org-clipper-image-dir must be a relative folder name, got %S" d))
    d))

(defun org-clipper--copy-image (img dir note)
  "Copy spool IMG into DIR.  Return (STATE . PATH), STATE `saved' or `reused'.
NOTE is called with each new file or folder (for rollback)."
  (let* ((name (file-name-nondirectory (org-clipper--str (plist-get img :name))))
         (src (org-clipper--str (plist-get img :file)))
         (to (expand-file-name name dir)))
    (unless (string-match-p "\\`[0-9a-f]\\{16\\}\\.\\(jpg\\|png\\|gif\\|webp\\|avif\\)\\'" name)
      (error "bad image name"))
    (cond ((and (file-exists-p to)
                (equal (file-attribute-size (file-attributes to)) (file-attribute-size (file-attributes src))))
           (cons 'reused to))
          (t (unless (file-directory-p dir)
               (make-directory dir t)
               (set-file-modes dir (logand #o777 (default-file-modes)))
               (funcall note dir))
             (copy-file src to t)
             (set-file-modes to (logand #o666 (default-file-modes)))
             (funcall note to)
             (cons 'saved to)))))

(defun org-clipper--place-images (data key tpl dest interactive)
  "Copy DATA's downloaded :images for template KEY (capture entry TPL).
Return a plist (:links ((URL . LINK)...) :attach (ID DIR) :created LIST
:saved N :reused N :skipped N :reasons LIST)."
  (let* ((imgs (plist-get data :images))
         (file (org-clipper--target-file (nth 3 tpl)))
         (tdir (and file (file-name-directory file)))
         (created nil) links attach (saved 0) (reused 0) (skipped 0) reasons)
    (cl-flet ((skip (why n) (setq skipped (+ skipped n)) (push why reasons)))
      (condition-case err
          (cond
           ((not imgs))
           ((not tdir) (skip "target file unknown" (length imgs)))
           (t
            (let* ((method (org-clipper--image-method key tpl dest interactive))
                   (dir nil) (prefix nil))
              (when (eq method 'attach)
                (require 'org-attach) (require 'org-id)
                (let* ((id (org-id-new))
                       (adir (let ((default-directory tdir))
                               (expand-file-name (org-attach-dir-from-id id)))))
                  (if (org-clipper--in-roots-p adir)
                      (setq dir adir prefix "attachment:" attach (list id adir))
                    (setq method 'directory))))
              (when (eq method 'directory)
                (setq dir (expand-file-name (org-clipper--image-subdir key) tdir)))
              (unless (org-clipper--in-roots-p dir)
                (error "image folder %s is outside the allowed roots" (abbreviate-file-name dir)))
              (let ((seen (make-hash-table :test 'equal)))
                (dolist (img imgs)
                  (let ((url (org-clipper--str (plist-get img :url))))
                    (condition-case e
                        (let* ((name (plist-get img :name))
                               (r (or (gethash name seen)
                                      (let ((r (org-clipper--copy-image img dir (lambda (f) (push f created)))))
                                        (if (eq (car r) 'saved) (cl-incf saved) (cl-incf reused))
                                        (puthash name r seen)))))
                          (push (cons url (if prefix
                                              (concat prefix (file-name-nondirectory (cdr r)))
                                            (concat "file:" (file-relative-name (cdr r) tdir))))
                                links))
                      (error (skip (error-message-string e) 1))))))
              (unless links (setq attach nil)))))
        (error (skip (error-message-string err) (- (length imgs) (length links)))
               (setq links nil attach nil))))
    (list :links (nreverse links) :attach attach :created created
          :saved saved :reused reused :skipped skipped :reasons (nreverse reasons))))

(defun org-clipper--rewrite-image-links (data links)
  "DATA with [[URL]] links in :content and :selection (and :image) made local."
  (let ((data (copy-sequence data)))
    (dolist (field '(:content :selection))
      (let ((s (plist-get data field)))
        (when (stringp s)
          (dolist (l links)
            (setq s (string-replace (concat "[[" (car l) "]") (concat "[[" (cdr l) "]") s)))
          (setq data (plist-put data field s)))))
    (when-let ((l (assoc (plist-get data :image) links)))
      (setq data (plist-put data :image (cdr l))))
    data))

(defun org-clipper--attach-to-entry (attach)
  "Give the just-captured entry the org-attach ID (or DIR) of ATTACH, (ID DIR)."
  (let ((m org-capture-last-stored-marker))
    (when (and attach (markerp m) (marker-buffer m))
      (with-current-buffer (marker-buffer m)
        (org-with-wide-buffer
         (goto-char m)
         (unless (org-before-first-heading-p)
           (org-back-to-heading t)
           (let ((old (org-entry-get nil "ID")))
             (if (and old (not (equal old (car attach))))
                 (org-entry-put nil "DIR" (file-relative-name (cadr attach)
                                                              (file-name-directory (buffer-file-name (buffer-base-buffer)))))
               (org-entry-put nil "ID" (car attach))
               (ignore-errors (org-id-add-location (car attach) (buffer-file-name (buffer-base-buffer))))))))))))

(defun org-clipper--rollback-images (placed)
  (dolist (f (plist-get placed :created))   ; newest first: files, then their folders
    (ignore-errors (if (file-directory-p f) (delete-directory f) (delete-file f)))))

(defun org-clipper--images-result (placed)
  (list :saved (plist-get placed :saved) :reused (plist-get placed :reused)
        :skipped (plist-get placed :skipped) :reasons (vconcat (plist-get placed :reasons))))

;;;; Destinations

(defun org-clipper--roots ()
  (delete-dups (mapcar (lambda (d) (file-name-as-directory (file-truename (expand-file-name d))))
                       (or org-clipper-allowed-roots (list org-directory)))))

(defun org-clipper--safe-path (path kind)
  "Expand PATH (from the extension) and check it is inside an allowed root.
KIND is `file' (must be a .org file) or `directory'.  Signal an error otherwise."
  (let* ((roots (org-clipper--roots))
         (path (org-clipper--str path)))
    (when (or (string-empty-p (string-trim path)) (string-match-p "[\0\n]" path))
      (error "Empty or invalid destination path"))
    (let* ((abs (expand-file-name (substitute-in-file-name path) (car roots)))
           (true (file-truename (if (eq kind 'directory) (file-name-as-directory abs) abs))))
      (unless (seq-some (lambda (r) (or (file-in-directory-p true r)
                                        (equal (file-name-as-directory true) r)))
                        roots)
        (error "Destination %s is outside the allowed roots (org-clipper-allowed-roots)"
               (abbreviate-file-name abs)))
      (when (and (eq kind 'file) (not (string-suffix-p ".org" true)))
        (error "Destination file must be an .org file"))
      (when (and (eq kind 'file) (file-directory-p true))
        (error "Destination %s is a directory" (abbreviate-file-name true)))
      true)))

(defun org-clipper--normalize-destination (d)
  "Turn D, a config list (file PATH . PROPS) or a JSON plist, into a plist."
  (cond ((null d) nil)
        ((and (consp d) (memq (car d) '(file directory)))
         (append (list :type (symbol-name (car d)) :path (nth 1 d)) (nthcdr 2 d)))
        ((and (consp d) (keywordp (car d)))
         (let ((type (org-clipper--str (plist-get d :type))))
           (unless (member type '("template" "file" "directory"))
             (error "Unknown destination type %S" type))
           (unless (equal type "template")
             (list :type type :path (plist-get d :path)
                   :headline (let ((h (string-trim (org-clipper--str (plist-get d :headline)))))
                               (unless (string-empty-p h) (replace-regexp-in-string "\n" " " h)))
                   :datetree (and (plist-get d :datetree) t)
                   :from-extension t))))
        (t (error "Invalid :destination %S" d))))

(defun org-clipper--destination (key data)
  "Effective destination plist for template KEY and clip DATA, or nil."
  (let ((sent (plist-get data :destination)))
    (if (and (consp sent) (plist-get sent :type))
        (org-clipper--normalize-destination sent)
      (org-clipper--normalize-destination (plist-get (org-clipper--template-props key) :destination)))))

(defun org-clipper--slug (s)
  (let* ((s (downcase (org-clipper--str s)))
         (s (replace-regexp-in-string "[^[:alnum:]]+" "-" s))
         (s (string-trim s "-+" "-+")))
    (if (string-empty-p s) "clip" (substring s 0 (min 60 (length s))))))

(defun org-clipper--standalone-file (dir dest)
  (let* ((fmt (or (plist-get dest :filename-format) org-clipper-standalone-filename-format))
         (name (replace-regexp-in-string
                "<slug>" (org-clipper--slug (org-clipper-field :title))
                (format-time-string fmt) t t))
         (name (replace-regexp-in-string "/" "-" name))
         (base (file-name-sans-extension name)) (ext (or (file-name-extension name) "org"))
         (file (expand-file-name name dir)) (n 1))
    (while (file-exists-p file)
      (setq n (1+ n) file (expand-file-name (format "%s-%d.%s" base n ext) dir)))
    file))

(defun org-clipper-standalone-header ()
  "Header of a standalone clip file, built from the current clip."
  (let ((url (org-clipper-field :url)) (tags (org-clipper-field :tags)))
    (concat (if (and org-clipper-standalone-roam-refs (not (string-empty-p url)))
                (format ":PROPERTIES:\n:ROAM_REFS: %s\n:END:\n" url) "")
            "#+title: " (let ((title (org-clipper-field :title)))
                          (if (string-empty-p title) url title)) "\n"
            (if (string-empty-p tags) "" (concat "#+filetags: " tags "\n"))
            "#+date: " (org-clipper-field :date) "\n"
            (if (string-empty-p url) "" (concat "#+source: " url "\n"))
            "\n")))

(defun org-clipper--target (dest)
  "Capture target for destination plist DEST (creating standalone files)."
  (let* ((type (plist-get dest :type))
         (ext (plist-get dest :from-extension))
         (kind (if (equal type "directory") 'directory 'file))
         (path (if ext (org-clipper--safe-path (plist-get dest :path) kind)
                 (expand-file-name (plist-get dest :path)))))
    (pcase type
      ("directory"
       (make-directory path t)
       (let ((file (org-clipper--standalone-file path dest)))
         (with-temp-file file (insert (funcall org-clipper-standalone-header-function)))
         (list 'file file)))
      ("file"
       (unless (file-exists-p (file-name-directory path)) (make-directory (file-name-directory path) t))
       (let ((h (plist-get dest :headline)) (olp (plist-get dest :olp)))
         (cond ((plist-get dest :datetree) (append (list 'file+olp+datetree path) (if h (list h) olp)))
               (h (list 'file+headline path h))
               (olp (append (list 'file+olp path) olp))
               (t (list 'file path))))))))

(defun org-clipper--destination-json (key)
  (let* ((d (org-clipper--normalize-destination (plist-get (org-clipper--template-props key) :destination)))
         (tpl (assoc key org-capture-templates)))
    (if (null d)
        (list :type "template" :path (or (and tpl (org-clipper--target-desc tpl)) ""))
      (list :type (plist-get d :type)
            :path (abbreviate-file-name (expand-file-name (plist-get d :path)))
            :headline (or (plist-get d :headline) (and (plist-get d :olp) (string-join (plist-get d :olp) "/")) "")
            :datetree (if (plist-get d :datetree) t :false)
            :filename_format (if (equal (plist-get d :type) "directory")
                                 (or (plist-get d :filename-format) org-clipper-standalone-filename-format)
                               "")))))

(defun org-clipper--list-destinations ()
  "Org files and directories under the allowed roots, for the popup."
  (let (files dirs (n 0))
    (dolist (root (org-clipper--roots))
      (when (file-directory-p root)
        (push (abbreviate-file-name root) dirs)
        (dolist (f (directory-files-recursively
                    root "" t
                    (lambda (d) (not (string-match-p "/\\.[^/]*\\'\\|/\\(node_modules\\|ltximg\\)\\'" d)))))
          (cond ((file-directory-p f)
                 (unless (string-match-p "/\\." f) (push (abbreviate-file-name (file-name-as-directory f)) dirs)))
                ((and (< n org-clipper-destination-scan-limit)
                      (string-suffix-p ".org" f)
                      (not (string-match-p "/\\.\\|\\.#" f)))
                 (setq n (1+ n)) (push (abbreviate-file-name f) files))))))
    (list :ok t :roots (vconcat (mapcar #'abbreviate-file-name (org-clipper--roots)))
          :files (vconcat (sort (delete-dups files) #'string<))
          :dirs (vconcat (sort (delete-dups dirs) #'string<)))))

(defun org-clipper--complete-template (tpl data)
  "Append Content/Highlights sections to TPL's text when DATA carries them
but the template text never prints them (e.g. \"clip full page\" with a
bookmark template from the keyboard).  Nothing the user asked for is dropped."
  (let ((text (nth 4 tpl)))
    (when (stringp text)
      (let ((has (lambda (re) (string-match-p (concat "(org-clipper[^)]*:" re "\\_>") text)))
            (extra ""))
        (when (and (or (org-clipper--nonempty (plist-get data :content))
                       (org-clipper--nonempty (plist-get data :selection)))
                   (not (funcall has "\\(content\\|body\\|selection\\)")))
          (setq extra (concat extra "\n%(org-clipper :section \"Content\" :body)")))
        (when (and (plist-get data :highlights) (not (funcall has "highlights")))
          (setq extra (concat extra "\n%(org-clipper :section \"Highlights\" :highlights)")))
        (unless (string-empty-p extra)
          (setf (nth 4 tpl) (concat (string-trim-right text) extra)))))
    tpl))

(defun org-clipper--nonempty (s) (and (stringp s) (not (string-blank-p s))))

(defun org-clipper--clip-id (data)
  (let ((id (plist-get data :clip_id)))
    (and (stringp id) (not (string-empty-p id)) (> org-clipper-clip-id-limit 0) id)))

(defun org-clipper--remember-clip (id res)
  (when id
    (push (cons id res) org-clipper--filed-ids)
    (when (> (length org-clipper--filed-ids) org-clipper-clip-id-limit)
      (setq org-clipper--filed-ids (seq-take org-clipper--filed-ids org-clipper-clip-id-limit)))))

(defun org-clipper-capture (data key &optional interactive)
  "File clip DATA (a plist) with capture template KEY.
Non-interactive templates finish immediately.  Return a result plist.
A clip whose :clip_id was filed before (a retry from the browser's offline
queue, or after a lost response) is not filed again: the first result comes
back with :duplicate t."
  (let* ((id (and (not interactive) (org-clipper--clip-id data)))
         (seen (and id (cdr (assoc id org-clipper--filed-ids)))))
    (if seen
        (append (list :ok t :interactive :false :duplicate t
                      :message "Already filed (a retry of a clip that went through)")
                (org-clipper--result-location seen))
      (let ((res (org-clipper--capture data key interactive)))
        (when (and id (eq (plist-get res :ok) t))
          (org-clipper--remember-clip id res))
        res))))

(defun org-clipper--result-location (res)
  (list :file (plist-get res :file) :heading (plist-get res :heading) :line (plist-get res :line)))

(defun org-clipper--capture (data key &optional interactive)
  "Do the work of `org-clipper-capture'."
  (let* ((tpl (copy-tree (org-clipper--template-entry key))))
    ;; the template key decides which template options apply
    (setq data (plist-put (copy-sequence data) :template key))
    (unless interactive (org-clipper--check-no-prompts key tpl))
    ;; template fields: choices and required values are checked here, before
    ;; anything is captured (an interactive clip can still be completed in Emacs)
    (setq data (plist-put data :fields-resolved (org-clipper--field-values key data interactive)))
    (setq org-clipper-last-data data)
    (setq tpl (org-clipper--complete-template tpl data))
    (let ((tpl-text (nth 4 tpl)))
      (when (stringp tpl-text)
        (setq data (plist-put data :_has-content
                              (and (string-match-p "(org-clipper[^)]*:content\\_>" tpl-text) t)))
        (setq data (plist-put data :_has-selection
                              (and (string-match-p "(org-clipper[^)]*:selection\\_>" tpl-text) t)))
        (setq data (plist-put data :_has-body
                              (and (string-match-p "(org-clipper[^)]*:body\\_>" tpl-text) t)))))
    (setq org-clipper-last-data data)
    (let* ((dest (org-clipper--destination key data))
           (_ (when dest
                (setf (nth 3 tpl) (let ((org-clipper-data data)) (org-clipper--target dest)))))
           (placed (and (plist-get data :images)
                        (org-clipper--place-images data key tpl dest interactive))))
      (when placed
        (setq data (org-clipper--rewrite-image-links data (plist-get placed :links)))
        (setq org-clipper-last-data data))
      (condition-case err
          (let ((res (org-clipper--capture-1 data key tpl interactive placed)))
            (if placed (append res (list :images (org-clipper--images-result placed))) res))
        (error (when placed (org-clipper--rollback-images placed))
               (signal (car err) (cdr err)))))))

(defun org-clipper--capture-1 (data key tpl interactive placed)
    (if interactive
        (progn
          (run-at-time 0 nil
                       (lambda ()
                         (let ((org-clipper-data data)
                               (org-capture-templates
                                (cons tpl (assoc-delete-all key (copy-sequence org-capture-templates)))))
                           (when-let ((f (selected-frame))) (ignore-errors (select-frame-set-input-focus f)))
                           (org-capture nil key))))
          (list :ok t :interactive t :message "Opened the capture buffer in Emacs"))
      (org-clipper--refresh-target (org-clipper--target-file (nth 3 tpl)))
      (unless (plist-get (nthcdr 5 tpl) :immediate-finish)
        (setcdr (nthcdr 4 tpl) (append (list :immediate-finish t) (nthcdr 5 tpl))))
      (let ((org-clipper-data data)
            (org-capture-templates (cons tpl (assoc-delete-all key (copy-sequence org-capture-templates)))))
        (save-window-excursion
          (org-clipper--without-prompts
           (org-clipper--without-clipboard
            (condition-case err
                (org-capture nil key)
              (error
               ;; leave no half-done capture buffer behind
               (ignore-errors (when (org-capture-get :capture-buffer t) (org-capture-kill)))
               (signal (car err) (cdr err))))))))
      (when (plist-get placed :attach)
        (condition-case nil (org-clipper--attach-to-entry (plist-get placed :attach))
          (error nil)))
      (let ((loc (org-clipper--stored-location)))
        (org-clipper--save loc)
        (append (list :ok t :interactive :false :message "Clipped") loc))))

(defun org-clipper--dispatch (req)
  (pcase (plist-get req :op)
    ("templates"
     (let ((tpls (org-clipper--templates)))
       (list :ok t :templates tpls
             :default (or org-clipper-default-template (caar org-clipper-templates) :null)
             :hint (if (zerop (length tpls))
                       "No templates exposed: call (org-clipper-use-example-templates) or org-clipper-add-template in config.el"
                     "")
             :colors (vconcat org-clipper-colors)
             :color_labels (or (cl-loop for (c . l) in org-clipper-color-labels
                                          append (list (intern (concat ":" c)) l))
                                 (make-hash-table))
             :emacs emacs-version :org (org-version))))
    ("destinations" (org-clipper--list-destinations))
    ("tags"
     (list :ok t
           :tags (org-clipper--suggest-tags)
           :agenda (if org-clipper-suggest-agenda-tags t :false)
           :limit org-clipper-suggest-tags-limit))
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
               (if (equal (plist-get req :op) "clip")
                   (org-clipper--dispatch req)
                 (org-clipper--without-prompts (org-clipper--dispatch req))))
           (error (list :ok :false :error (error-message-string err))))))
    (let ((coding-system-for-write 'utf-8))
      (with-temp-file response-file
        (insert (json-serialize resp))))
    (plist-get resp :ok)))

;;;; hl: links (inline highlights)

;; Clips sent with "Highlight marks: Org" contain [[hl:COLOR][text]] links.
;; org-reader.el defines the link type (and paints the colours); without it
;; the links still get a face and never try to open anything.
(defface org-clipper-hl-link '((t :inherit highlight))
  "Face of hl: links when org-reader.el is not loaded.")

(defun org-clipper--register-hl-link ()
  (unless (assoc "hl" org-link-parameters)
    (org-link-set-parameters
     "hl" :face 'org-clipper-hl-link
     :follow (lambda (_path &optional _arg) (message "Highlight (install org-reader.el for colours)"))
     :export (lambda (_path desc _backend &optional _info) desc))))

(with-eval-after-load 'ol (org-clipper--register-hl-link))
(org-clipper--register-hl-link)

(provide 'org-clipper)
;;; org-clipper.el ends here
