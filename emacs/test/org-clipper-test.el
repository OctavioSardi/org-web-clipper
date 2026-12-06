;;; org-clipper-test.el --- ERT tests for org-clipper  -*- lexical-binding: t; -*-
(require 'ert)
(require 'json)
(require 'org-clipper)

(defvar org-clipper-test--dir nil)

(defun org-clipper-test--req (dir obj)
  (let ((req (expand-file-name "req.json" dir))
        (resp (expand-file-name "resp.json" dir)))
    (with-temp-file req (insert (json-serialize obj)))
    (org-clipper-server-call req resp)
    (with-temp-buffer (insert-file-contents resp)
                      (json-parse-buffer :object-type 'plist :array-type 'list
                                         :null-object nil :false-object nil))))

(defmacro org-clipper-test--with-env (&rest body)
  `(let* ((dir (make-temp-file "org-clipper-test" t))
          (org-directory dir)
          (org-capture-templates nil)
          (org-clipper-templates nil)
          (org-clipper-default-template nil))
     (unwind-protect (progn (org-clipper-use-example-templates) ,@body)
       (dolist (b (buffer-list))
         (when (and (buffer-file-name b) (string-prefix-p dir (buffer-file-name b)))
           (with-current-buffer b (set-buffer-modified-p nil)) (kill-buffer b)))
       (delete-directory dir t))))

(defconst org-clipper-test--data
  '(:url "https://example.com/post" :title "A [test] post" :author "Ada" :site "Example"
    :published "2026-01-02" :description "Desc" :note "My note %^{evil} and %? and %\\1"
    :tags ["emacs" "web"] :mode "article"
    :content "* Heading\nBody text.\n** Sub\nMore.\n#+begin_example\n,* TODO not a heading %?\n#+end_example"
    :selection "" :highlights [(:id "h1" :text "Body text." :org "Body text." :color "green"
                                :note "Why it matters" :link "https://example.com/post#:~:text=Body%20text.")
                               (:id "h2" :text "More." :org "More." :color "yellow" :note "" :link "")]))

(ert-deftest org-clipper-test-shift ()
  (should (equal (org-clipper-shift-headings "* A\n** B\ntext" 3) "*** A\n**** B\ntext"))
  (should (equal (org-clipper-shift-headings "no headings" 3) "no headings")))

(ert-deftest org-clipper-test-protect ()
  (should (equal (org-clipper--protect "a %^{x} %? %\\1 %U b")
                 (concat "a %" org-clipper--guard "^{x} %" org-clipper--guard "? %"
                         org-clipper--guard "\\1 %U b"))))

(ert-deftest org-clipper-test-fields ()
  (let ((org-clipper-data org-clipper-test--data))
    (should (equal (org-clipper-field :tags "clip") ":clip:emacs:web:reader:"))
    (should (equal (org-clipper-field :link) "[[https://example.com/post][A  test  post]]"))
    (should (string-match-p "^\\*\\*\\* Heading" (org-clipper-field :content 3)))
    (should (string-match-p "- Note :: Why it matters" (org-clipper-field :highlights)))
    (should (string-match-p "- Color :: green" (org-clipper-field :highlights)))
    (should (equal (org-clipper-field :annotations) "- /Body text./ :: Why it matters"))
    (should (equal (org-clipper-field :section "X" :selection) ""))
    (should (string-match-p ":URL: https://example.com/post" (org-clipper-field :properties)))))

(ert-deftest org-clipper-test-templates-op ()
  (org-clipper-test--with-env
   (let ((r (org-clipper-test--req dir '(:op "templates"))))
     (should (eq (plist-get r :ok) t))
     (should (equal (mapcar (lambda (x) (plist-get x :key)) (plist-get r :templates))
                    '("wa" "wb" "wk" "wn" "wr" "ww")))
     (should (equal (plist-get r :default) "wa")))))

(defun org-clipper-test--builtin-flags (r)
  "Alist of (KEY . BUILTIN) from templates response R; BUILTIN is `absent' when missing."
  (mapcar (lambda (x) (cons (plist-get x :key)
                            (if (plist-member x :builtin) (plist-get x :builtin) 'absent)))
          (plist-get r :templates)))

(ert-deftest org-clipper-test-example-templates-are-builtin ()
  (org-clipper-test--with-env
   (should (equal (org-clipper-test--builtin-flags (org-clipper-test--req dir '(:op "templates")))
                  '(("wa" . t) ("wb" . t) ("wk" . t) ("wn" . t) ("wr" . t) ("ww" . t))))))

(ert-deftest org-clipper-test-user-templates-are-not-builtin ()
  (org-clipper-test--with-env
   (org-clipper-add-template "wz" "Mine" `(entry (file ,(expand-file-name "mine.org" dir)) "* %(org-clipper :title)"))
   (org-clipper-add-template "wa" "My article" `(entry (file ,(expand-file-name "mine.org" dir)) "* %(org-clipper :title)"))
   (let ((flags (org-clipper-test--builtin-flags (org-clipper-test--req dir '(:op "templates")))))
     (should (equal (assoc "wz" flags) '("wz")))   ; JSON false parses to nil
     (should (equal (assoc "wa" flags) '("wa")))
     (should (equal (assoc "wb" flags) '("wb" . t))))
   (let ((r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,org-clipper-test--data))))
     (should (eq (plist-get r :ok) t))
     (should (file-exists-p (expand-file-name "mine.org" dir))))))

;;;; Starter templates as user-owned Elisp

(defmacro org-clipper-test--with-clean-env (setup &rest body)
  "Run BODY in a fresh env (DIR bound) after calling SETUP with no templates defined."
  `(let* ((dir (make-temp-file "org-clipper-test" t))
          (org-directory dir)
          (org-capture-templates nil)
          (org-clipper-templates nil)
          (org-clipper-default-template nil))
     (unwind-protect (progn (funcall ,setup) ,@body)
       (dolist (b (buffer-list))
         (when (and (buffer-file-name b) (string-prefix-p dir (buffer-file-name b)))
           (with-current-buffer b (set-buffer-modified-p nil)) (kill-buffer b)))
       (delete-directory dir t))))

(defun org-clipper-test--eval-string (code)
  "Evaluate every form in the string CODE, as loading a config file would."
  (with-temp-buffer
    (insert code)
    (goto-char (point-min))
    (condition-case nil
        (while t (eval (read (current-buffer)) t))
      (end-of-file nil))))

(defun org-clipper-test--templates-sans-builtin (r dir)
  "Templates of response R without :builtin, printed with the temp DIR replaced."
  (let* ((s (prin1-to-string (mapcar (lambda (x) (org-plist-delete (copy-sequence x) :builtin))
                                     (plist-get r :templates))))
         (s (replace-regexp-in-string
             (regexp-quote (abbreviate-file-name (file-name-as-directory dir))) "DIR/" s t t)))
    (replace-regexp-in-string
     (regexp-quote (file-name-as-directory dir)) "DIR/" s t t)))

(ert-deftest org-clipper-test-example-elisp-registers-user-templates ()
  (let* ((code (org-clipper-example-templates-elisp))
         (builtin nil) (builtin-meta nil) (mine nil) (mine-meta nil))
    (org-clipper-test--with-clean-env #'org-clipper-use-example-templates
      (setq builtin (org-clipper-test--req dir '(:op "templates"))
            builtin-meta (org-clipper-test--templates-sans-builtin builtin dir)))
    (org-clipper-test--with-clean-env (lambda () (org-clipper-test--eval-string code))
      (setq mine (org-clipper-test--req dir '(:op "templates"))
            mine-meta (org-clipper-test--templates-sans-builtin mine dir)))
    (should-not (string-match-p ":builtin" code))
    (should (equal (org-clipper-test--builtin-flags mine)
                   '(("wa") ("wb") ("wk") ("wn") ("wr") ("ww"))))
    (should (equal (plist-get mine :default) "wa"))
    (should (equal (plist-get builtin :default) "wa"))
    (should (string-match-p "DIR/clips.org" builtin-meta))
    (should (equal mine-meta builtin-meta))))

(defun org-clipper-test--clip-snapshot (dir)
  "Clip the test data with every non-interactive starter; return the filed files, DIR-relative."
  (dolist (key '("wa" "wb" "wk" "wn" "wr"))
    (should (eq t (plist-get (org-clipper-test--req
                              dir `(:op "clip" :template ,key :data ,org-clipper-test--data))
                             :ok))))
  (save-some-buffers t)
  (mapcar (lambda (f) (cons (file-relative-name f dir) (org-clipper-test--read f)))
          (sort (seq-remove (lambda (f) (string-match-p "/\\(req\\|resp\\)\\.json\\'" f))
                            (directory-files-recursively dir ""))
                #'string<)))

(defun org-clipper-test--capture-entries (dir)
  (replace-regexp-in-string (regexp-quote (file-name-as-directory dir)) "DIR/"
                            (prin1-to-string org-capture-templates) t t))

(ert-deftest org-clipper-test-example-elisp-clips-like-builtins ()
  (let ((code (org-clipper-example-templates-elisp))
        builtin-files builtin-capture mine-files mine-capture)
    (org-clipper-test--with-clean-env #'org-clipper-use-example-templates
      (setq builtin-capture (org-clipper-test--capture-entries dir)
            builtin-files (org-clipper-test--clip-snapshot dir)))
    (org-clipper-test--with-clean-env (lambda () (org-clipper-test--eval-string code))
      (setq mine-capture (org-clipper-test--capture-entries dir)
            mine-files (org-clipper-test--clip-snapshot dir)))
    (should (equal (mapcar #'car builtin-files)
                   (list "clips.org" (car (nth 1 builtin-files)) "reading.org")))
    (should (string-prefix-p "clips/" (car (nth 1 builtin-files))))
    (should (equal mine-files builtin-files))
    ;; ww is interactive (opens a capture buffer), so compare its capture entry too
    (should (string-match-p "\"ww\" \"Worldbuilding reference\"" mine-capture))
    (should (equal mine-capture builtin-capture))))

(ert-deftest org-clipper-test-insert-example-templates-at-point ()
  (with-temp-buffer
    (insert ";; before\n;; after\n")
    (goto-char (point-min)) (forward-line 1)
    (call-interactively #'org-clipper-insert-example-templates)
    (should (equal (buffer-string)
                   (concat ";; before\n" (org-clipper-example-templates-elisp) ";; after\n")))
    (should (looking-at-p ";; after"))))

(ert-deftest org-clipper-test-example-elisp-preserves-existing-default ()
  (let ((code (org-clipper-example-templates-elisp)))
    (org-clipper-test--with-clean-env
     (lambda ()
       (setq org-clipper-default-template "mj")
       (org-clipper-test--eval-string code))
     (let ((r (org-clipper-test--req dir '(:op "templates"))))
       (should (equal (plist-get r :default) "mj"))))))

(ert-deftest org-clipper-test-clip-article ()
  (org-clipper-test--with-env
   (let* ((r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,org-clipper-test--data)))
          (text (with-temp-buffer (insert-file-contents (expand-file-name "clips.org" dir))
                                  (buffer-string))))
     (should (eq (plist-get r :ok) t))
     (should (equal (plist-get r :heading) "A [test] post"))
     (should (string-match-p "^\\*\\*\\*\\* A \\[test\\] post +:clip:emacs:web:" text))
     (should (string-match-p "^\\*\\*\\*\\*\\* Highlights" text))
     (should (string-match-p "^\\*\\*\\*\\*\\*\\* Heading" text))
     (should (string-match-p (regexp-quote "My note %^{evil} and %? and %\\1") text))
     (should-not (string-match-p "\u200b" text))
     (should-not (string-match-p "\n\n\n" text)))))

(ert-deftest org-clipper-test-clip-bookmark-and-reading ()
  (org-clipper-test--with-env
   (should (eq t (plist-get (org-clipper-test--req dir `(:op "clip" :template "wb" :data ,org-clipper-test--data)) :ok)))
   (should (eq t (plist-get (org-clipper-test--req dir `(:op "clip" :template "wr" :data ,org-clipper-test--data)) :ok)))
   (let ((clips (with-temp-buffer (insert-file-contents (expand-file-name "clips.org" dir)) (buffer-string)))
         (reading (with-temp-buffer (insert-file-contents (expand-file-name "reading.org" dir)) (buffer-string))))
     (should (string-match-p "^\\*\\* \\[\\[https://example.com/post\\]\\[A  test  post\\]\\]" clips))
     (should (string-match-p "^\\*\\*\\* Annotations\n- /Body text./ :: Why it matters" reading)))))

(ert-deftest org-clipper-test-unexposed ()
  (org-clipper-test--with-env
   (let ((r (org-clipper-test--req dir '(:op "clip" :template "zz" :data (:title "x")))))
     (should-not (plist-get r :ok))
     (should (string-match-p "not exposed" (plist-get r :error))))))

(ert-deftest org-clipper-test-templates-options ()
  (org-clipper-test--with-env
   (let* ((org-clipper-color-labels '(("green" . "idea")))
          (r (org-clipper-test--req dir '(:op "templates")))
          (tpl (lambda (k) (seq-find (lambda (x) (equal (plist-get x :key) k)) (plist-get r :templates)))))
     (should (equal (plist-get (plist-get (funcall tpl "wa") :options) :include_content) "full"))
     (should (equal (plist-get (plist-get (funcall tpl "wb") :options) :include_content) "none"))
     (should (null (plist-get (plist-get (funcall tpl "wb") :options) :include_highlights)))
     (should (equal (plist-get (plist-get (funcall tpl "wk") :options) :include_content) "full"))
     (should (equal (plist-get (plist-get (funcall tpl "wr") :options) :highlight_style) "subheading"))
     (should (eq (plist-get (plist-get (funcall tpl "wr") :options) :color_as_tags) t))
     (should (equal (plist-get (plist-get (funcall tpl "wr") :options) :tags) '("reading")))
     (should (member "wikipedia.org" (plist-get (funcall tpl "wr") :sites)))
     (should (equal (plist-get (plist-get r :color_labels) :green) "idea"))
     (should (member "aqua" (plist-get r :colors))))))

(ert-deftest org-clipper-test-option-overrides ()
  (let* ((org-clipper-templates '(("t1" "T" :highlight-style subheading :color-as-tags t :tags ("tpl"))))
         (org-clipper-color-labels '(("green" . "big idea")))
         (org-clipper-data (append '(:template "t1") org-clipper-test--data)))
    ;; template defaults (no :options sent, e.g. curl)
    (should (equal (org-clipper-field :tags) ":tpl:emacs:web:big_idea:yellow:reader:"))
    (should (string-match-p "^\\*\\* Body text\\. :big_idea:$" (org-clipper-field :highlights)))
    (should (string-match-p "^\\*\\*\\* More\\. :yellow:$" (org-clipper-field :section "H" :highlights)))
    (should (string-match-p "- Color :: big idea" (org-clipper-field :highlights))))
  (let* ((org-clipper-templates '(("t1" "T" :highlight-style subheading :color-as-tags t :tags ("tpl"))))
         (org-clipper-data (append '(:template "t1"
                                     :options (:include_content "none" :include_colors nil
                                               :color_as_tags nil :highlight_style "list"
                                               :include_highlights t))
                                   org-clipper-test--data)))
    ;; popup overrides win; template tags are not re-added (popup already merged them)
    (should (equal (org-clipper-field :tags) ":emacs:web:"))
    (should (equal (org-clipper-field :content) ""))
    (should (equal (org-clipper-field :body) ""))
    (should (equal (org-clipper-field :highlights) "- Body text.\n  - Why it matters\n- More."))
    (should-not (string-match-p "Color" (org-clipper-field :highlights))))
  (let* ((org-clipper-templates '(("t1" "T")))
         (org-clipper-data (append '(:template "t1" :options (:include_highlights nil))
                                   org-clipper-test--data)))
    (should (equal (org-clipper-field :section "Highlights" :highlights) ""))))

(ert-deftest org-clipper-test-clip-subheading-style ()
  (org-clipper-test--with-env
   (should (eq t (plist-get (org-clipper-test--req
                             dir `(:op "clip" :template "wr"
                                   :data ,(append '(:options (:include_highlights t :include_colors t
                                                              :color_as_tags t :highlight_style "subheading"
                                                              :include_content "none"))
                                                  org-clipper-test--data)))
                            :ok)))
   (let ((reading (with-temp-buffer (insert-file-contents (expand-file-name "reading.org" dir)) (buffer-string))))
     (should (string-match-p "^\\*\\* A \\[test\\] post +:emacs:web:green:yellow:$" reading))
     (should (string-match-p "^\\*\\*\\* Highlights\n\\*\\*\\*\\* Body text\\. +:green:" reading))
     (should (string-match-p "^\\*\\*\\*\\* More\\. +:yellow:" reading)))))

(defun org-clipper-test--read (f)
  (with-temp-buffer (insert-file-contents f) (buffer-string)))

(ert-deftest org-clipper-test-destination-standalone ()
  (org-clipper-test--with-env
   (let ((r (org-clipper-test--req
             dir `(:op "clip" :template "wa"
                   :data ,(append `(:destination (:type "directory" :path "clips/"))
                                  org-clipper-test--data)))))
     (should (eq (plist-get r :ok) t))
     (let* ((files (directory-files (expand-file-name "clips" dir) t "\\.org\\'"))
            (text (org-clipper-test--read (car files))))
       (should (= 1 (length files)))
       (should (string-match-p "-a-test-post\\.org\\'" (car files)))
       (should (string-match-p "\\`:PROPERTIES:\n:ROAM_REFS: https://example.com/post\n:END:\n#\\+title: A \\[test\\] post\n#\\+filetags: :clip:emacs:web:reader:\n" text))
       (should (string-match-p "^\\* A \\[test\\] post" text))
       (should (string-match-p "^\\*\\* Content" text)))
     ;; second clip with the same title gets a new file
     (org-clipper-test--req dir `(:op "clip" :template "wa"
                                  :data ,(append `(:destination (:type "directory" :path "clips"))
                                                 org-clipper-test--data)))
     (should (= 2 (length (directory-files (expand-file-name "clips" dir) nil "\\.org\\'")))))))

(ert-deftest org-clipper-test-destination-file-headline ()
  (org-clipper-test--with-env
   (should (eq t (plist-get (org-clipper-test--req
                             dir `(:op "clip" :template "wb"
                                   :data ,(append `(:destination (:type "file" :path "notes/emacs.org"
                                                                  :headline "Links"))
                                                  org-clipper-test--data)))
                            :ok)))
   (let ((text (org-clipper-test--read (expand-file-name "notes/emacs.org" dir))))
     (should (string-match-p "^\\* Links\n\\*\\* \\[\\[https://example.com/post\\]" text)))))

(ert-deftest org-clipper-test-destination-template-plist ()
  (org-clipper-test--with-env
   (org-clipper-add-template "wz" "Standalone"
                             '(entry (file "unused.org") "* %(org-clipper :title)\n%(org-clipper :body)")
                             :destination `(directory ,(expand-file-name "arts" dir)
                                                      :filename-format "x-<slug>.org"))
   (let* ((r (org-clipper-test--req dir '(:op "templates")))
          (wz (seq-find (lambda (x) (equal (plist-get x :key) "wz")) (plist-get r :templates))))
     (should (equal (plist-get (plist-get wz :destination) :type) "directory"))
     (should (equal (plist-get (plist-get wz :destination) :filename_format) "x-<slug>.org")))
   (org-clipper-test--req dir `(:op "clip" :template "wz" :data ,org-clipper-test--data))
   (should (file-exists-p (expand-file-name "arts/x-a-test-post.org" dir)))))

(ert-deftest org-clipper-test-destination-traversal ()
  (org-clipper-test--with-env
   (dolist (bad '((:type "file" :path "../evil.org")
                  (:type "file" :path "/etc/passwd.org")
                  (:type "file" :path "~/../../tmp/x.org")
                  (:type "directory" :path "../")
                  (:type "file" :path "notes.txt")
                  (:type "bogus" :path "x.org")))
     (let ((r (org-clipper-test--req dir `(:op "clip" :template "wa"
                                          :data ,(append `(:destination ,bad) org-clipper-test--data)))))
       (should-not (plist-get r :ok))))
   (should-not (file-exists-p (expand-file-name "../evil.org" dir)))
   ;; symlink escaping the root is refused too
   (let ((outside (make-temp-file "org-clipper-out" t)))
     (unwind-protect
         (progn
           (make-symbolic-link outside (expand-file-name "link" dir))
           (should-not (plist-get (org-clipper-test--req
                                   dir `(:op "clip" :template "wa"
                                         :data ,(append '(:destination (:type "file" :path "link/x.org"))
                                                        org-clipper-test--data)))
                                  :ok))
           (should-not (directory-files outside nil "\\.org\\'")))
       (delete-directory outside t)))))

(ert-deftest org-clipper-test-destinations-op ()
  (org-clipper-test--with-env
   (make-directory (expand-file-name "sub" dir))
   (with-temp-file (expand-file-name "sub/a.org" dir) (insert "* a\n"))
   (with-temp-file (expand-file-name "b.org" dir) (insert "* b\n"))
   (make-directory (expand-file-name ".git" dir))
   (with-temp-file (expand-file-name ".git/c.org" dir) (insert "x"))
   (let* ((r (org-clipper-test--req dir '(:op "destinations")))
          (files (plist-get r :files)))
     (should (seq-find (lambda (f) (string-suffix-p "/sub/a.org" f)) files))
     (should (seq-find (lambda (f) (string-suffix-p "/b.org" f)) files))
     (should-not (seq-find (lambda (f) (string-match-p "/\\.git/" f)) files))
     (should (seq-find (lambda (d) (string-suffix-p "/sub/" d)) (plist-get r :dirs))))))

;;;; v0.3: never block on a prompt

(defun org-clipper-test--touch-later (file text)
  "Rewrite FILE on disk behind Emacs's back with a newer mtime."
  (with-temp-file file (insert text))
  (set-file-times file (time-add (current-time) 5)))

(ert-deftest org-clipper-test-stale-buffer-is-reverted ()
  (org-clipper-test--with-env
   (let* ((clips (expand-file-name "clips.org" dir)))
     (with-temp-file clips (insert "* Bookmarks\n"))
     (find-file-noselect clips)
     (org-clipper-test--touch-later clips "* Bookmarks\n** synced from my laptop\n")
     (let ((r (org-clipper-test--req dir `(:op "clip" :template "wb" :data ,org-clipper-test--data))))
       (should (eq (plist-get r :ok) t)))
     (let ((text (org-clipper-test--read clips)))
       (should (string-match-p "synced from my laptop" text))
       (should (string-match-p "A  test  post" text))))))

(ert-deftest org-clipper-test-modified-and-stale-buffer-errors-fast ()
  (org-clipper-test--with-env
   (let* ((clips (expand-file-name "clips.org" dir)))
     (with-temp-file clips (insert "* Bookmarks\n"))
     (with-current-buffer (find-file-noselect clips) (goto-char (point-max)) (insert "unsaved\n"))
     (org-clipper-test--touch-later clips "* Bookmarks\n** other\n")
     (let ((r (org-clipper-test--req dir `(:op "clip" :template "wb" :data ,org-clipper-test--data))))
       (should-not (plist-get r :ok))
       (should (string-match-p "unsaved edits in Emacs and also changed on disk" (plist-get r :error)))))))

(ert-deftest org-clipper-test-prompting-template-errors-instead-of-blocking ()
  (org-clipper-test--with-env
   (org-clipper-add-template "wq" "Asks" `(entry (file ,(expand-file-name "q.org" dir)) "* %^{Why} %(org-clipper :title)"))
   (let ((r (org-clipper-test--req dir `(:op "clip" :template "wq" :data ,org-clipper-test--data))))
     (should-not (plist-get r :ok))
     (should (string-match-p "asks a question in Emacs" (plist-get r :error))))
   ;; nothing left half-done: a normal clip still works afterwards
   (should (eq t (plist-get (org-clipper-test--req dir `(:op "clip" :template "wb" :data ,org-clipper-test--data)) :ok)))
   (should-not (seq-find (lambda (b) (string-prefix-p "CAPTURE-" (buffer-name b))) (buffer-list)))))

(ert-deftest org-clipper-test-forced-content-is-not-dropped ()
  (org-clipper-test--with-env
   ;; the bookmark template prints no content and no highlights; a keyboard
   ;; "clip full page" / "highlights only" with it must still file them
   (let* ((data (append (list :options (list :include_highlights t) :content "Body text of the page" :highlights
                              (vector (list :text "a highlight" :org "a highlight" :color "yellow")))
                        org-clipper-test--data))
          (r (org-clipper-test--req dir `(:op "clip" :template "wb" :data ,data))))
     (should (eq (plist-get r :ok) t))
     (let ((text (org-clipper-test--read (expand-file-name "clips.org" dir))))
       (should (string-match-p "Body text of the page" text))
       (should (string-match-p "a highlight" text))))
   ;; templates that print them already are left alone
   (should (equal (nth 4 (org-clipper--complete-template (list "k" "d" 'entry '(file "x") "* %(org-clipper :body)") '(:content "x")))
                  "* %(org-clipper :body)"))))

(ert-deftest org-clipper-test-reader-tag ()
  ;; auto: on for full-page clips only; explicit t / nil; popup override
  (let ((org-clipper-templates '(("t1" "T") ("t2" "T" :mode bookmark) ("t3" "T" :mode bookmark :reader-tag t)
                                 ("t4" "T" :reader-tag nil))))
    (dolist (c '(("t1" nil t) ("t2" nil nil) ("t3" nil t) ("t4" nil nil)
                 ("t1" (:reader_tag :false) nil) ("t2" (:reader_tag t) t)))
      (let ((org-clipper-data (append (list :template (nth 0 c))
                                      (and (nth 1 c) (list :options (nth 1 c)))
                                      '(:tags ["x"]))))
        (should (eq (and (string-match-p ":reader:" (org-clipper-field :tags)) t) (nth 2 c))))))
  ;; a defaults plist customized before 0.4 (no :reader-tag) still means auto
  (let ((org-clipper-template-defaults '(:include-content auto :include-highlights t))
        (org-clipper-templates '(("t1" "T"))) (org-clipper-data '(:template "t1")))
    (should (equal (org-clipper-field :tags) ":reader:")))
  (let ((org-clipper-reader-tag "read"))
    (let ((org-clipper-templates '(("t1" "T"))) (org-clipper-data '(:template "t1")))
      (should (equal (org-clipper-field :tags) ":read:"))))
  (org-clipper-test--with-env
   (let* ((r (org-clipper-test--req dir '(:op "templates")))
          (opt (lambda (k) (plist-get (plist-get (seq-find (lambda (x) (equal (plist-get x :key) k))
                                                           (plist-get r :templates)) :options)
                                      :reader_tag))))
     (should (eq (funcall opt "wa") t))
     (should (eq (funcall opt "wn") t))
     (should (null (funcall opt "wk")))
     (should (null (funcall opt "wb"))))))

(ert-deftest org-clipper-test-color-label-full ()
  (let ((org-clipper-color-labels '(("green" . "idea"))))
    (should (equal (org-clipper--color-label-full "green") "idea (green)"))
    (should (equal (org-clipper--color-label-full "blue") "blue"))
    (should (equal (org-clipper--color-label-full "pink") "purple"))))

(ert-deftest org-clipper-test-hl-link-fallback ()
  (should (assoc "hl" org-link-parameters))
  (with-temp-buffer
    (org-mode)
    (insert "A [[hl:green][marked]] word")
    (goto-char 5)
    (should (equal (org-element-property :type (org-element-context)) "hl"))))

;;;; 0.5: clip ids (offline queue retries, lost responses)

(defun org-clipper-test--count (re file)
  (with-temp-buffer (insert-file-contents file)
                    (let ((n 0)) (while (re-search-forward re nil t) (cl-incf n)) n)))

(ert-deftest org-clipper-test-clip-id-files-once ()
  (org-clipper-test--with-env
   (let* ((org-clipper--filed-ids nil)
          (data (plist-put (copy-sequence org-clipper-test--data) :clip_id "0b6f3a52-7c3e-4d1c-9a41-5e8a1f0c2b77"))
          (file (expand-file-name "clips.org" dir))
          (first (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,data)))
          (again (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,data))))
     (should (eq (plist-get first :ok) t))
     (should-not (plist-get first :duplicate))
     (should (eq (plist-get again :ok) t))
     (should (eq (plist-get again :duplicate) t))
     (should (equal (plist-get again :heading) (plist-get first :heading)))
     (should (equal (plist-get again :file) (plist-get first :file)))
     (should (equal (plist-get again :line) (plist-get first :line)))
     (should (= 1 (org-clipper-test--count "A \\[test\\] post" file))))))

(ert-deftest org-clipper-test-clip-id-new-id-or-no-id-files-again ()
  (org-clipper-test--with-env
   (let* ((org-clipper--filed-ids nil)
          (file (expand-file-name "clips.org" dir))
          (with-id (lambda (id) (plist-put (copy-sequence org-clipper-test--data) :clip_id id))))
     (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,(funcall with-id "aaaaaaaa-1")))
     (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,(funcall with-id "bbbbbbbb-2")))
     (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,org-clipper-test--data))
     (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,org-clipper-test--data))
     (should (= 4 (org-clipper-test--count "A \\[test\\] post" file))))))

(ert-deftest org-clipper-test-clip-id-failed-clip-is-not-remembered ()
  (org-clipper-test--with-env
   (let* ((org-clipper--filed-ids nil)
          (data (plist-put (copy-sequence org-clipper-test--data) :clip_id "cccccccc-3"))
          (r (org-clipper-test--req dir `(:op "clip" :template "zz" :data ,data))))
     (should-not (plist-get r :ok))
     (should-not org-clipper--filed-ids)
     ;; the same id with a template that works is filed
     (let ((ok (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,data))))
       (should (eq (plist-get ok :ok) t))
       (should-not (plist-get ok :duplicate))))))

(ert-deftest org-clipper-test-clip-id-ring-is-bounded-and-can-be-off ()
  (org-clipper-test--with-env
   (let ((org-clipper--filed-ids nil) (org-clipper-clip-id-limit 2)
         (mk (lambda (id) (plist-put (copy-sequence org-clipper-test--data) :clip_id id))))
     (dolist (id '("dddddddd-1" "dddddddd-2" "dddddddd-3"))
       (org-clipper-test--req dir `(:op "clip" :template "wb" :data ,(funcall mk id))))
     (should (equal (mapcar #'car org-clipper--filed-ids) '("dddddddd-3" "dddddddd-2")))
     (let ((org-clipper-clip-id-limit 0) (org-clipper--filed-ids nil)
           (data (funcall mk "eeeeeeee-1")))
       (org-clipper-test--req dir `(:op "clip" :template "wb" :data ,data))
       (should-not org-clipper--filed-ids)
       (should-not (plist-get (org-clipper-test--req dir `(:op "clip" :template "wb" :data ,data)) :duplicate))))))

(ert-deftest org-clipper-test-clip-id-field ()
  (let ((org-clipper-data '(:clip_id "0b6f3a52-7c3e")))
    (should (equal (org-clipper-field :clip-id) "0b6f3a52-7c3e")))
  (let ((org-clipper-data '(:title "x")))
    (should (equal (org-clipper-field :clip-id) ""))))

(ert-deftest org-clipper-test-tags-merge-order ()
  "Ad-hoc extras, then clip tags, then colour tags, then the reader tag.
Template :tags are not re-added when :options was sent (the popup already merged them)."
  (let* ((org-clipper-templates '(("t1" "T" :color-as-tags t :tags ("tpl") :reader-tag t)))
         (org-clipper-color-labels '(("green" . "idea")))
         (org-clipper-reader-tag "reader")
         (org-clipper-data (append '(:template "t1" :tags ["adhoc" "tpl"]
                                     :options (:include_highlights t :color_as_tags t :reader_tag t
                                               :include_colors t :include_content "none"))
                                   org-clipper-test--data)))
    (should (equal (org-clipper-field :tags "extra") ":extra:adhoc:tpl:idea:yellow:reader:"))))

(ert-deftest org-clipper-test-tags-heading-and-filetags ()
  (org-clipper-test--with-env
   (let* ((data (append '(:tags ["mine" "emacs"]) org-clipper-test--data))
          (r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,data)))
          (text (org-clipper-test--read (expand-file-name "clips.org" dir))))
     (should (eq (plist-get r :ok) t))
     (should (string-match-p "^\\*\\*\\*\\* A \\[test\\] post +:clip:mine:emacs:reader:" text)))
   (let* ((data (append '(:tags ["mine" "emacs"]
                          :destination (:type "directory" :path "clips/"))
                        org-clipper-test--data))
          (r (org-clipper-test--req dir `(:op "clip" :template "wn" :data ,data)))
          (files (directory-files (expand-file-name "clips" dir) t "\\.org\\'"))
          (text (org-clipper-test--read (car files))))
     (should (eq (plist-get r :ok) t))
     (should (string-match-p "^#\\+filetags: :article:mine:emacs:reader:" text))
     ;; the file's first heading does not repeat the file tags as heading tags
     (should-not (string-match-p "^\\* A \\[test\\] post +:" text)))))

(ert-deftest org-clipper-test-suggest-tags ()
  (let* ((dir (make-temp-file "org-clipper-tags" t))
         (agenda (expand-file-name "agenda.org" dir))
         (org-tag-alist '(("work") ("personal" . ?p) :startgroup ("@home" . ?h) :endgroup))
         (org-tag-persistent-alist '(("inbox")))
         (org-clipper-suggest-agenda-tags t)
         (org-clipper-suggest-tags-limit 500)
         (org-agenda-files (list agenda)))
    (unwind-protect
        (progn
          (with-temp-file agenda
            (insert "#+filetags: :project:\n* A heading :alpha:work:\n** Nested :beta:\n"))
          (let ((tags (append (org-clipper--suggest-tags) nil)))
            (should (equal tags '("@home" "alpha" "beta" "inbox" "personal" "project" "work"))))
          (let* ((org-clipper-suggest-agenda-tags nil)
                 (tags (append (org-clipper--suggest-tags) nil)))
            (should (equal tags '("@home" "inbox" "personal" "work")))
            (should-not (member "alpha" tags)))
          (let* ((org-clipper-suggest-tags-limit 2)
                 (tags (append (org-clipper--suggest-tags) nil)))
            (should (= 2 (length tags)))
            (should (equal tags (sort (copy-sequence tags) #'string<))))
          (let ((r (org-clipper-test--req dir '(:op "tags"))))
            (should (eq (plist-get r :ok) t))
            (should (member "inbox" (plist-get r :tags)))
            (should (member "alpha" (plist-get r :tags)))
            (should (eq (plist-get r :agenda) t))))
      (delete-directory dir t))))

;;;; Template fields (0.6.0)

(defconst org-clipper-test--fields
  '(("status" "Status" :choices ("to-read" "reading" "done") :default "to-read")
    ("why" "Why clip this?")
    ("rating" "Rating" :required t :choices ("1" "2" "3"))
    ("from" "From" :default :site)))

(defun org-clipper-test--field-template (&rest extra)
  (org-clipper-add-template
   "tf" "Fielded"
   `(entry (file ,(expand-file-name "fields.org" org-directory))
           ,(or (plist-get extra :text)
                "* %(org-clipper :title)\n:PROPERTIES:\n:STATUS: %(org-clipper :var \"status\")\n:WHY: %(org-clipper :var \"why\")\n:FROM: %(org-clipper :var :from)\n:END:\n"))
   :fields (or (plist-get extra :fields) org-clipper-test--fields)))

(defun org-clipper-test--fields-file (dir)
  (with-temp-buffer (insert-file-contents (expand-file-name "fields.org" dir)) (buffer-string)))

(ert-deftest org-clipper-test-fields-in-templates-op ()
  (org-clipper-test--with-env
   (org-clipper-test--field-template)
   (let* ((r (org-clipper-test--req dir '(:op "templates")))
          (tpl (seq-find (lambda (x) (equal (plist-get x :key) "tf")) (plist-get r :templates)))
          (fs (plist-get tpl :fields)))
     (should (= 4 (length fs)))
     (should (equal (plist-get (nth 0 fs) :id) "status"))
     (should (equal (plist-get (nth 0 fs) :choices) '("to-read" "reading" "done")))
     (should (equal (plist-get (nth 0 fs) :default) "to-read"))
     (should-not (plist-get (nth 1 fs) :required))
     (should (eq t (plist-get (nth 2 fs) :required)))
     (should (equal (plist-get (nth 3 fs) :default_from) "site"))
     ;; a template without fields lists none
     (should (null (plist-get (seq-find (lambda (x) (equal (plist-get x :key) "wa")) (plist-get r :templates))
                              :fields))))))

(ert-deftest org-clipper-test-fields-var-and-defaults ()
  (org-clipper-test--with-env
   (org-clipper-test--field-template)
   (let ((r (org-clipper-test--req
             dir `(:op "clip" :template "tf"
                   :data ,(append '(:fields (:why "To reuse the %^{evil} idea" :rating "2")) org-clipper-test--data)))))
     (should (eq t (plist-get r :ok)))
     (let ((txt (org-clipper-test--fields-file dir)))
       ;; omitted optional field: its default; a keyword default: the clip's site
       (should (string-match-p ":STATUS: to-read" txt))
       (should (string-match-p ":FROM: Example" txt))
       ;; the typed value is data: %^{} in it is not expanded or asked about
       (should (string-match-p ":WHY: To reuse the %^{evil} idea" txt))))))

(ert-deftest org-clipper-test-fields-values-are-data ()
  (org-clipper-test--with-env
   (org-clipper-test--field-template)
   (let ((r (org-clipper-test--req
             dir `(:op "clip" :template "tf"
                   :data ,(append '(:fields (:status "done" :rating "3"
                                             :why "(delete-file \"/tmp/x\") %(+ 1 2)\nsecond line"
                                             :title "evil" :unknown "x"))
                                  org-clipper-test--data)))))
     (should (eq t (plist-get r :ok)))
     (let ((txt (org-clipper-test--fields-file dir)))
       (should (string-match-p ":STATUS: done" txt))
       ;; one line, evaluated by nothing
       (should (string-match-p ":WHY: (delete-file \"/tmp/x\") %.+(\\?\\+ 1 2) second line\\|:WHY: (delete-file \"/tmp/x\") %(\\+ 1 2) second line" txt))
       (should-not (string-match-p "3\n:FROM" txt))
       ;; the built-in title was not overridden by a field called title
       (should (string-match-p "^\\* A \\[test\\] post" txt))))))

(ert-deftest org-clipper-test-fields-required-missing-fails-before-capture ()
  (org-clipper-test--with-env
   (org-clipper-test--field-template)
   (let ((r (org-clipper-test--req dir `(:op "clip" :template "tf" :data ,org-clipper-test--data))))
     (should-not (plist-get r :ok))
     (should (string-match-p "needs a value for Rating" (plist-get r :error)))
     (should-not (file-exists-p (expand-file-name "fields.org" dir)))
     (should-not org-clipper--filed-ids))
   ;; a required field with a default is satisfied by it
   (org-clipper-test--field-template
    :fields '(("rating" "Rating" :required t :default "2")))
   (let ((r (org-clipper-test--req dir `(:op "clip" :template "tf" :data ,org-clipper-test--data))))
     (should (eq t (plist-get r :ok))))))

(ert-deftest org-clipper-test-fields-bad-choice-is-refused ()
  (org-clipper-test--with-env
   (org-clipper-test--field-template)
   (let ((r (org-clipper-test--req
             dir `(:op "clip" :template "tf"
                   :data ,(append '(:fields (:status "nonsense" :rating "1")) org-clipper-test--data)))))
     (should-not (plist-get r :ok))
     (should (string-match-p "not one of the choices" (plist-get r :error)))
     (should-not (file-exists-p (expand-file-name "fields.org" dir))))))

(ert-deftest org-clipper-test-prompting-template-is-refused-clearly ()
  (org-clipper-test--with-env
   (org-clipper-test--field-template :text "* %^{Status}\n%(org-clipper :title)\n"
                                     :fields '(("why" "Why")))
   (let ((r (org-clipper-test--req dir `(:op "clip" :template "tf" :data ,org-clipper-test--data))))
     (should-not (plist-get r :ok))
     (should (string-match-p "asks a question in Emacs" (plist-get r :error)))
     (should (string-match-p ":fields" (plist-get r :error)))
     (should (string-match-p ":interactive t" (plist-get r :error)))
     (should-not (file-exists-p (expand-file-name "fields.org" dir))))))

(ert-deftest org-clipper-test-fields-definition-errors ()
  (org-clipper-test--with-env
   (dolist (bad '((("title" "Title"))                    ; reserved
                  (("1x" "X"))                           ; bad id
                  (("a" "A") ("A" "A again"))            ; duplicate
                  (("a" "A" :choices ("x") :default "y"))  ; default not a choice
                  (("a" "A" :default 5))))
     (should-error (org-clipper-test--field-template :fields bad) :type 'user-error))
   ;; an unusable field in a hand-edited `org-clipper-templates' is skipped,
   ;; so one bad entry never empties the template list
   (setq org-clipper-templates
         (append org-clipper-templates '(("zz" "Z" :fields (("title" "T") ("ok" "OK"))))))
   (should (equal (mapcar (lambda (f) (plist-get f :id)) (org-clipper--fields-spec "zz")) '("ok")))))

(ert-deftest org-clipper-test-fields-var-unknown-id ()
  (let ((org-clipper-data '(:fields (:a "x"))))
    (should (equal (org-clipper-field :var "a") "x"))
    (should (equal (org-clipper-field :var "nope") ""))
    (should (equal (org-clipper-field :field 'a) "x"))))

(ert-deftest org-clipper-test-fields-interactive-keeps-required-open ()
  "An interactive template can finish a missing required field in Emacs."
  (org-clipper-test--with-env
   (org-clipper-test--field-template)
   (let ((vals (org-clipper--field-values "tf" org-clipper-test--data t)))
     (should (equal (cdr (assoc "rating" vals)) ""))
     (should (equal (cdr (assoc "status" vals)) "to-read")))))

;;;; 0.7 local images

(defun org-clipper-test--spool (dir &rest specs)
  "Fake receiver spool: SPECS are (URL BYTES).  Return the :images list."
  (let ((sp (expand-file-name "spool/img-x" dir)))
    (make-directory sp t)
    (vconcat (mapcar (lambda (spec)
              (let* ((hash (secure-hash 'sha256 (cadr spec)))
                     (name (concat (substring hash 0 16) ".png"))
                     (f (expand-file-name name sp)))
                (with-temp-file f (set-buffer-multibyte nil) (insert (cadr spec)))
                (list :url (car spec) :file f :name name :sha256 hash :bytes (length (cadr spec)))))
            specs))))

(defun org-clipper-test--img-data (dir &rest extra)
  (append extra
          (list :images (org-clipper-test--spool dir '("https://cdn.example.com/a.png" "PNG-A")
                                                 '("https://cdn.example.com/b.png" "PNG-B")
                                                 '("https://cdn.example.com/a2.png" "PNG-A"))
                :content "Intro\n\n[[https://cdn.example.com/a.png]]\n\n#+caption: B\n[[https://cdn.example.com/b.png]]\n\n[[https://big.example.com/x.jpg][ [[https://cdn.example.com/a2.png]] ]]\n\n[[https://cdn.example.com/kept-remote.png]]"
                :image "https://cdn.example.com/b.png")
          org-clipper-test--data))

(defun org-clipper-test--read (f)
  (with-temp-buffer (insert-file-contents f) (buffer-string)))

(ert-deftest org-clipper-test-images-standalone-directory ()
  (org-clipper-test--with-env
   (let* ((data (org-clipper-test--img-data dir :destination '(:type "directory" :path "clips/")))
          (r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,data)))
          (file (car (directory-files (expand-file-name "clips" dir) t "\\.org\\'")))
          (text (org-clipper-test--read file))
          (att (expand-file-name "clips/attachments" dir))
          (ha (substring (secure-hash 'sha256 "PNG-A") 0 16)))
     (should (eq (plist-get r :ok) t))
     (should (equal (plist-get r :images) '(:saved 2 :reused 0 :skipped 0 :reasons nil)))
     (should (equal (sort (directory-files att nil "\\.png\\'") #'string<)
                    (sort (list (concat ha ".png") (concat (substring (secure-hash 'sha256 "PNG-B") 0 16) ".png")) #'string<)))
     (should (string-match-p (regexp-quote (format "[[file:attachments/%s.png]]" ha)) text))
     (should (string-match-p (regexp-quote (format "[[https://big.example.com/x.jpg][ [[file:attachments/%s.png]] ]]" ha)) text))
     (should (string-match-p (regexp-quote "[[https://cdn.example.com/kept-remote.png]]") text))
     (should (string-match-p ":IMAGE: file:attachments/" text))
     (should-not (string-match-p "cdn.example.com/a.png" text))
     ;; the same image in a second clip is not copied again
     (let ((r2 (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,(org-clipper-test--img-data dir :destination '(:type "directory" :path "clips/") :title "Second")))))
       (should (equal (plist-get (plist-get r2 :images) :reused) 2))
       (should (equal (plist-get (plist-get r2 :images) :saved) 0))))))

(ert-deftest org-clipper-test-images-attach ()
  (org-clipper-test--with-env
   (let* ((org-attach-id-dir "data/")
          (r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,(org-clipper-test--img-data dir))))
          (text (org-clipper-test--read (expand-file-name "clips.org" dir)))
          (id (and (string-match "^[ \t]*:ID:[ \t]+\\(\\S-+\\)" text) (match-string 1 text)))
          (ha (substring (secure-hash 'sha256 "PNG-A") 0 16)))
     (require 'org-attach)
     (should (eq (plist-get r :ok) t))
     (should id)
     (should (string-match-p (regexp-quote (format "[[attachment:%s.png]]" ha)) text))
     (let ((adir (let ((default-directory dir)) (expand-file-name (org-attach-dir-from-id id)))))
       (should (string-prefix-p (file-name-as-directory (expand-file-name "data" dir)) adir))
       (should (file-exists-p (expand-file-name (concat ha ".png") adir))))
     ;; org-attach finds the folder from the entry
     (with-current-buffer (find-file-noselect (expand-file-name "clips.org" dir))
       (goto-char (point-min))
       (re-search-forward (regexp-quote "A [test] post"))
       (should (file-exists-p (expand-file-name (concat ha ".png") (org-attach-dir))))))))

(ert-deftest org-clipper-test-images-method-and-dir-settings ()
  (org-clipper-test--with-env
   (let ((org-clipper-image-method 'directory) (org-clipper-image-dir "img/clips"))
     (let ((r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,(org-clipper-test--img-data dir)))))
       (should (eq (plist-get r :ok) t))
       (should (file-directory-p (expand-file-name "img/clips" dir)))
       (should (string-match-p "\\[\\[file:img/clips/[0-9a-f]+\\.png\\]\\]"
                               (org-clipper-test--read (expand-file-name "clips.org" dir))))))
   ;; a bad folder never fails the clip: remote links stay, reason reported
   (let ((org-clipper-image-method 'directory) (org-clipper-image-dir "../escape"))
     (let ((r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,(org-clipper-test--img-data dir :title "Bad dir")))))
       (should (eq (plist-get r :ok) t))
       (should (equal (plist-get (plist-get r :images) :skipped) 3))
       (should (string-match-p "relative" (car (plist-get (plist-get r :images) :reasons))))
       (should-not (file-exists-p (expand-file-name "../escape" dir)))))))

(ert-deftest org-clipper-test-images-outside-roots ()
  (org-clipper-test--with-env
   (let* ((outside (make-temp-file "org-clipper-out" t))
          (org-clipper-image-method 'directory))
     (unwind-protect
         (progn
           (make-symbolic-link outside (expand-file-name "attachments" dir))
           (let ((r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,(org-clipper-test--img-data dir)))))
             (should (eq (plist-get r :ok) t))
             (should (= 0 (plist-get (plist-get r :images) :saved)))
             (should (string-match-p "outside the allowed roots" (car (plist-get (plist-get r :images) :reasons))))
             (should-not (directory-files outside nil "\\.png\\'"))
             (should (string-match-p "cdn.example.com/a.png" (org-clipper-test--read (expand-file-name "clips.org" dir))))))
       (delete-directory outside t)))))

(ert-deftest org-clipper-test-images-rollback-on-failed-capture ()
  (org-clipper-test--with-env
   (let ((org-clipper-image-method 'directory))
     (cl-letf (((symbol-function 'org-capture)
                (lambda (&rest _) (error "Simulated capture failure"))))
       (let ((r (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,(org-clipper-test--img-data dir)))))
         (should-not (eq (plist-get r :ok) t))
         (should (string-match-p "Simulated" (plist-get r :error)))
         (should-not (file-exists-p (expand-file-name "attachments" dir))))))))

(ert-deftest org-clipper-test-images-option ()
  (org-clipper-test--with-env
   (should (eq (plist-get (org-clipper--template-options "wa") :save_images) :false))
   (let ((org-clipper-save-images t))
     (should (eq (plist-get (org-clipper--template-options "wa") :save_images) t)))
   (let ((org-clipper-save-images 'auto))   ; full content only
     (should (eq (plist-get (org-clipper--template-options "wa") :save_images) t))
     (should (eq (plist-get (org-clipper--template-options "wb") :save_images) :false)))
   (setf (alist-get "wb" org-clipper-templates nil nil #'equal)
         (append (cdr (assoc "wb" org-clipper-templates)) '(:save-images t)))
   (should (eq (plist-get (org-clipper--template-options "wb") :save_images) t))))

(ert-deftest org-clipper-test-inline-highlights-fallback-and-note-omission ()
  ;; 1. Highlights-only (wr, subheading, no content): wraps as [[hl:COLOR][text]][fn:: note], omits - Note ::
  (org-clipper-test--with-env
   (let ((data (list :url "https://e.org/a" :title "Reading"
                     :inline_highlights "org"
                     :highlights (vector (list :id "h1" :text "Key point" :org "Key point" :color "green"
                                               :note "why [it] matters" :link "https://e.org/a#h1"
                                               :in_content :false :in_selection :false)))))
     (should (eq t (plist-get (org-clipper-test--req dir `(:op "clip" :template "wr" :data ,data)) :ok)))
     (let ((reading (org-clipper-test--read (expand-file-name "reading.org" dir))))
       (should (string-match-p "#\\+begin_quote\n\\[\\[hl:green\\]\\[Key point\\]\\]\\[fn:: why (it) matters\\]\n#\\+end_quote" reading))
       (should-not (string-match-p "- Note ::" reading))
       (should (string-match-p "- Color :: " reading))
       (should (string-match-p "- Source :: " reading)))))

  ;; 2. Full article (wa, quote): in_content stays plain with - Note ::, outside-content wraps and omits - Note ::
  (org-clipper-test--with-env
   (let ((data (list :url "https://e.org/b" :title "Article"
                     :inline_highlights "org"
                     :content "[[hl:green][In body]][fn:: note 1]"
                     :highlights (vector (list :id "h1" :text "In body" :org "In body" :color "green"
                                               :note "note 1" :in_content t :in_selection :false)
                                         (list :id "h2" :text "Outside" :org "Outside" :color "blue"
                                               :note "note 2" :in_content :false :in_selection :false)))))
     (should (eq t (plist-get (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,data)) :ok)))
     (let ((clips (org-clipper-test--read (expand-file-name "clips.org" dir))))
       (should (string-match-p "#\\+begin_quote\nIn body\n#\\+end_quote\n- Note :: note 1" clips))
       (should (string-match-p "#\\+begin_quote\n\\[\\[hl:blue\\]\\[Outside\\]\\]\\[fn:: note 2\\]\n#\\+end_quote" clips))
       (should-not (string-match-p "- Note :: note 2" clips)))))

  ;; 3. List style + :highlight-list + truncation before wrapping
  (let* ((long-txt (make-string 420 ?a))
         (org-clipper-templates '(("l1" "L" :highlight-style list :include-content none)))
         (org-clipper-data (list :template "l1" :inline_highlights "org"
                                 :highlights (list (list :id "l1" :text long-txt :org long-txt
                                                         :color "yellow" :note "short"
                                                         :in_content :false :in_selection :false)))))
    (let ((li (org-clipper-field :highlights))
          (hl (org-clipper-field :highlight-list)))
      (should (string-match-p "^- \\[\\[hl:yellow\\]\\[a+…\\]\\]\\[fn:: short\\] (yellow)$" li))
      (should-not (string-match-p "\n  - " li))
      (should (string-match-p "^- \\[\\[hl:yellow\\]\\[a+…\\]\\]\\[fn:: short\\]$" hl))
      (should-not (string-match-p "\n  - " hl))))

  ;; 4. Multi-paragraph, embedded link, purely-a-link fallback, unsafe brackets, and non-org mode
  (let* ((org-clipper-templates '(("q1" "Q" :highlight-style quote :include-content none)))
         (org-clipper-data
          (list :template "q1" :inline_highlights "org"
                :highlights (list (list :id "m1" :text "Para 1\n\nPara 2" :org "Para 1\n\nPara 2"
                                        :color "aqua" :note "multi" :in_content :false)
                                  (list :id "e1" :text "see link end" :org "see [[https://e.org][link]] end"
                                        :color "purple" :note "emb" :in_content :false)
                                  (list :id "p1" :text "pure link" :org "[[https://e.org][pure link]]"
                                        :color "orange" :note "pure" :in_content :false)
                                  (list :id "b1" :text "arr[0]" :org "arr[0]"
                                        :color "yellow" :note "" :in_content :false)))))
    (let ((out (org-clipper-field :highlights)))
      (should (string-match-p "\\[\\[hl:aqua\\]\\[Para 1\\]\\]\n\n\\[\\[hl:aqua\\]\\[Para 2\\]\\]\\[fn:: multi\\]" out))
      (should (string-match-p "\\[\\[hl:purple\\]\\[see\\]\\] \\[\\[https://e\\.org\\]\\[link\\]\\] \\[\\[hl:purple\\]\\[end\\]\\]\\[fn:: emb\\]" out))
      (should (string-match-p "\\[\\[hl:orange\\]\\[pure link\\]\\]\\[fn:: pure\\]" out))
      (should (string-match-p "\\[\\[hl:yellow\\]\\[arr\\[0\\]\\]" out))))

  (let* ((org-clipper-templates '(("q2" "Q" :highlight-style quote :include-content none)))
         (org-clipper-data (list :template "q2" :inline_highlights "strong"
                                 :highlights (list (list :id "x1" :text "Plain" :org "Plain"
                                                         :color "green" :note "kept")))))
    (let ((out (org-clipper-field :highlights)))
      (should (string-match-p "#\\+begin_quote\nPlain\n#\\+end_quote\n- Note :: kept" out))
      (should-not (string-match-p "\\[\\[hl:" out))))

  ;; 5. include_content=selection with empty selection: :body falls back to :content, so in_content must NOT duplicate
  (org-clipper-test--with-env
   (let ((data (list :url "https://e.org/fb" :title "Fallback"
                     :inline_highlights "org"
                     :options '(:include_content "selection")
                     :selection ""
                     :content "[[hl:green][In body]][fn:: note 1]"
                     :highlights (vector (list :id "h1" :text "In body" :org "In body" :color "green"
                                               :note "note 1" :in_content t :in_selection :false)
                                         (list :id "h2" :text "Outside" :org "Outside" :color "blue"
                                               :note "note 2" :in_content :false :in_selection :false)))))
     (should (eq t (plist-get (org-clipper-test--req dir `(:op "clip" :template "wa" :data ,data)) :ok)))
     (let ((clips (org-clipper-test--read (expand-file-name "clips.org" dir))))
       (should (string-match-p "#\\+begin_quote\nIn body\n#\\+end_quote\n- Note :: note 1" clips))
       (should (string-match-p "#\\+begin_quote\n\\[\\[hl:blue\\]\\[Outside\\]\\]\\[fn:: note 2\\]\n#\\+end_quote" clips))
       (should-not (string-match-p "- Note :: note 2" clips))))))
