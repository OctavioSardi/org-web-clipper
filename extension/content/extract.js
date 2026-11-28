// Org Web Clipper: page extraction, injected on demand together with
// lib/Readability.js. Exposes window.__orgClipperExtract(options).
(() => {
  const abs = (u) => { try { return u ? new URL(u, document.baseURI).href : ''; } catch (_) { return ''; } };
  const meta = (...names) => {
    for (const n of names) {
      const el = document.querySelector(`meta[property="${n}"], meta[name="${n}"], meta[itemprop="${n}"]`);
      const v = el && (el.getAttribute('content') || '').trim();
      if (v) return v;
    }
    return '';
  };

  function jsonLd() {
    const out = [];
    document.querySelectorAll('script[type="application/ld+json"]').forEach(s => {
      try {
        const j = JSON.parse(s.textContent);
        const walk = (x) => {
          if (!x) return;
          if (Array.isArray(x)) return x.forEach(walk);
          if (typeof x === 'object') { out.push(x); if (x['@graph']) walk(x['@graph']); }
        };
        walk(j);
      } catch (_) { /* ignore bad JSON-LD */ }
    });
    return out;
  }

  const nameOf = (a) => {
    if (!a) return '';
    if (typeof a === 'string') return a;
    if (Array.isArray(a)) return a.map(nameOf).filter(Boolean).join(', ');
    return a.name || '';
  };

  function metadata(article) {
    const ld = jsonLd();
    const ldArticle = ld.find(x => /Article|BlogPosting|NewsArticle|Report|WebPage/.test([].concat(x['@type'] || []).join(' '))) || {};
    const canonical = document.querySelector('link[rel="canonical"]');
    const icon = document.querySelector('link[rel~="icon"]');
    const timeEl = document.querySelector('article time[datetime], time[datetime]');
    let image = meta('og:image', 'twitter:image', 'og:image:url');
    if (!image && ldArticle.image) image = typeof ldArticle.image === 'string' ? ldArticle.image : (ldArticle.image.url || (Array.isArray(ldArticle.image) ? ldArticle.image[0] : ''));
    return {
      url: location.href,
      canonical: canonical ? abs(canonical.getAttribute('href')) : '',
      title: (meta('og:title', 'twitter:title') || document.title || (article && article.title) || '').trim(),
      author: (meta('author', 'article:author', 'parsely-author', 'dc.creator', 'twitter:creator') ||
               nameOf(ldArticle.author) || (article && article.byline) || '').trim(),
      published: (meta('article:published_time', 'datePublished', 'pubdate', 'dc.date', 'date') ||
                  ldArticle.datePublished || (article && article.publishedTime) ||
                  (timeEl && timeEl.getAttribute('datetime')) || '').trim(),
      site: (meta('og:site_name', 'application-name') || nameOf(ldArticle.publisher) || (article && article.siteName) || location.hostname).trim(),
      description: (meta('description', 'og:description', 'twitter:description') || (article && article.excerpt) || '').trim(),
      image: abs(image),
      lang: document.documentElement.lang || '',
      favicon: icon ? abs(icon.getAttribute('href')) : abs('/favicon.ico'),
      domain: location.hostname,
    };
  }

  // marks: 'org'  -> <mark data-hl=COLOR data-hl-id=ID data-note=NOTE> (the server
  //                   turns them into [[hl:COLOR][text]][fn:: NOTE] for org-reader.el)
  //        'bold' -> bare <mark> (bold in Org)
  //        'off'  -> unwrapped
  function marksMode(v) {
    if (v === 'org' || v === 'bold' || v === 'off') return v;
    return v ? 'bold' : 'off';
  }

  function convertMarks(root, mode) {
    root.querySelectorAll('mark.org-clipper-hl').forEach(m => {
      if (mode === 'off') { m.replaceWith(...m.childNodes); return; }
      const color = m.getAttribute('data-ocl-color') || 'yellow', id = m.getAttribute('data-ocl-id') || '', note = m.getAttribute('title') || '';
      for (const a of [...m.attributes]) m.removeAttribute(a.name);
      if (mode === 'org') {
        m.setAttribute('data-hl', color);
        if (id) m.setAttribute('data-hl-id', id);
        if (note) m.setAttribute('data-note', note);
      }
    });
  }

  function cleanClone(marks) {
    const doc = document.cloneNode(true);
    doc.querySelectorAll('org-clipper-ui, org-clipper-reader').forEach(n => n.remove());
    convertMarks(doc, marks);
    return doc;
  }

  // reader view open: clip exactly what is shown there
  function readerContent(marks) {
    const r = window.__orgClipperReader;
    const body = r && r.isOn() && r.body();
    if (!body) return null;
    const box = body.cloneNode(true);
    box.querySelectorAll('[data-ocl-blk]').forEach(n => { n.removeAttribute('data-ocl-blk'); n.classList.remove('ocl-cur'); if (!n.className) n.removeAttribute('class'); });
    convertMarks(box, marks);
    return { html: box.innerHTML, info: r.article() };
  }

  function fixUrls(root) {
    root.querySelectorAll('a[href]').forEach(a => { const h = a.getAttribute('href'); if (h && !h.startsWith('#')) a.setAttribute('href', abs(h)); });
    root.querySelectorAll('img').forEach(img => {
      const src = img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src');
      if (src && !src.startsWith('data:')) img.setAttribute('src', abs(src));
      img.removeAttribute('srcset');
    });
  }

  function selection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return { html: '', text: '' };
    const div = document.createElement('div');
    for (let i = 0; i < sel.rangeCount; i++) div.appendChild(sel.getRangeAt(i).cloneContents());
    div.querySelectorAll('org-clipper-ui, script, style').forEach(n => n.remove());
    div.querySelectorAll('mark.org-clipper-hl').forEach(m => m.replaceWith(...m.childNodes));
    fixUrls(div);
    return { html: div.innerHTML, text: sel.toString() };
  }

  window.__orgClipperExtract = function (opts = {}) {
    const t0 = performance.now();
    const marks = marksMode(opts.highlightMarks !== undefined ? opts.highlightMarks : opts.inlineHighlights);
    let article = null;
    const reader = readerContent(marks);
    if (reader) {
      article = { ...reader.info, content: reader.html };
    } else {
      try {
        const clone = cleanClone(marks);
        article = new Readability(clone, { keepClasses: true, charThreshold: 300 }).parse();
      } catch (e) { article = null; }
    }
    let contentHtml = article && article.content;
    if (!contentHtml) {
      const clone = cleanClone(marks);
      const main = clone.querySelector('main, article, [role=main]') || clone.body;
      contentHtml = main ? main.innerHTML : '';
    }
    // inert document: nothing in the extracted HTML loads or runs
    const inert = new DOMParser().parseFromString(contentHtml, 'text/html');
    const base = inert.createElement('base'); base.href = document.baseURI; inert.head.prepend(base);
    const box = inert.body;
    fixUrls(box);
    const sel = selection();
    const hl = window.__orgClipperHL ? window.__orgClipperHL.exportHighlights() : [];
    return {
      ...metadata(article),
      content_html: box.innerHTML,
      selection_html: sel.html,
      selection_text: sel.text,
      highlights: hl,
      readability: !!(article && article.content),
      reader_view: !!reader,
      highlight_marks: marks,
      ms: Math.round(performance.now() - t0),
    };
  };
})();
