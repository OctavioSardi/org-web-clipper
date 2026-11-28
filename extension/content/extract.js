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

  function cleanClone(inlineHighlights) {
    const doc = document.cloneNode(true);
    doc.querySelectorAll('org-clipper-ui').forEach(n => n.remove());
    doc.querySelectorAll('mark.org-clipper-hl').forEach(m => {
      if (inlineHighlights) { m.removeAttribute('class'); m.removeAttribute('title'); Object.keys(m.dataset).forEach(k => delete m.dataset[k]); return; }
      const p = m.parentNode;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      p.removeChild(m);
    });
    return doc;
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
    let article = null;
    try {
      const clone = cleanClone(!!opts.inlineHighlights);
      article = new Readability(clone, { keepClasses: true, charThreshold: 300 }).parse();
    } catch (e) { article = null; }
    let contentHtml = article && article.content;
    if (!contentHtml) {
      const clone = cleanClone(!!opts.inlineHighlights);
      const main = clone.querySelector('main, article, [role=main]') || clone.body;
      contentHtml = main ? main.innerHTML : '';
    }
    // inert document: nothing in the extracted HTML loads or runs
    const inert = document.implementation.createHTMLDocument('');
    const base = inert.createElement('base'); base.href = document.baseURI; inert.head.appendChild(base);
    const box = inert.createElement('div');
    box.innerHTML = contentHtml;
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
      ms: Math.round(performance.now() - t0),
    };
  };
})();
