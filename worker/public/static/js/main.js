(() => {
  'use strict';

  // ───────────── Theme toggle ─────────────
  const root = document.documentElement;
  const storageKey = 'museiq-theme';

  const applyTheme = (t) => {
    root.setAttribute('data-theme', t);
    try { localStorage.setItem(storageKey, t); } catch (_) {}
  };

  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cur = root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });
  });

  // Follow system changes if user hasn't explicitly picked one
  const mq = matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', (e) => {
    try {
      if (localStorage.getItem(storageKey)) return;
    } catch (_) {}
    applyTheme(e.matches ? 'dark' : 'light');
  });

  // ───────────── Language menu ─────────────
  // The server renders each language as a link to its URL segment
  // (/en/, /cn/, /tw/, /es/). Point those links at the page being read so
  // switching language keeps the visitor's place. Visiting a segment URL
  // sets the language cookie server-side.
  const SEGMENT_RE = /^\/(cn|tw|en|es)(?=\/|$)/;
  const barePath = location.pathname.replace(SEGMENT_RE, '') || '/';
  document.querySelectorAll('[data-lang-link]').forEach((a) => {
    a.setAttribute('href', '/' + a.getAttribute('data-lang-link') + barePath + location.search + location.hash);
  });

  // ───────────── Dropdown menus ─────────────
  // <details data-menu> opens natively; close it on outside click, on Esc,
  // and when another menu opens.
  const menus = Array.from(document.querySelectorAll('details[data-menu]'));
  const closeMenus = (except) => menus.forEach((m) => { if (m !== except) m.removeAttribute('open'); });
  menus.forEach((m) => m.addEventListener('toggle', () => { if (m.open) closeMenus(m); }));
  document.addEventListener('click', (e) => {
    if (!(e.target.closest && e.target.closest('details[data-menu]'))) closeMenus(null);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = menus.find((m) => m.open);
    if (open) { open.removeAttribute('open'); open.querySelector('summary')?.focus(); }
  });

  // ───────────── Greeting by the reader's own clock ─────────────
  // The server can't know the visitor's time zone, so it renders a neutral
  // greeting plus one hidden variant per time of day; show the right one.
  const greet = document.querySelector('[data-greeting]');
  if (greet) {
    const h = new Date().getHours();
    const slot = h < 5 ? 'night' : h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening';
    const pick = greet.querySelector('[data-greeting-slot="' + slot + '"]');
    if (pick) {
      greet.querySelectorAll('[data-greeting-slot]').forEach((el) => { el.hidden = el !== pick; });
    }
  }

  // ───────────── Traditional Chinese content ─────────────
  // Wiki content is written in Simplified Chinese. For readers who chose
  // 繁體中文, convert it in the browser with OpenCC (phrase-aware, Taiwan
  // wording). Loaded only for them, after the page has rendered.
  // [data-convert-zh] marks script-built areas (timeline cards) that hold
  // Chinese text without being a hide-able language block.
  const ZH_BLOCKS = '[data-lang="zh"], [data-convert-zh]';
  if (root.getAttribute('lang') === 'zh-TW' && document.querySelector(ZH_BLOCKS)) {
    const convert = () => {
      const s = document.createElement('script');
      s.src = '/static/vendor/opencc-cn2t.js';
      s.async = true;
      s.onload = () => {
        try {
          const toTW = window.OpenCC.Converter({ from: 'cn', to: 'twp' });
          document.querySelectorAll(ZH_BLOCKS).forEach((block) => {
            const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);
            nodes.forEach((n) => {
              if (!/[㐀-鿿]/.test(n.nodeValue)) return;
              const out = toTW(n.nodeValue);
              if (out !== n.nodeValue) n.nodeValue = out;
            });
            block.setAttribute('lang', 'zh-TW');
          });
        } catch (_) { /* leave Simplified text in place */ }
      };
      document.head.appendChild(s);
    };
    (window.requestIdleCallback || ((fn) => setTimeout(fn, 200)))(convert);
  }

  // ───────────── Lightbox ─────────────
  // Triggers: any element with [data-lightbox-trigger]. Required attrs:
  //   data-src       — image URL
  //   data-caption   — optional caption text
  //   data-href      — optional link to "open the related page" inside the lightbox
  const lightbox = document.querySelector('[data-lightbox]');
  if (lightbox) {
    const img = lightbox.querySelector('[data-lightbox-img]');
    const caption = lightbox.querySelector('[data-lightbox-caption]');
    const link = lightbox.querySelector('[data-lightbox-link]');
    const closeBtn = lightbox.querySelector('[data-lightbox-close]');

    const open = (src, cap, href) => {
      img.src = src;
      img.alt = cap || '';
      if (caption) caption.textContent = cap || '';
      if (link) {
        if (href) {
          link.setAttribute('href', href);
          link.hidden = false;
        } else {
          link.removeAttribute('href');
          link.hidden = true;
        }
      }
      lightbox.hidden = false;
      lightbox.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
      closeBtn?.focus();
    };

    const close = () => {
      lightbox.hidden = true;
      lightbox.setAttribute('aria-hidden', 'true');
      img.src = '';
      document.body.style.overflow = '';
    };

    document.querySelectorAll('[data-lightbox-trigger]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const src = el.getAttribute('data-src');
        const cap = el.getAttribute('data-caption') || '';
        const href = el.getAttribute('data-href') || '';
        if (src) open(src, cap, href);
      });
    });

    closeBtn?.addEventListener('click', close);
    lightbox.addEventListener('click', (e) => {
      // Don't close when the user clicks the figcaption's wiki-page link.
      if (e.target.closest && e.target.closest('[data-lightbox-link]')) return;
      if (e.target === lightbox || e.target === img.parentElement) close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !lightbox.hidden) close();
    });
  }

  // ───────────── Search auto-submit (debounced) ─────────────
  const searchForm = document.querySelector('.search');
  if (searchForm) {
    const input = searchForm.querySelector('input[name="q"]');
    let timer;
    input?.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const v = (input.value || '').trim();
        const current = new URL(window.location.href);
        if (v === (current.searchParams.get('q') || '').trim()) return;
        searchForm.submit();
      }, 450);
    });
  }
})();
