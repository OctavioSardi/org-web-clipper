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
    (should (equal (org-clipper-field :tags "clip") ":clip:emacs:web:"))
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
                    '("wa" "wb" "wr" "ww")))
     (should (equal (plist-get r :default) "wa")))))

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
