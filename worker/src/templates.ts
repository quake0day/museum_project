import type { InteractionRow, Stats } from "./db";
import { escapeHtml, formatDate, formatDateBilingual, detectLang } from "./util";
import type { WikiPageRow, WikiSearchHit, InboundExhibit, CoOccurrence } from "./wiki/db";
import type { DashboardData } from "./wiki/dashboard";
import type { EncyclopediaData } from "./wiki/encyclopedia";
import { kindLabel, kindRank } from "./wiki/encyclopedia";
import type { GraphData } from "./wiki/graph";
import type { Lang } from "./i18n";
import { t as ti, tx, linkPath, langPrefix, localizeHtml, SUPPORTED, LANG_NAMES, LANG_SEGMENT } from "./i18n";

// Common opts every render function passes to layout(). Threading these
// through (instead of defaulting in layout) is what guarantees nav links
// point at the right user/language on every page.
type ChromeOpts = {
  currentUser?: string;
  isSignedIn?: boolean;
  lang?: Lang;
};
import { renderMarkdown } from "./wiki/render";
import { formatWdTime, labelFor, summaryFor, type EntityData } from "./wikidata/entity";

// Small inline icons for the navigation (stroke icons, inherit colour).
const ICON = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg>',
  wiki: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M19 19v2H6"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  quests: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="9" r="6"/><path d="M9 14l-2 7 5-3 5 3-2-7"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
};

function layout(opts: {
  title: string;
  active?: string;
  body: string;
  currentUser?: string | null;
  isSignedIn?: boolean;
  lang?: Lang;
}): string {
  const lang: Lang = opts.lang ?? "en";
  const active = opts.active ?? "";
  const navLink = (href: string, label: string, key: string) =>
    `<a href="${href}"${active === key ? ' class="active" aria-current="page"' : ""}>${label}</a>`;
  const userForLink = opts.currentUser || "demo"; // safe fallback to default tenant
  const L = (path: string) => linkPath(lang, path);
  const wikiHref = L(`/wiki/${encodeURIComponent(userForLink)}/index`);
  const searchHref = L(`/wiki/${encodeURIComponent(userForLink)}/_search`);
  const exploreActive = active === "timeline" || active === "map" || active === "graph";

  // Signed in → name pill + sign out. Signed out → a real sign-in button
  // (rendered here, not patched in by script, so it works without JS).
  const userPill = opts.isSignedIn && opts.currentUser
    ? `<span class="user-pill">
        <a class="user-pill-name" href="${L("/me/security")}" title="${tx("nav.security", lang)}">@${escapeHtml(opts.currentUser)}</a>
        <form method="POST" action="${L("/logout")}" class="user-pill-form" title="${tx("nav.signout", lang)}">
          <button type="submit" class="user-pill-out" aria-label="${tx("nav.signout", lang)}">↩</button>
        </form>
      </span>`
    : `<a class="user-pill-signin" href="${L("/login")}">${tx("nav.signin", lang)}</a>`;

  // Language menu. Each entry links to the language's URL segment for the
  // home page; main.js upgrades the links to keep the visitor on the page
  // they are reading.
  const langMenu = `<details class="lang-menu" data-menu>
        <summary class="lang-toggle" aria-label="${tx("lang.toggleAria", lang)}" title="${tx("lang.toggleAria", lang)}">
          ${ICON.globe}<span class="lang-current">${escapeHtml(LANG_NAMES[lang])}</span>
        </summary>
        <ul class="menu-list" role="list">
          ${SUPPORTED.map((l) => `<li><a href="/${LANG_SEGMENT[l]}/" data-lang-link="${LANG_SEGMENT[l]}" lang="${l}" hreflang="${l}"${l === lang ? ' aria-current="true"' : ""}>${escapeHtml(LANG_NAMES[l])}</a></li>`).join("")}
        </ul>
      </details>`;

  const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="light dark" />
  <title>${escapeHtml(opts.title)}</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <link rel="stylesheet" href="/static/css/style.css" />
  <script>
    (function () {
      // Always default to light. Only honor an explicit user-toggled choice.
      try {
        var t = localStorage.getItem('museiq-theme') || 'light';
        document.documentElement.setAttribute('data-theme', t);
      } catch (_) {}
    })();
  </script>
</head>
<body>
  <a class="skip" href="#main">${tx("a11y.skipToContent", lang)}</a>
  <header class="site-header">
    <div class="container header-inner">
      <a href="${L("/")}" class="brand" aria-label="MuseIQ">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M4 26L16 6l12 20H4z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
            <circle cx="16" cy="19" r="3" stroke="currentColor" stroke-width="2"/>
          </svg>
        </span>
        <span class="brand-text">
          <strong>MuseIQ</strong>
          <small>${tx("brand.subtitle", lang)}</small>
        </span>
      </a>
      <nav class="nav" aria-label="${tx("nav.home", lang)}">
        ${navLink(L("/"), tx("nav.home", lang), "home")}
        ${navLink(wikiHref, tx("nav.wiki", lang), "wiki")}
        <details class="nav-menu" data-menu>
          <summary${exploreActive ? ' class="active"' : ""}>${tx("nav.explore", lang)}</summary>
          <ul class="menu-list" role="list">
            <li>${navLink(L("/me/timeline"), tx("nav.timeline", lang), "timeline")}</li>
            <li>${navLink(L("/me/map"), tx("nav.map", lang), "map")}</li>
            <li>${navLink(L("/me/graph"), tx("nav.graph", lang), "graph")}</li>
          </ul>
        </details>
        ${navLink(L("/me/quests"), tx("nav.quests", lang), "quests")}
        ${navLink(L("/interactions/view"), tx("nav.captures", lang), "list")}
      </nav>
      <div class="header-tools">
        ${userPill}
        ${langMenu}
        <a class="nav-icon" href="${searchHref}" title="${tx("nav.search", lang)}" aria-label="${tx("nav.search", lang)}">${ICON.search}</a>
        <button class="theme-toggle" type="button" aria-label="${tx("theme.toggle", lang)}" title="${tx("theme.toggle", lang)}" data-theme-toggle>
          <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/></svg>
          <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
        </button>
      </div>
    </div>
  </header>
  <main id="main">${opts.body}</main>
  <div class="lightbox" data-lightbox hidden aria-hidden="true" role="dialog" aria-modal="true" aria-label="${tx("lightbox.viewer", lang)}">
    <button class="lightbox-close" type="button" aria-label="${tx("lightbox.close", lang)}" data-lightbox-close>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
    </button>
    <figure class="lightbox-figure">
      <img data-lightbox-img alt="" />
      <figcaption>
        <span data-lightbox-caption></span>
        <a class="lightbox-open" data-lightbox-link hidden>${tx("wiki.openWikiPage", lang)}</a>
      </figcaption>
    </figure>
  </div>
  <footer class="site-footer">
    <div class="container footer-inner">
      <span>© ${new Date().getFullYear()} MuseIQ</span>
      <span class="dot" aria-hidden="true">·</span>
      <a href="${L("/about")}">${tx("nav.about", lang)}</a>
    </div>
  </footer>
  <nav class="tabbar" aria-label="${tx("nav.more", lang)}">
    <a href="${L("/")}"${active === "home" ? ' class="active" aria-current="page"' : ""}>${ICON.home}<span>${tx("nav.home", lang)}</span></a>
    <a href="${wikiHref}"${active === "wiki" ? ' class="active" aria-current="page"' : ""}>${ICON.wiki}<span>${tx("nav.wiki", lang)}</span></a>
    <a href="${L("/interactions/view")}"${active === "list" ? ' class="active" aria-current="page"' : ""}>${ICON.camera}<span>${tx("nav.captures", lang)}</span></a>
    <a href="${L("/me/quests")}"${active === "quests" ? ' class="active" aria-current="page"' : ""}>${ICON.quests}<span>${tx("nav.quests", lang)}</span></a>
    <details class="tabbar-more" data-menu>
      <summary${exploreActive ? ' class="active"' : ""}>${ICON.more}<span>${tx("nav.more", lang)}</span></summary>
      <ul class="menu-list" role="list">
        <li><a href="${L("/me/timeline")}">${tx("nav.timeline", lang)}</a></li>
        <li><a href="${L("/me/map")}">${tx("nav.map", lang)}</a></li>
        <li><a href="${L("/me/graph")}">${tx("nav.graph", lang)}</a></li>
        <li><a href="${searchHref}">${tx("nav.search", lang)}</a></li>
        <li><a href="${L(`/wiki/${encodeURIComponent(userForLink)}/_ask`)}">${tx("home.explore.ask", lang)}</a></li>
        <li><a href="${opts.isSignedIn ? L("/me/security") : L("/login")}">${opts.isSignedIn ? tx("nav.security", lang) : tx("nav.signin", lang)}</a></li>
      </ul>
    </details>
  </nav>
  <script src="/static/js/main.js" defer></script>
</body>
</html>`;
  return localizeHtml(html, lang);
}

export function renderStudentHome(opts: { user: string; data: DashboardData; isSignedIn?: boolean; lang?: Lang }): string {
  const { user, data, isSignedIn } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (path: string) => linkPath(lang, path);
  const { totals, recent, inProgress, earnedRecent, nextAdventure } = data;

  // The worker runs in UTC and can't know the reader's clock, so render a
  // neutral greeting and let main.js swap in the time-of-day one.
  const greeting = `<span data-greeting><span data-greeting-slot="default">${tx("home.greeting.hello", lang)}</span>${
    (["night", "morning", "afternoon", "evening"] as const)
      .map((slot) => `<span data-greeting-slot="${slot}" hidden>${tx(`home.greeting.${slot}`, lang)}</span>`)
      .join("")
  }</span>`;

  const recentCard = (r: typeof recent[number]) => {
    const src = "/media/" + r.image.split("/").map(encodeURIComponent).join("/");
    const href = L(`/wiki/${encodeURIComponent(user)}/exhibits/${encodeURIComponent(r.id)}`);
    const dom = r.primary_domain ?? "";
    const emoji = DOMAIN_EMOJI[dom] ?? "✨";
    const titleHtml = r.title_zh
      ? `<span data-lang="en">${escapeHtml(r.title)}</span><span data-lang="zh">${escapeHtml(r.title_zh)}</span>`
      : escapeHtml(r.title);
    let summaryHtml = "";
    if (r.child_summary && r.child_summary_zh) {
      summaryHtml = `<p><span data-lang="en">${escapeHtml(r.child_summary)}</span><span data-lang="zh">${escapeHtml(r.child_summary_zh)}</span></p>`;
    } else if (r.child_summary_zh) {
      summaryHtml = `<p>${escapeHtml(r.child_summary_zh)}</p>`;
    } else if (r.child_summary) {
      summaryHtml = `<p>${escapeHtml(r.child_summary)}</p>`;
    }
    return `<a class="dash-recent-card domain-${escapeHtml(dom)}" href="${href}">
      <div class="dash-recent-img"><img src="${src}" alt="${escapeHtml(r.title ?? "")}" loading="lazy" /></div>
      <div class="dash-recent-body">
        <span class="domain-chip">${emoji} ${dom ? ti(dom === "science" ? "domain.naturalScience" : `domain.${dom}`) : ti("domain.other")}</span>
        <h3>${titleHtml}</h3>
        ${summaryHtml}
      </div>
    </a>`;
  };

  const questBar = (q: typeof inProgress[number]) => {
    const pct = Math.min(100, Math.round((q.current / Math.max(1, q.target)) * 100));
    const titleHtml = q.title_zh
      ? `<span data-lang="en">${escapeHtml(q.title)}</span><span data-lang="zh">${escapeHtml(q.title_zh)}</span>`
      : escapeHtml(q.title);
    return `<a href="${L("/me/quests")}" class="dash-quest">
      <div class="dash-quest-emoji">${q.emoji}</div>
      <div class="dash-quest-body">
        <div class="dash-quest-row">
          <strong>${titleHtml}</strong>
          <span class="muted">${q.current} / ${q.target}</span>
        </div>
        <div class="quest-bar"><div class="quest-bar-fill" style="width:${pct}%;"></div></div>
      </div>
    </a>`;
  };

  const demoBanner = isSignedIn ? "" : `
  <div class="demo-banner">
    <div class="container demo-banner-inner">
      <span>${tx("home.demoBanner", lang)}</span>
      <a class="btn btn-primary btn-sm" href="${L("/login")}">${tx("home.demoCta", lang)}</a>
    </div>
  </div>`;

  const body = `${demoBanner}
  <section class="dash-hero">
    <div class="container dash-hero-inner">
      <div>
        <p class="eyebrow">${greeting} · ${tx("home.subtitle", lang)}</p>
        <h1>${ti("home.title")}</h1>
        <p class="lede">${ti("home.tagline")}</p>
      </div>
      <div class="dash-stats" aria-label="Collection at a glance">
        <div class="dash-stat"><dt>${ti("home.stat.exhibits")}</dt><dd>${totals.exhibits.toLocaleString()}</dd></div>
        <div class="dash-stat"><dt>${ti("home.stat.concepts")}</dt><dd>${totals.concepts.toLocaleString()}</dd></div>
        <div class="dash-stat"><dt>${ti("home.stat.places")}</dt><dd>${totals.places.toLocaleString()}</dd></div>
        <div class="dash-stat"><dt>${ti("home.stat.periods")}</dt><dd>${totals.periods.toLocaleString()}</dd></div>
        ${totals.pending > 0 ? `<div class="dash-stat dash-stat-pending"><dt>${ti("home.stat.pending")}</dt><dd>${totals.pending.toLocaleString()}</dd></div>` : ""}
      </div>
    </div>
  </section>

  <section class="dash-block">
    <div class="container">
      <a href="${L(nextAdventure.href)}" class="dash-next">
        <div class="dash-next-emoji" aria-hidden="true">${nextAdventure.emoji}</div>
        <div class="dash-next-body">
          <p class="eyebrow">${ti("home.next")}</p>
          <h2><span data-lang="en">${escapeHtml(nextAdventure.title_en)}</span><span data-lang="zh">${escapeHtml(nextAdventure.title_zh)}</span></h2>
          <p><span data-lang="en">${escapeHtml(nextAdventure.hint_en)}</span><span data-lang="zh">${escapeHtml(nextAdventure.hint_zh)}</span></p>
        </div>
        <span class="dash-next-arrow" aria-hidden="true">→</span>
      </a>
    </div>
  </section>

  ${recent.length ? `
  <section class="dash-block">
    <div class="container">
      <header class="dash-block-head">
        <h2>${ti("home.recent")}</h2>
        <a href="${L("/interactions/view")}" class="muted">${ti("home.allcaptures")}</a>
      </header>
      <div class="dash-recent-grid">
        ${recent.slice(0, 4).map(recentCard).join("")}
      </div>
    </div>
  </section>` : ""}

  ${inProgress.length ? `
  <section class="dash-block">
    <div class="container">
      <header class="dash-block-head">
        <h2>${ti("home.questsActive")}</h2>
        <a href="${L("/me/quests")}" class="muted">${ti("home.allquests")}</a>
      </header>
      <div class="dash-quest-list">
        ${inProgress.map(questBar).join("")}
      </div>
    </div>
  </section>` : ""}

  ${earnedRecent.length ? `
  <section class="dash-block">
    <div class="container">
      <header class="dash-block-head">
        <h2>${ti("home.badges")}</h2>
        <a href="${L("/me/quests")}" class="muted">${ti("home.allbadges")}</a>
      </header>
      <div class="dash-badges">
        ${earnedRecent.map((q) => {
          const titleHtml = q.title_zh
            ? `<span data-lang="en">${escapeHtml(q.title)}</span><span data-lang="zh">${escapeHtml(q.title_zh)}</span>`
            : escapeHtml(q.title);
          return `<a class="dash-badge" href="${L("/me/quests")}" title="${escapeHtml(q.description)}">
            <div class="dash-badge-emoji">${q.emoji}</div>
            <div>
              <strong>${titleHtml}</strong>
              <small class="muted">${q.earnedAt ? `${ti("badge.earnedPrefix")} ${escapeHtml(q.earnedAt.slice(0, 10))}` : ""}</small>
            </div>
          </a>`;
        }).join("")}
      </div>
    </div>
  </section>` : ""}

  <section class="dash-block">
    <div class="container">
      <header class="dash-block-head"><h2>${ti("home.explore")}</h2></header>
      <div class="dash-explore-grid">
        <a class="dash-explore" href="${L(`/wiki/${encodeURIComponent(user)}/index`)}">
          <span class="dash-explore-emoji">📚</span>
          <strong>${ti("home.explore.all")}</strong>
          <small>${ti("home.explore.allDesc")}</small>
        </a>
        <a class="dash-explore" href="${L("/me/timeline")}">
          <span class="dash-explore-emoji">⏳</span>
          <strong>${ti("home.explore.timeline")}</strong>
          <small>${ti("home.explore.timelineDesc")}</small>
        </a>
        <a class="dash-explore" href="${L("/me/map")}">
          <span class="dash-explore-emoji">🗺️</span>
          <strong>${ti("home.explore.map")}</strong>
          <small>${ti("home.explore.mapDesc")}</small>
        </a>
        <a class="dash-explore" href="${L(`/wiki/${encodeURIComponent(user)}/_search`)}">
          <span class="dash-explore-emoji">🔍</span>
          <strong>${ti("home.explore.search")}</strong>
          <small>${ti("home.explore.searchDesc")}</small>
        </a>
        <a class="dash-explore" href="${L(`/wiki/${encodeURIComponent(user)}/_ask`)}">
          <span class="dash-explore-emoji">💬</span>
          <strong>${ti("home.explore.ask")}</strong>
          <small>${ti("home.explore.askDesc")}</small>
        </a>
        <a class="dash-explore" href="${L("/me/quests")}">
          <span class="dash-explore-emoji">🏅</span>
          <strong>${ti("home.explore.quests")}</strong>
          <small>${ti("home.explore.questsDesc")}</small>
        </a>
      </div>
    </div>
  </section>

  <style>
    .demo-banner { background: var(--accent-soft); border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent); color: var(--accent-ink); font-size: .92rem; }
    .demo-banner-inner { display: flex; align-items: center; justify-content: center; gap: .9rem; flex-wrap: wrap; padding-top: .6rem; padding-bottom: .6rem; text-align: center; }
    .dash-hero { background: var(--bg-hero); padding: 3rem 0 2.5rem; border-bottom: 1px solid var(--border); }
    .dash-hero-inner { display: grid; grid-template-columns: 1.6fr 1fr; gap: 3rem; align-items: end; }
    .dash-hero h1 { font-size: clamp(1.8rem, 3.6vw, 2.6rem); margin: .35rem 0 .75rem; max-width: 22ch; }
    .dash-hero .lede { color: var(--ink-soft); font-size: 1.05rem; max-width: 50ch; }
    .dash-stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: .75rem; }
    .dash-stat { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: .85rem 1rem; box-shadow: var(--shadow-sm); }
    .dash-stat dt { font-size: .72rem; letter-spacing: .04em; text-transform: uppercase; color: var(--ink-muted); margin: 0; }
    .dash-stat dd { font-family: 'Fraunces', serif; font-size: 1.6rem; margin: .15rem 0 0; color: var(--primary); }
    .dash-stat-pending dd { color: var(--accent-ink); }
    @media (max-width: 800px) { .dash-hero-inner { grid-template-columns: 1fr; gap: 1.5rem; } }

    .dash-block { padding: 2rem 0; }
    .dash-block-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 1rem; }
    .dash-block-head h2 { font-size: 1.4rem; }

    .dash-next { display: grid; grid-template-columns: 64px 1fr 32px; align-items: center; gap: 1.25rem; padding: 1.25rem 1.5rem; background: var(--bg-elev); border: 1px solid var(--border); border-left: 5px solid var(--accent); border-radius: var(--radius-lg); box-shadow: var(--shadow-md); color: inherit; }
    .dash-next:hover { transform: translateY(-1px); box-shadow: var(--shadow-lg); }
    .dash-next-emoji { font-size: 2.6rem; line-height: 1; }
    .dash-next-body h2 { font-size: 1.25rem; margin: .15rem 0 .25rem; color: var(--ink); }
    .dash-next-body p { color: var(--ink-soft); }
    .dash-next-arrow { font-size: 1.5rem; color: var(--accent); }

    .dash-recent-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 1rem; }
    .dash-recent-card { display: flex; flex-direction: column; background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow-sm); color: inherit; transition: transform .15s ease, box-shadow .15s ease; }
    .dash-recent-card:hover { transform: translateY(-2px); box-shadow: var(--shadow-md); }
    .dash-recent-img { aspect-ratio: 4/3; overflow: hidden; background: var(--bg-soft); }
    .dash-recent-img img { width: 100%; height: 100%; object-fit: cover; }
    .dash-recent-body { padding: .85rem 1rem 1rem; }
    .dash-recent-body h3 { font-family: 'Fraunces', serif; font-size: 1.05rem; margin: .35rem 0 .35rem; color: var(--ink); }
    .dash-recent-body p { font-size: .88rem; color: var(--ink-soft); line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }

    .dash-quest-list { display: grid; gap: .65rem; }
    .dash-quest { display: grid; grid-template-columns: 48px 1fr; gap: 1rem; align-items: center; padding: .85rem 1rem; background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); color: inherit; }
    .dash-quest:hover { border-color: var(--primary); }
    .dash-quest-emoji { font-size: 1.8rem; line-height: 1; }
    .dash-quest-row { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: .35rem; }
    .quest-bar { height: 6px; background: rgba(30, 58, 95, 0.08); border-radius: 999px; overflow: hidden; }
    .quest-bar-fill { height: 100%; background: linear-gradient(90deg, var(--primary), var(--accent)); }

    .dash-badges { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: .65rem; }
    .dash-badge { display: flex; gap: .85rem; align-items: center; padding: .85rem 1rem; background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent); border-radius: var(--radius); color: var(--accent-ink); }
    .dash-badge:hover { color: var(--accent-ink); }
    .dash-badge-emoji { font-size: 1.8rem; line-height: 1; }
    .dash-badge small { display: block; font-size: .72rem; color: color-mix(in srgb, var(--accent-ink) 70%, transparent); }

    .dash-explore-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: .65rem; }
    .dash-explore { display: flex; flex-direction: column; gap: .25rem; padding: 1rem 1.15rem; background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); color: inherit; transition: transform .15s ease, border-color .15s ease; }
    .dash-explore:hover { transform: translateY(-1px); border-color: var(--primary); color: var(--primary); }
    .dash-explore-emoji { font-size: 1.5rem; line-height: 1; margin-bottom: .35rem; }
    .dash-explore strong { font-size: 1rem; }
    .dash-explore small { font-size: .82rem; color: var(--ink-muted); line-height: 1.4; }
  </style>`;
  return layout({
    title: tx("home.title", lang) + " — MuseIQ",
    active: "home", body, currentUser: user, isSignedIn, lang,
  });
}

export function renderLogin(opts: {
  step: "name" | "pin" | "setup";   // 1: who are you → 2a: enter PIN, or 2b: choose a PIN
  next: string;
  error: string | null;
  currentUser: string;
  isSignedIn: boolean;
  lang?: Lang;
  nameValue?: string;       // prefill on step 2 / re-render after error
  emailValue?: string;
  lockedUntilSec?: number;  // remaining seconds in lockout (0 = not locked)
}): string {
  const { next, error, currentUser, isSignedIn, step } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (p: string) => linkPath(lang, p);
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";
  const nameValue = opts.nameValue ?? "";
  const lockedFor = Math.max(0, Math.floor(opts.lockedUntilSec ?? 0));

  const lockedBanner = lockedFor > 0
    ? `<p class="login-error" role="alert">${escapeHtml(tx("login.locked", lang).replace("%s", String(Math.ceil(lockedFor / 60))))}</p>`
    : "";

  const pinInput = (id: string, name: string, autocomplete: string, extra = "") =>
    `<input id="${id}" class="pin-input" type="password" name="${name}" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" required autocomplete="${autocomplete}" ${extra} />`;

  const lockedName = `
        <input id="login-name" type="text" name="name" value="${escapeHtml(nameValue)}" readonly autocomplete="username" />
        <p class="login-name-row"><span class="muted">${tx("login.signingInAs", lang)} <strong>${escapeHtml(nameValue)}</strong></span> <a href="${L(`/login?next=${encodeURIComponent(safeNext)}`)}" class="login-switch">${tx("login.switchUser", lang)}</a></p>`;

  let title = tx("login.title", lang);
  let subtitle = tx("login.subtitle", lang);
  let fields = `
        <input id="login-name" type="text" name="name" value="${escapeHtml(nameValue)}" placeholder="${tx("login.placeholder", lang)}" autofocus required maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false" />`;
  let submitLabel = tx("login.submit", lang);
  let footer = `<p class="muted login-hint">${tx("login.hint", lang)}</p>`;

  if (step === "pin") {
    title = tx("login.pinTitle", lang);
    subtitle = tx("login.pinSubtitle", lang);
    fields = `${lockedName}
        <label for="login-pin" class="login-label">${tx("login.pinLabel", lang)}</label>
        ${pinInput("login-pin", "pin", "current-password", lockedFor > 0 ? "disabled" : "autofocus")}
        <p class="login-forgot"><a href="${L(`/login/forgot?name=${encodeURIComponent(nameValue)}`)}">${tx("login.forgot", lang)}</a></p>`;
    submitLabel = tx("login.submitPin", lang);
    footer = "";
  } else if (step === "setup") {
    title = tx("login.setupTitle", lang);
    subtitle = tx("login.setupSubtitle", lang);
    fields = `${lockedName}
        <input type="hidden" name="mode" value="setup" />
        <label for="login-pin" class="login-label">${tx("login.newPin", lang)}</label>
        ${pinInput("login-pin", "pin", "new-password", "autofocus")}
        <label for="login-pin-confirm" class="login-label">${tx("login.confirmPin", lang)}</label>
        ${pinInput("login-pin-confirm", "pin_confirm", "new-password")}
        <label for="login-email" class="login-label">${tx("login.emailOptional", lang)}</label>
        <input id="login-email" type="email" name="email" maxlength="120" autocomplete="email" value="${escapeHtml(opts.emailValue ?? "")}" placeholder="name@example.com" />
        <p class="muted login-field-help">${tx("login.emailHelp", lang)}</p>`;
    submitLabel = tx("login.submitSetup", lang);
    footer = "";
  }

  const body = `
  <section class="login-screen">
    <div class="container login-inner">
      <p class="eyebrow">${tx("login.eyebrow", lang)}</p>
      <h1>${title}</h1>
      <p class="muted">${subtitle}</p>
      ${lockedBanner}
      ${error ? `<p class="login-error" role="alert">${escapeHtml(error)}</p>` : ""}
      <form method="POST" action="${L("/login")}" class="login-form">
        <input type="hidden" name="next" value="${escapeHtml(safeNext)}" />
        <label for="login-name" class="login-label">${tx("login.label", lang)}</label>
        ${fields}
        <button class="btn btn-primary" type="submit" ${lockedFor > 0 ? "disabled" : ""}>${submitLabel}</button>
      </form>
      ${footer}
    </div>
  </section>
  <style>
    .login-screen { padding: clamp(2rem, 8vw, 4rem) 0; }
    .login-inner { max-width: 460px; margin: 0 auto; text-align: center; }
    .login-inner h1 { font-size: clamp(1.8rem, 4vw, 2.6rem); margin: .5rem 0 .75rem; }
    .login-form {
      display: flex;
      flex-direction: column;
      gap: .75rem;
      max-width: 340px;
      margin: 1.5rem auto 1rem;
    }
    .login-label { font-size: .85rem; color: var(--ink-soft); text-align: left; font-weight: 500; }
    .login-form input {
      width: 100%;
      padding: .8rem 1rem;
      font-size: 1.05rem;
      border-radius: var(--radius);
      border: 1px solid var(--border-strong);
      background: var(--bg-elev);
      font-family: inherit;
      color: var(--ink);
      text-align: center;
    }
    .login-form input:focus {
      outline: 3px solid var(--ring);
      outline-offset: 0;
      border-color: var(--primary);
    }
    .login-form button { padding: .85rem; font-size: 1rem; justify-content: center; margin-top: .35rem; }
    .login-error {
      padding: .75rem 1rem;
      margin-top: 1rem;
      background: #FEE2E2;
      border: 1px solid #FCA5A5;
      border-radius: var(--radius-sm);
      color: #991B1B;
      font-size: .9rem;
    }
    .login-hint { font-size: .85rem; max-width: 360px; margin: 1rem auto 0; }
    .login-field-help { font-size: .8rem; text-align: left; margin-top: -.35rem; }
    .login-name-row { display:flex; justify-content: space-between; align-items: center; gap:.5rem; font-size:.82rem; margin: -.25rem 0 .25rem; text-align: left; }
    .login-switch { font-size: .82rem; color: var(--accent-ink); text-decoration: underline; white-space: nowrap; }
    .login-form input[readonly] { background: var(--bg-soft); color: var(--ink-soft); cursor: default; }
    .login-form .pin-input {
      letter-spacing: .5em;
      font-variant-numeric: tabular-nums;
      font-size: 1.4rem;
      text-indent: .5em;              /* optically centre the tracked digits */
    }
    .login-forgot { text-align: right; font-size: .82rem; margin: -.25rem 0 .25rem; }
    .login-forgot a { color: var(--accent-ink); text-decoration: underline; }
  </style>`;
  return layout({ title: `${tx("nav.signin", lang)} — MuseIQ`, body, currentUser, isSignedIn, lang });
}

// ─── Security: /me/security ───
//
// Three states: (1) no email + no PIN → setup form, (2) pending verification
// → "we sent an email" panel with cancel/resend, (3) PIN active → manage
// section (change email, change PIN, disable PIN).
export type SecurityState =
  | { kind: "none" }
  | { kind: "pending"; pendingEmail: string; expiresAtIso: string }
  | { kind: "pin_only"; pinSetAt: string | null }
  | { kind: "active"; email: string; pinSetAt: string | null };

export function renderSecurity(opts: {
  state: SecurityState;
  isPublic?: boolean;
  flash?: { kind: "success" | "error"; message: string } | null;
  currentUser: string;
  isSignedIn: boolean;
  lang?: Lang;
}): string {
  const lang: Lang = opts.lang ?? "en";
  const { state, currentUser, isSignedIn } = opts;
  const flash = opts.flash ?? null;

  const flashHtml = flash
    ? `<div class="flash flash-${flash.kind}">${escapeHtml(flash.message)}</div>`
    : "";

  let panelHtml = "";

  if (state.kind === "none") {
    panelHtml = `
      <h2>${tx("security.setup.title", lang)}</h2>
      <p class="muted">${tx("security.setup.subtitle", lang)}</p>
      <form method="POST" action="/me/security/start-pin" class="sec-form">
        <label class="sec-label" for="sec-email">${tx("security.email.label", lang)}</label>
        <input id="sec-email" type="email" name="email" required maxlength="120" autocomplete="email" placeholder="you@example.com" />

        <label class="sec-label" for="sec-pin">${tx("security.pin.label", lang)}</label>
        <input id="sec-pin" type="text" name="pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="new-password" placeholder="••••••" />

        <label class="sec-label" for="sec-pin-confirm">${tx("security.pin.confirm", lang)}</label>
        <input id="sec-pin-confirm" type="text" name="pin_confirm" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required />

        <button type="submit" class="btn btn-primary">${tx("security.setup.button", lang)}</button>
      </form>
    `;
  } else if (state.kind === "pending") {
    panelHtml = `
      <h2>${tx("security.pending.title", lang)}</h2>
      <p class="muted">${tx("security.pending.subtitle", lang).replace("%s", `<strong>${escapeHtml(state.pendingEmail)}</strong>`)}</p>
      <p class="muted small">${tx("security.pending.checkSpam", lang)}</p>
      <div class="sec-actions">
        <form method="POST" action="/me/security/resend">
          <button type="submit" class="btn">${tx("security.pending.resend", lang)}</button>
        </form>
        <form method="POST" action="/me/security/cancel-pin">
          <button type="submit" class="btn btn-ghost">${tx("security.pending.cancel", lang)}</button>
        </form>
      </div>
    `;
  } else if (state.kind === "pin_only") {
    panelHtml = `
      <h2>${tx("security.pinOnly.title", lang)}</h2>
      <p class="muted">${tx("security.pinOnly.subtitle", lang)}</p>
      <form method="POST" action="/me/security/start-pin" class="sec-form">
        <label class="sec-label" for="sec-email-3">${tx("security.email.label", lang)}</label>
        <input id="sec-email-3" type="email" name="email" required maxlength="120" autocomplete="email" placeholder="name@example.com" />
        <label class="sec-label" for="sec-pin-3">${tx("security.changeEmail.pinLabel", lang)}</label>
        <input id="sec-pin-3" type="text" name="pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="current-password" placeholder="${tx("security.changeEmail.pinPlaceholder", lang)}" />
        <input type="hidden" name="reuse_active" value="1" />
        <button type="submit" class="btn btn-primary">${tx("security.setup.button", lang)}</button>
      </form>
      <details class="sec-fold">
        <summary>${tx("security.changePin.title", lang)}</summary>
        <form method="POST" action="/me/security/change-pin" class="sec-form">
          <label class="sec-label" for="sec-pin-old">${tx("security.changePin.current", lang)}</label>
          <input id="sec-pin-old" type="text" name="current_pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="current-password" />
          <label class="sec-label" for="sec-pin-new">${tx("security.changePin.new", lang)}</label>
          <input id="sec-pin-new" type="text" name="new_pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="new-password" />
          <label class="sec-label" for="sec-pin-new-confirm">${tx("security.changePin.confirm", lang)}</label>
          <input id="sec-pin-new-confirm" type="text" name="new_pin_confirm" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required />
          <button type="submit" class="btn">${tx("security.changePin.button", lang)}</button>
        </form>
      </details>
    `;
  } else {
    panelHtml = `
      <h2>${tx("security.active.title", lang)}</h2>
      <p class="muted">${tx("security.active.subtitle", lang).replace("%s", `<strong>${escapeHtml(state.email)}</strong>`)}</p>

      <details class="sec-fold">
        <summary>${tx("security.changePin.title", lang)}</summary>
        <form method="POST" action="/me/security/change-pin" class="sec-form">
          <label class="sec-label" for="sec-pin-old">${tx("security.changePin.current", lang)}</label>
          <input id="sec-pin-old" type="text" name="current_pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="current-password" />
          <label class="sec-label" for="sec-pin-new">${tx("security.changePin.new", lang)}</label>
          <input id="sec-pin-new" type="text" name="new_pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="new-password" />
          <label class="sec-label" for="sec-pin-new-confirm">${tx("security.changePin.confirm", lang)}</label>
          <input id="sec-pin-new-confirm" type="text" name="new_pin_confirm" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required />
          <button type="submit" class="btn">${tx("security.changePin.button", lang)}</button>
        </form>
      </details>

      <details class="sec-fold">
        <summary>${tx("security.changeEmail.title", lang)}</summary>
        <form method="POST" action="/me/security/start-pin" class="sec-form">
          <p class="muted small">${tx("security.changeEmail.note", lang)}</p>
          <label class="sec-label" for="sec-email-2">${tx("security.email.label", lang)}</label>
          <input id="sec-email-2" type="email" name="email" required maxlength="120" autocomplete="email" />
          <label class="sec-label" for="sec-pin-2">${tx("security.changeEmail.pinLabel", lang)}</label>
          <input id="sec-pin-2" type="text" name="pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="current-password" placeholder="${tx("security.changeEmail.pinPlaceholder", lang)}" />
          <input id="sec-pin-confirm-2" type="hidden" name="pin_confirm" />
          <input type="hidden" name="reuse_active" value="1" />
          <button type="submit" class="btn">${tx("security.changeEmail.button", lang)}</button>
        </form>
      </details>

    `;
  }

  const body = `
  <section class="security-screen">
    <div class="container sec-inner">
      <p class="eyebrow">${tx("security.eyebrow", lang)}</p>
      <h1>${tx("security.title", lang)}</h1>
      <p class="muted">${tx("security.subtitle", lang).replace("%s", `<strong>${escapeHtml(currentUser)}</strong>`)}</p>
      ${flashHtml}
      <div class="sec-card">${panelHtml}</div>
      <div class="sec-card">
        <h2>${tx("security.visibility.title", lang)}</h2>
        <p class="muted">${tx(opts.isPublic ? "security.visibility.public" : "security.visibility.private", lang)}</p>
        <form method="POST" action="/me/security/visibility" class="sec-form">
          <input type="hidden" name="public" value="${opts.isPublic ? "0" : "1"}" />
          <button type="submit" class="btn">${tx(opts.isPublic ? "security.visibility.makePrivate" : "security.visibility.makePublic", lang)}</button>
        </form>
      </div>
    </div>
  </section>
  <style>
    .security-screen { padding: 3rem 1.5rem; }
    .sec-inner { max-width: 560px; margin: 0 auto; }
    .sec-card { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: 1.6rem 1.4rem; margin-top: 1.4rem; box-shadow: var(--shadow-md); }
    .sec-form { display: flex; flex-direction: column; gap: .6rem; margin-top: 1rem; }
    .sec-label { font-size: .82rem; color: var(--ink-soft); }
    .sec-form input { padding: .65rem .8rem; border-radius: var(--radius-sm); border: 1px solid var(--border-strong); background: var(--bg); font-family: inherit; color: var(--ink); }
    .sec-form input[name$="pin"], .sec-form input[name="current_pin"], .sec-form input[name="new_pin"], .sec-form input[name="new_pin_confirm"], .sec-form input[name="pin_confirm"] {
      letter-spacing: .4em; font-variant-numeric: tabular-nums; text-align: center; font-size: 1.15rem;
    }
    .sec-form button { margin-top: .6rem; align-self: flex-start; }
    .sec-actions { display: flex; gap: .6rem; margin-top: 1rem; }
    .sec-fold { border-top: 1px solid var(--border); padding-top: 1rem; margin-top: 1rem; }
    .sec-fold > summary { cursor: pointer; font-weight: 600; padding: .25rem 0; }
    .sec-fold[open] > summary { color: var(--accent-ink); }
    .sec-danger { color: #b53b32; }
    .btn-danger { background: #b53b32; color: #fff; border: none; }
    .btn-danger:hover { background: #921e1e; }
    .btn-ghost { background: transparent; }
    .flash { padding: .75rem 1rem; border-radius: var(--radius-sm); margin: 1rem 0; font-size: .92rem; }
    .flash-success { background: #e6f4ea; border: 1px solid #a8d5b9; color: #1e5631; }
    .flash-error { background: #FEE2E2; border: 1px solid #FCA5A5; color: #991B1B; }
    .small { font-size: .82rem; }
  </style>`;
  return layout({ title: "Security — MuseIQ", body, currentUser, isSignedIn, lang });
}

// ─── Forgot PIN: /login/forgot ───
export function renderForgotPin(opts: {
  nameValue?: string;
  flash?: { kind: "success" | "error"; message: string } | null;
  currentUser: string;
  isSignedIn: boolean;
  lang?: Lang;
}): string {
  const lang: Lang = opts.lang ?? "en";
  const flashHtml = opts.flash
    ? `<div class="flash flash-${opts.flash.kind}">${escapeHtml(opts.flash.message)}</div>`
    : "";
  const body = `
  <section class="login-screen">
    <div class="container login-inner">
      <p class="eyebrow">${tx("forgot.eyebrow", lang)}</p>
      <h1>${tx("forgot.title", lang)}</h1>
      <p class="muted">${tx("forgot.subtitle", lang)}</p>
      ${flashHtml}
      <form method="POST" action="/login/forgot" class="login-form">
        <label for="forgot-name" class="login-label">${ti("login.label")}</label>
        <input id="forgot-name" type="text" name="name" required maxlength="32" value="${escapeHtml(opts.nameValue ?? "")}" autofocus autocomplete="username" />
        <button type="submit" class="btn btn-primary">${tx("forgot.button", lang)}</button>
      </form>
      <p class="muted login-hint"><a href="${linkPath(lang, "/login")}">${tx("forgot.backToLogin", lang)}</a></p>
    </div>
  </section>
  <style>
    .flash { padding: .75rem 1rem; border-radius: var(--radius-sm); margin: 1rem auto; font-size: .92rem; max-width: 380px; }
    .flash-success { background: #e6f4ea; border: 1px solid #a8d5b9; color: #1e5631; }
    .flash-error { background: #FEE2E2; border: 1px solid #FCA5A5; color: #991B1B; }
  </style>`;
  return layout({ title: "Forgot PIN — MuseIQ", body, currentUser: opts.currentUser, isSignedIn: opts.isSignedIn, lang });
}

// ─── Reset PIN: /login/reset?token=... ───
export function renderResetPin(opts: {
  token: string;
  userName: string;
  flash?: { kind: "error"; message: string } | null;
  currentUser: string;
  isSignedIn: boolean;
  lang?: Lang;
}): string {
  const lang: Lang = opts.lang ?? "en";
  const flashHtml = opts.flash
    ? `<div class="flash flash-${opts.flash.kind}">${escapeHtml(opts.flash.message)}</div>`
    : "";
  const body = `
  <section class="login-screen">
    <div class="container login-inner">
      <p class="eyebrow">${tx("reset.eyebrow", lang)}</p>
      <h1>${tx("reset.title", lang)}</h1>
      <p class="muted">${tx("reset.subtitle", lang).replace("%s", `<strong>${escapeHtml(opts.userName)}</strong>`)}</p>
      ${flashHtml}
      <form method="POST" action="/login/reset" class="login-form">
        <input type="hidden" name="token" value="${escapeHtml(opts.token)}" />
        <label class="login-label" for="reset-pin">${tx("reset.newPin", lang)}</label>
        <input id="reset-pin" type="text" name="pin" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autofocus autocomplete="new-password" />
        <label class="login-label" for="reset-pin-confirm">${tx("reset.confirmPin", lang)}</label>
        <input id="reset-pin-confirm" type="text" name="pin_confirm" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required />
        <button type="submit" class="btn btn-primary">${tx("reset.button", lang)}</button>
      </form>
    </div>
  </section>
  <style>
    .login-form input[name="pin"], .login-form input[name="pin_confirm"] {
      letter-spacing: .6em; font-variant-numeric: tabular-nums; font-size: 1.4rem; text-align: center;
    }
    .flash { padding: .75rem 1rem; border-radius: var(--radius-sm); margin: 1rem auto; font-size: .92rem; max-width: 380px; }
    .flash-error { background: #FEE2E2; border: 1px solid #FCA5A5; color: #991B1B; }
  </style>`;
  return layout({ title: "Reset PIN — MuseIQ", body, currentUser: opts.currentUser, isSignedIn: opts.isSignedIn, lang });
}

const DOMAIN_EMOJI: Record<string, string> = {
  history: "🏺",
  art: "🎨",
  science: "🦖",
  tech: "⚙️",
  technology: "⚙️",
  culture: "🌍",
};

export function renderHome(data: { stats: Stats } & ChromeOpts): string {
  const lang: Lang = data.lang ?? "en";
  const L = (path: string) => linkPath(lang, path);
  const s = data.stats;
  const latest = s.latest_at ? formatDate(s.latest_at) : "—";
  const body = `
  <section class="hero">
    <div class="container hero-grid">
      <div class="hero-copy">
        <p class="eyebrow">A living archive</p>
        <h1>Curate how visitors <em>feel</em> the exhibits.</h1>
        <p class="lede">MuseIQ collects reflections, sketches, and photos from inside the gallery — synced from iOS, stored at the edge, ready to browse anywhere.</p>
        <div class="hero-ctas">
          <a href="${L("/interactions/view")}" class="btn btn-primary">Browse interactions <span aria-hidden="true">→</span></a>
          <a href="#api" class="btn btn-ghost">API reference</a>
        </div>
        <dl class="hero-stats" aria-label="Archive statistics">
          <div>
            <dt>Total captured</dt>
            <dd>${s.total.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Today</dt>
            <dd>${s.today.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Past 7 days</dt>
            <dd>${s.week.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Most recent</dt>
            <dd class="dd-sm">${escapeHtml(latest)}</dd>
          </div>
        </dl>
      </div>
      <aside class="hero-art" aria-hidden="true">
        <div class="hc hc1"></div>
        <div class="hc hc2"></div>
        <div class="hc hc3"></div>
        <div class="hc-glow"></div>
      </aside>
    </div>
  </section>

  <section class="features">
    <div class="container">
      <header class="section-head">
        <p class="eyebrow">How it works</p>
        <h2>From iOS to the edge — in one roundtrip.</h2>
      </header>
      <div class="feature-grid">
        <article class="feature">
          <div class="feature-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="3" width="12" height="18" rx="2"/><line x1="11" y1="18" x2="13" y2="18"/></svg>
          </div>
          <h3>iOS sync</h3>
          <p>Visitors capture a response + photo in the companion app. Batched JSON lands at a single endpoint.</p>
        </article>
        <article class="feature">
          <div class="feature-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2"/><path d="m3 17 5-5 4 4 3-3 6 6"/></svg>
          </div>
          <h3>Base64 → R2</h3>
          <p>Incoming <code>data:image/*;base64</code> payloads are decoded and streamed into Cloudflare R2 with immutable cache.</p>
        </article>
        <article class="feature">
          <div class="feature-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          </div>
          <h3>Searchable archive</h3>
          <p>Filter by response text, paginate, open full-resolution photos in an elegant lightbox.</p>
        </article>
        <article class="feature">
          <div class="feature-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          </div>
          <h3>Edge-native</h3>
          <p>Powered by Workers, D1, and R2. Global, serverless, zero patching — cold start under 50ms.</p>
        </article>
      </div>
    </div>
  </section>

  <section class="api" id="api">
    <div class="container">
      <header class="section-head">
        <p class="eyebrow">Reference</p>
        <h2>API endpoints</h2>
      </header>
      <ul class="endpoints">
        <li>
          <span class="method method-post">POST</span>
          <div>
            <code class="endpoint-path">/api/interactions/list</code>
            <p>Submit a JSON array of interactions. Each entry: <code>id</code>, <code>response</code>, <code>image</code> (base64 data URL), <code>date</code>.</p>
          </div>
        </li>
        <li>
          <span class="method method-get">GET</span>
          <div>
            <code class="endpoint-path">/api/interactions/list?page=1&amp;q=search</code>
            <p>Paginated list with optional text search over responses.</p>
          </div>
        </li>
        <li>
          <span class="method method-get">GET</span>
          <div>
            <code class="endpoint-path">/api/stats</code>
            <p>Totals, today's count, last 7 days, most recent timestamp.</p>
          </div>
        </li>
        <li>
          <span class="method method-get">GET</span>
          <div>
            <code class="endpoint-path">/api/health</code>
            <p>Liveness probe.</p>
          </div>
        </li>
      </ul>
    </div>
  </section>`;
  return layout({
    title: "MuseIQ — Museum Interaction Platform",
    active: "home",
    body,
    currentUser: data.currentUser,
    isSignedIn: data.isSignedIn,
    lang: data.lang,
  });
}

export function renderList(data: {
  interactions: InteractionRow[];
  page: number;
  totalPages: number;
  count: number;
  query: string;
  hasPrev: boolean;
  hasNext: boolean;
  currentUser?: string;
  isSignedIn?: boolean;
  lang?: Lang;
}): string {
  const { interactions, page, totalPages, count, query, hasPrev, hasNext } = data;
  const lang: Lang = data.lang ?? "en";
  const userForLink = data.currentUser || "demo";
  const L = (path: string) => linkPath(lang, path);

  const cards = interactions.length
    ? interactions
        .map((it) => {
          const src = "/media/" + it.image.split("/").map(encodeURIComponent).join("/");
          const full = escapeHtml(it.response ?? "");
          const date = escapeHtml(it.date ?? "");
          const sumEn = it.child_summary ?? "";
          const sumZh = it.child_summary_zh ?? "";
          const domain = it.primary_domain ?? null;
          const domainEmoji = domain
            ? ({ history: "🏺", art: "🎨", science: "🦖", tech: "⚙️", technology: "⚙️", culture: "🌍" }[domain] ?? "")
            : "";
          const wikiHref = it.analysis_status === "done"
            ? L(`/wiki/${encodeURIComponent(userForLink)}/exhibits/${encodeURIComponent(it.id)}`)
            : null;
          const domainCls = domain ? `domain-${escapeHtml(domain)}` : "";
          // Tag the card by the response language only — see comment above.
          const cardLang = detectLang(it.response ?? "");
          const cardLangAttr = (cardLang === "en" || cardLang === "zh") ? ` data-lang="${cardLang}"` : "";
          const cardOpen = wikiHref
            ? `<a class="card card-link ${domainCls}" href="${wikiHref}"${cardLangAttr}>`
            : `<article class="card ${domainCls}" data-lightbox-trigger data-src="${src}" data-caption="${escapeHtml(it.response ?? "")}"${cardLangAttr}>`;
          const cardClose = wikiHref ? `</a>` : `</article>`;
          // Bilingual summary: paired spans when both available, plain text
          // when only one (legacy rows where summary_zh isn't yet in the
          // wiki page frontmatter). Empty when neither.
          let summaryHtml = "";
          if (sumEn && sumZh) {
            summaryHtml = `<p class="card-summary"><span data-lang="en">${escapeHtml(sumEn)}</span><span data-lang="zh">${escapeHtml(sumZh)}</span></p>`;
          } else if (sumZh) {
            summaryHtml = `<p class="card-summary">${escapeHtml(sumZh)}</p>`;
          } else if (sumEn) {
            summaryHtml = `<p class="card-summary">${escapeHtml(sumEn)}</p>`;
          }
          // Tag chips — entities the wiki links this exhibit to. Each chip
          // links to the entity page and renders bilingually when the entity
          // page has title_zh in its frontmatter.
          const tags = it.tags ?? [];
          const tagsHtml = tags.length
            ? `<div class="card-tags">${tags.map((t) => {
                const labelHtml = t.title_zh
                  ? `<span data-lang="en">${escapeHtml(t.title)}</span><span data-lang="zh">${escapeHtml(t.title_zh)}</span>`
                  : escapeHtml(t.title);
                return `<span class="card-tag">${labelHtml}</span>`;
              }).join("")}</div>`
            : "";
          const deleteBtn = data.isSignedIn
            ? `<button type="button" class="card-delete" data-delete-id="${escapeHtml(it.id)}" aria-label="${tx("captures.delete", lang)}" title="${tx("captures.delete", lang)}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
              </button>`
            : "";
          return `
      ${cardOpen}
        <div class="card-media">
          <img src="${src}" alt="Exhibit response" loading="lazy" decoding="async" />
          ${deleteBtn}
        </div>
        <div class="card-body">
          ${domain ? `<span class="domain-chip">${domainEmoji} ${ti(domain === "science" ? "domain.naturalScience" : `domain.${domain}`)}</span>` : ""}
          ${summaryHtml}
          <p class="card-response">${full || `<span class="muted">${ti("captures.noDescription")}</span>`}</p>
          ${tagsHtml}
          <p class="card-meta"><time datetime="${date}">${formatDateBilingual(it.date)}</time>${wikiHref ? ` · <span class="card-go">${ti("captures.openWiki")}</span>` : ""}</p>
        </div>
      ${cardClose}`;
        })
        .join("")
    : `<div class="empty">
        <div class="empty-illo" aria-hidden="true">
          <svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="8" y="14" width="48" height="40" rx="4"/>
            <path d="M8 22h48"/>
            <path d="M22 14V8h20v6"/>
          </svg>
        </div>
        <h3>${query
          ? `<span data-lang="en">No matching interactions</span><span data-lang="zh-CN">没有匹配的拍摄记录</span><span data-lang="zh-TW">沒有符合的拍攝紀錄</span><span data-lang="es">No hay capturas que coincidan</span>`
          : ti("captures.empty")
        }</h3>
        <p>${query
          ? `<span data-lang="en">Nothing matches "${escapeHtml(query)}". Try a different keyword.</span><span data-lang="zh-CN">没有匹配「${escapeHtml(query)}」的内容。换个关键词试试。</span><span data-lang="zh-TW">沒有符合「${escapeHtml(query)}」的內容。換個關鍵字試試。</span><span data-lang="es">Nada coincide con «${escapeHtml(query)}». Prueba con otra palabra.</span>`
          : ti("captures.emptyHint")
        }</p>
      </div>`;

  // windowed pagination
  const win = 2;
  const start = Math.max(1, page - win);
  const end = Math.min(totalPages, page + win);
  const windowPages: number[] = [];
  for (let i = start; i <= end; i++) windowPages.push(i);

  const qp = (p: number) =>
    `?page=${p}${query ? `&q=${encodeURIComponent(query)}` : ""}`;

  const pagination =
    totalPages > 1
      ? `
      <nav class="pagination" aria-label="Pagination">
        ${
          hasPrev
            ? `<a href="${qp(page - 1)}" class="page-link" rel="prev"><span data-lang="en">← Prev</span><span data-lang="zh-CN">← 上一页</span><span data-lang="zh-TW">← 上一頁</span><span data-lang="es">← Anterior</span></a>`
            : `<span class="page-link disabled"><span data-lang="en">← Prev</span><span data-lang="zh-CN">← 上一页</span><span data-lang="zh-TW">← 上一頁</span><span data-lang="es">← Anterior</span></span>`
        }
        ${
          start > 1
            ? `<a href="${qp(1)}" class="page-link">1</a>${start > 2 ? '<span class="gap" aria-hidden="true">…</span>' : ""}`
            : ""
        }
        ${windowPages
          .map((i) =>
            i === page
              ? `<span class="page-link active" aria-current="page">${i}</span>`
              : `<a href="${qp(i)}" class="page-link">${i}</a>`,
          )
          .join("")}
        ${
          end < totalPages
            ? `${end < totalPages - 1 ? '<span class="gap" aria-hidden="true">…</span>' : ""}<a href="${qp(totalPages)}" class="page-link">${totalPages}</a>`
            : ""
        }
        ${
          hasNext
            ? `<a href="${qp(page + 1)}" class="page-link" rel="next"><span data-lang="en">Next →</span><span data-lang="zh-CN">下一页 →</span><span data-lang="zh-TW">下一頁 →</span><span data-lang="es">Siguiente →</span></a>`
            : `<span class="page-link disabled"><span data-lang="en">Next →</span><span data-lang="zh-CN">下一页 →</span><span data-lang="zh-TW">下一頁 →</span><span data-lang="es">Siguiente →</span></span>`
        }
      </nav>`
      : "";

  const body = `
  <section class="list">
    <div class="container">
      <header class="list-header">
        <div class="list-title">
          <p class="eyebrow">${ti("captures.eyebrow")}</p>
          <h1>${ti("captures.title")}</h1>
          <p class="muted">${count.toLocaleString()} ${count === 1 ? ti("captures.entry") : ti("captures.entries")}${
            query ? ` <span data-lang="en">matching "${escapeHtml(query)}"</span><span data-lang="zh-CN">匹配「${escapeHtml(query)}」</span><span data-lang="zh-TW">符合「${escapeHtml(query)}」</span><span data-lang="es">que coinciden con «${escapeHtml(query)}»</span>` : ""
          }.</p>
        </div>
        <form class="search" method="get" action="/interactions/view" role="search">
          <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" name="q" value="${escapeHtml(query)}" placeholder="Search responses…" aria-label="Search responses" autocomplete="off" />
          ${
            query
              ? `<a class="search-clear" href="${L("/interactions/view")}" aria-label="Clear search">×</a>`
              : ""
          }
          <button type="submit" class="btn btn-primary btn-sm">${ti("captures.search")}</button>
        </form>
      </header>

      <div class="grid">${cards}</div>

      ${pagination}
    </div>
  </section>

  <style>
    .card-link { color: inherit; text-decoration: none; display: flex; flex-direction: column; transition: transform .15s ease, box-shadow .15s ease; }
    .card-link:hover { transform: translateY(-2px); box-shadow: var(--shadow-md); }
    .card.card-link:hover { color: inherit; }
    .card-summary { font-size:.92rem; color: var(--ink-soft); margin: .5rem 0 .35rem; line-height:1.45; font-weight: 500; }
    .card-response { font-size:.85rem; color: var(--ink-muted); margin: 0 0 .35rem; line-height: 1.4; font-style: italic; }
    .card-go { color: var(--accent-ink); font-weight: 500; }
    .card-meta { font-size: .78rem; color: var(--ink-muted); }
    .card .domain-chip { margin-bottom: .35rem; }
    .card-tags { display: flex; flex-wrap: wrap; gap: .25rem; margin: .35rem 0; }
    .card-tag {
      display: inline-block;
      padding: .1rem .55rem;
      border-radius: 999px;
      background: var(--bg-soft);
      border: 1px solid var(--border);
      color: var(--ink-soft);
      font-size: .7rem;
      line-height: 1.4;
    }
    .card-media { position: relative; }
    .card-delete {
      position: absolute;
      top: .5rem;
      right: .5rem;
      width: 32px;
      height: 32px;
      border-radius: 50%;
      border: none;
      background: rgba(20, 20, 20, .55);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      color: #fff;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      opacity: 0;
      transform: scale(.92);
      transition: opacity .15s ease, transform .15s ease, background .15s ease;
      z-index: 2;
      padding: 0;
    }
    .card-delete svg { width: 16px; height: 16px; display: block; }
    .card:hover .card-delete,
    .card:focus-within .card-delete,
    .card-delete:focus-visible { opacity: 1; transform: scale(1); }
    .card-delete:hover { background: #b53b32; }
    .card-delete:active { transform: scale(.92); }
    @media (hover: none) {
      .card-delete { opacity: .85; transform: scale(1); }
    }
  </style>

  ${data.isSignedIn ? `<script>
    (function() {
      var msg = ${JSON.stringify(tx("captures.deleteConfirm", lang))};
      var failMsg = ${JSON.stringify(tx("captures.deleteFailed", lang))};
      document.addEventListener('click', async function(e) {
        var btn = e.target.closest && e.target.closest('.card-delete');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        var id = btn.getAttribute('data-delete-id');
        if (!id) return;
        if (!window.confirm(msg)) return;
        btn.disabled = true;
        try {
          var res = await fetch('/api/interactions/delete', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [id] }),
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var card = btn.closest('.card');
          if (card) {
            card.style.transition = 'opacity .25s ease, transform .25s ease';
            card.style.opacity = '0';
            card.style.transform = 'scale(.96)';
            setTimeout(function() { card.remove(); }, 260);
          }
        } catch (err) {
          btn.disabled = false;
          window.alert(failMsg);
        }
      });
    })();
  </script>` : ""}
  `;
  return layout({
    title: query ? `"${query}" — Interactions` : "Interactions — MuseIQ",
    active: "list",
    body,
    currentUser: data.currentUser,
    isSignedIn: data.isSignedIn,
    lang,
  });
}

export function renderAdminLogin(opts: { error?: string } = {}): string {
  const err = opts.error ? `<p class="form-error" role="alert">${escapeHtml(opts.error)}</p>` : "";
  const body = `
  <section class="error-screen">
    <div class="container error-inner" style="max-width:420px;">
      <p class="eyebrow">Admin</p>
      <h1>Sign in</h1>
      <p class="muted">Enter the admin password to manage the archive.</p>
      ${err}
      <form method="POST" action="/admin/login" class="search" style="display:flex;gap:.5rem;margin-top:1rem;">
        <input type="password" name="password" placeholder="Password" autocomplete="current-password" required autofocus aria-label="Admin password" style="flex:1;" />
        <button type="submit" class="btn btn-primary">Sign in</button>
      </form>
    </div>
  </section>`;
  return layout({ title: "Admin — MuseIQ", body });
}

export function renderAdminList(data: {
  interactions: InteractionRow[];
  page: number;
  totalPages: number;
  count: number;
  query: string;
  hasPrev: boolean;
  hasNext: boolean;
}): string {
  const { interactions, page, totalPages, count, query, hasPrev, hasNext } = data;

  const cards = interactions.length
    ? interactions
        .map((it) => {
          const src = "/media/" + it.image.split("/").map(encodeURIComponent).join("/");
          const full = escapeHtml(it.response ?? "");
          const date = escapeHtml(it.date ?? "");
          const id = escapeHtml(it.id);
          const domain = it.primary_domain ?? null;
          const status = it.analysis_status ?? "pending";
          const childSummary = it.child_summary ?? "";
          const domainEmoji = domain
            ? ({ history: "🏺", art: "🎨", science: "🦖", tech: "⚙️", technology: "⚙️", culture: "🌍" }[domain] ?? "")
            : "";
          const statusBadge = (() => {
            const map: Record<string, string> = {
              done: "background:#dcfce7;color:#166534;border-color:#86efac;",
              running: "background:#fef3c7;color:#854d0e;border-color:#fcd34d;",
              pending: "background:#e2e8f0;color:#475569;border-color:#cbd5e1;",
              failed: "background:#fee2e2;color:#991b1b;border-color:#fca5a5;",
              skipped: "background:#f1f5f9;color:#64748b;border-color:#cbd5e1;",
            };
            const css = map[status] ?? map.pending;
            return `<span class="status-chip" style="${css}">${escapeHtml(status)}</span>`;
          })();
          const wikiLink = `/wiki/default/exhibits/${encodeURIComponent(it.id)}`;
          return `
      <label class="card admin-card" data-admin-card>
        <div class="card-media">
          <input type="checkbox" name="ids" value="${id}" class="admin-check" data-admin-check aria-label="Select for deletion or re-ingest" />
          <img src="${src}" alt="Exhibit response" loading="lazy" decoding="async" />
        </div>
        <div class="card-body">
          <div class="card-chips">
            ${domain ? `<span class="domain-chip">${domainEmoji} ${escapeHtml(domain)}</span>` : ""}
            ${statusBadge}
          </div>
          ${childSummary ? `<p class="card-summary">${escapeHtml(childSummary)}</p>` : ""}
          <p class="card-response">${full || '<span class="muted">(no description)</span>'}</p>
          <p class="card-meta">
            <time datetime="${date}">${escapeHtml(formatDate(it.date))}</time>
            ${status === "done" ? ` · <a href="${wikiLink}" onclick="event.stopPropagation();">open wiki →</a>` : ""}
          </p>
        </div>
      </label>`;
        })
        .join("")
    : `<div class="empty">
        <h3>${query ? "No matching interactions" : "No interactions yet"}</h3>
        <p>${
          query
            ? `Nothing matches "${escapeHtml(query)}".`
            : "Once the iOS app submits interactions, they will appear here."
        }</p>
      </div>`;

  const win = 2;
  const start = Math.max(1, page - win);
  const end = Math.min(totalPages, page + win);
  const windowPages: number[] = [];
  for (let i = start; i <= end; i++) windowPages.push(i);

  const qp = (p: number) =>
    `?page=${p}${query ? `&q=${encodeURIComponent(query)}` : ""}`;

  const pagination =
    totalPages > 1
      ? `
      <nav class="pagination" aria-label="Pagination">
        ${hasPrev ? `<a href="${qp(page - 1)}" class="page-link" rel="prev"><span data-lang="en">← Prev</span><span data-lang="zh-CN">← 上一页</span><span data-lang="zh-TW">← 上一頁</span><span data-lang="es">← Anterior</span></a>` : `<span class="page-link disabled"><span data-lang="en">← Prev</span><span data-lang="zh-CN">← 上一页</span><span data-lang="zh-TW">← 上一頁</span><span data-lang="es">← Anterior</span></span>`}
        ${start > 1 ? `<a href="${qp(1)}" class="page-link">1</a>${start > 2 ? '<span class="gap" aria-hidden="true">…</span>' : ""}` : ""}
        ${windowPages.map((i) => i === page ? `<span class="page-link active" aria-current="page">${i}</span>` : `<a href="${qp(i)}" class="page-link">${i}</a>`).join("")}
        ${end < totalPages ? `${end < totalPages - 1 ? '<span class="gap" aria-hidden="true">…</span>' : ""}<a href="${qp(totalPages)}" class="page-link">${totalPages}</a>` : ""}
        ${hasNext ? `<a href="${qp(page + 1)}" class="page-link" rel="next"><span data-lang="en">Next →</span><span data-lang="zh-CN">下一页 →</span><span data-lang="zh-TW">下一頁 →</span><span data-lang="es">Siguiente →</span></a>` : `<span class="page-link disabled"><span data-lang="en">Next →</span><span data-lang="zh-CN">下一页 →</span><span data-lang="zh-TW">下一頁 →</span><span data-lang="es">Siguiente →</span></span>`}
      </nav>`
      : "";

  const body = `
  <section class="list">
    <div class="container">
      <header class="list-header">
        <div class="list-title">
          <p class="eyebrow">Admin</p>
          <h1>Manage interactions</h1>
          <p class="muted">${count.toLocaleString()} ${count === 1 ? "entry" : "entries"}${query ? ` matching "${escapeHtml(query)}"` : ""}. Deleting removes the row from D1 and the file from R2.</p>
        </div>
        <div style="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;">
          <form class="search" method="get" action="/admin/photos" role="search">
            <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input type="search" name="q" value="${escapeHtml(query)}" placeholder="Search responses…" aria-label="Search responses" autocomplete="off" />
            ${query ? `<a class="search-clear" href="/admin/photos" aria-label="Clear search">×</a>` : ""}
            <button type="submit" class="btn btn-primary btn-sm">Search</button>
          </form>
          <a class="btn btn-ghost btn-sm" href="/admin/lint/default" title="Wiki health check">Lint</a>
          <a class="btn btn-ghost btn-sm" href="/wiki/default/index" title="Browse the wiki">Wiki</a>
          <a class="btn btn-ghost btn-sm" href="/wiki/demo/_search" title="Search the wiki">Search the wiki</a>
          <form method="POST" action="/admin/ingest-all-pending" onsubmit="return confirm('Run AI ingest on all pending/failed interactions? Uses DeepSeek quota.');">
            <button type="submit" class="btn btn-ghost btn-sm" title="Drain pending+failed into the ingest queue">Ingest all pending</button>
          </form>
          <form method="POST" action="/admin/logout">
            <button type="submit" class="btn btn-ghost btn-sm">Sign out</button>
          </form>
        </div>
      </header>

      <form method="POST" action="/admin/delete" id="bulk-delete-form" data-bulk-form>
        <input type="hidden" name="page" value="${page}" />
        <input type="hidden" name="q" value="${escapeHtml(query)}" />

        <div class="bulk-bar" style="position:sticky;top:0;z-index:10;display:flex;gap:1rem;align-items:center;flex-wrap:wrap;padding:.75rem 1rem;margin:0 0 1rem;background:var(--bg-elev,#fff);border:1px solid var(--border,#e5e7eb);border-radius:.75rem;box-shadow:0 1px 2px rgba(0,0,0,.04);">
          <label style="display:flex;align-items:center;gap:.5rem;cursor:pointer;">
            <input type="checkbox" data-bulk-all />
            <span>Select all on this page</span>
          </label>
          <span class="muted" data-bulk-count>0 selected</span>
          <span style="flex:1;"></span>
          <button type="submit" formaction="/admin/ingest-batch" class="btn btn-sm" data-bulk-ingest disabled style="background:#0ea5e9;color:#fff;border-color:#0ea5e9;opacity:.55;" title="Run AI ingest for selected">Re-ingest</button>
          <button type="submit" class="btn btn-sm" data-bulk-submit disabled style="background:#c0392b;color:#fff;border-color:#c0392b;opacity:.55;">Delete selected</button>
        </div>

        <style>
          .admin-card { position: relative; cursor: pointer; }
          .admin-card .admin-check {
            position: absolute; top: .5rem; left: .5rem; z-index: 2;
            width: 1.4rem; height: 1.4rem;
            accent-color: #c0392b;
            background: rgba(255,255,255,.92);
            border-radius: .25rem;
            box-shadow: 0 1px 3px rgba(0,0,0,.25);
            cursor: pointer;
          }
          .admin-card.is-selected { outline: 3px solid #c0392b; outline-offset: 2px; }
          .card-chips { display:flex; gap:.4rem; flex-wrap:wrap; margin-bottom:.4rem; }
          .domain-chip, .status-chip { display:inline-block; padding:.1rem .5rem; border-radius:999px; font-size:.7rem; border:1px solid; background:#f1f5f9; color:#334155; border-color:#cbd5e1; }
          .domain-chip { background:#ecfeff; border-color:#a5f3fc; color:#155e75; }
          .card-summary { font-size:.85rem; color:#475569; margin:.25rem 0 .5rem; line-height:1.4; }
        </style>

        <div class="grid">${cards}</div>
      </form>

      ${pagination}
    </div>
  </section>

  <script>
  (function () {
    var form = document.getElementById('bulk-delete-form');
    if (!form) return;
    var all = form.querySelector('[data-bulk-all]');
    var countEl = form.querySelector('[data-bulk-count]');
    var submitBtn = form.querySelector('[data-bulk-submit]');
    var ingestBtn = form.querySelector('[data-bulk-ingest]');
    var checks = form.querySelectorAll('[data-admin-check]');
    var pendingAction = null;

    function refresh() {
      var n = 0;
      checks.forEach(function (c) {
        if (c.checked) n++;
        var card = c.closest('[data-admin-card]');
        if (card) card.classList.toggle('is-selected', c.checked);
      });
      countEl.textContent = n + ' selected';
      [submitBtn, ingestBtn].forEach(function (b) {
        if (!b) return;
        b.disabled = n === 0;
        b.style.opacity = n === 0 ? '.55' : '1';
      });
      if (all) all.checked = n > 0 && n === checks.length;
    }

    if (all) {
      all.addEventListener('change', function () {
        checks.forEach(function (c) { c.checked = all.checked; });
        refresh();
      });
    }
    checks.forEach(function (c) {
      c.addEventListener('change', refresh);
      c.addEventListener('click', function (e) { e.stopPropagation(); });
    });

    // remember which button kicked off the submit so we can show the right confirm
    [submitBtn, ingestBtn].forEach(function (b) {
      if (!b) return;
      b.addEventListener('click', function () {
        pendingAction = b === ingestBtn ? 'ingest' : 'delete';
      });
    });

    form.addEventListener('submit', function (e) {
      var n = form.querySelectorAll('[data-admin-check]:checked').length;
      if (n === 0) { e.preventDefault(); return false; }
      var msg;
      if (pendingAction === 'ingest') {
        msg = 'Re-run AI ingest on ' + n + ' photo' + (n === 1 ? '' : 's') + '? (uses DeepSeek API quota)';
      } else {
        msg = 'Delete ' + n + ' photo' + (n === 1 ? '' : 's') + ' permanently? This cannot be undone.';
      }
      if (!confirm(msg)) { e.preventDefault(); return false; }
    });
    refresh();
  })();
  </script>
  `;
  return layout({
    title: query ? `"${query}" — Admin` : "Admin — MuseIQ",
    body,
  });
}

export function renderError(message: string, chrome: ChromeOpts = {}): string {
  const lang: Lang = chrome.lang ?? "en";
  const body = `
  <section class="error-screen">
    <div class="container error-inner">
      <h1>${tx("error.title", lang)}</h1>
      <pre class="error-detail">${escapeHtml(message)}</pre>
      <a class="btn btn-primary" href="${linkPath(lang, "/")}">← ${tx("error.backHome", lang)}</a>
    </div>
  </section>`;
  return layout({ title: `${tx("error.title", lang)} — MuseIQ`, body, ...chrome });
}

// ───────────────────────────── Wiki render ─────────────────────────────

function stripFrontmatter(body: string): string {
  const m = body.match(/^---\s*\n[\s\S]*?\n---\s*\n?([\s\S]*)$/);
  return m ? m[1] : body;
}

// "What Wikipedia says": the verified counterpart to the AI-written page.
// Rendered in the reader's language only; a page view reads our cached copy
// and never contacts Wikimedia. Chinese text is tagged data-lang="zh" so the
// Traditional-Chinese converter in main.js picks it up.
function renderSourceCard(opts: {
  user: string;
  entity: EntityData | null;
  sameItem: Array<{ path: string; title: string; kind: string; frontmatter_json: string | null }>;
  pageTitle: string;
  lang: Lang;
}): string {
  const { entity, lang, user } = opts;
  if (!entity) return "";
  const zh = lang === "zh-CN" || lang === "zh-TW";
  const zhAttr = zh ? ' data-lang="zh"' : "";
  const picked = summaryFor(entity, lang);
  const label = labelFor(entity.labels, lang) ?? opts.pageTitle;
  const description = labelFor(entity.descriptions, lang);

  const factRows = entity.facts.slice(0, 9).map((f) => {
    let value: string;
    if ("time" in f) value = formatWdTime(f.time, lang);
    else if ("items" in f) value = f.items.map((i) => labelFor(i.labels, lang)).filter(Boolean).join(zh ? "、" : ", ");
    else value = f.text;
    if (!value) return "";
    return `<div class="src-fact"><dt>${tx(`source.fact.${f.key}`, lang)}</dt><dd${"time" in f || "text" in f ? "" : zhAttr}>${escapeHtml(value)}</dd></div>`;
  }).filter(Boolean).join("");

  const also = (entity.aliases[zh ? "zh" : lang === "es" ? "es" : "en"] ?? []).filter((x) => x !== label).slice(0, 4);

  const siblings = opts.sameItem.map((p) => {
    let titleZh = "";
    try { titleZh = String(JSON.parse(p.frontmatter_json ?? "{}").title_zh ?? ""); } catch { /* none */ }
    const name = zh && titleZh ? `<span data-lang="zh">${escapeHtml(titleZh)}</span>` : escapeHtml(p.title);
    return `<li><a href="${linkPath(lang, `/wiki/${encodeURIComponent(user)}/${p.path.split("/").map(encodeURIComponent).join("/")}`)}">${name}</a> <span class="muted">· ${tx(`kindLabel.${p.kind}`, lang)}</span></li>`;
  }).join("");

  if (!picked && !factRows && !siblings) return "";
  const foreign = picked && ((zh && picked.wiki !== "zh") || (lang === "es" && picked.wiki !== "es"));
  return `
      <aside class="src-card" aria-label="${tx("source.title", lang)}">
        <header class="src-head">
          <h3>${ICON_BOOK} ${tx("source.title", lang)}</h3>
          <a class="src-badge" href="https://www.wikidata.org/wiki/${escapeHtml(entity.qid)}" rel="noopener external" target="_blank">${tx("source.verified", lang)} · ${escapeHtml(entity.qid)}</a>
        </header>
        <p class="src-name"><strong${zhAttr}>${escapeHtml(label)}</strong>${description ? ` <span class="muted"${zhAttr}>— ${escapeHtml(description)}</span>` : ""}</p>
        ${also.length ? `<p class="src-also muted">${tx("source.alsoKnown", lang)}: <span${zhAttr}>${escapeHtml(also.join(zh ? "、" : ", "))}</span></p>` : ""}
        ${picked ? `<blockquote class="src-extract" lang="${picked.wiki === "zh" ? "zh" : picked.wiki}"${picked.wiki === "zh" ? ' data-lang="zh"' : ""}>${escapeHtml(picked.summary.extract)}</blockquote>
        <p class="src-more">${foreign ? `<span class="muted">${tx("source.inEnglish", lang)} · </span>` : ""}<a href="${escapeHtml(picked.summary.url)}" rel="noopener external" target="_blank">${tx("source.readMore", lang)} ↗</a></p>` : ""}
        ${factRows ? `<h4>${tx("source.facts", lang)}</h4><dl class="src-facts">${factRows}</dl>` : ""}
        ${siblings ? `<h4>${tx("source.sameItem", lang)}</h4><ul class="src-siblings">${siblings}</ul>` : ""}
        <p class="src-license muted">${tx(picked ? "source.attribution" : "source.factsOnly", lang)}</p>
      </aside>
      <style>
        .src-card { margin: 2rem 0; padding: 1.25rem 1.4rem; background: var(--bg-elev); border: 1px solid var(--border); border-left: 4px solid var(--accent); border-radius: var(--radius); box-shadow: var(--shadow-sm); }
        .src-head { display: flex; align-items: center; justify-content: space-between; gap: .75rem; flex-wrap: wrap; margin-bottom: .6rem; }
        .src-head h3 { margin: 0; font-size: 1.1rem; display: flex; align-items: center; gap: .45rem; }
        .src-head h3 svg { width: 18px; height: 18px; color: var(--accent-ink); }
        .src-badge { font-size: .75rem; padding: .2rem .6rem; border-radius: 999px; background: var(--accent-soft); color: var(--accent-ink); white-space: nowrap; }
        .src-badge:hover { text-decoration: underline; }
        .src-name { margin: 0 0 .25rem; }
        .src-also { margin: 0 0 .5rem; font-size: .88rem; }
        .src-extract { margin: .75rem 0 .4rem; padding: 0 0 0 .9rem; border-left: 3px solid var(--border-strong); color: var(--ink-soft); line-height: 1.65; font-style: normal; }
        .src-more { margin: 0 0 .9rem; font-size: .9rem; }
        .src-more a { color: var(--accent-ink); text-decoration: underline; }
        .src-card h4 { margin: 1rem 0 .5rem; font-size: .8rem; letter-spacing: .08em; text-transform: uppercase; color: var(--ink-muted); }
        .src-facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: .5rem 1.25rem; margin: 0; }
        .src-fact { display: flex; flex-direction: column; min-width: 0; }
        .src-fact dt { font-size: .78rem; color: var(--ink-muted); }
        .src-fact dd { margin: 0; font-weight: 500; overflow-wrap: anywhere; }
        .src-siblings { margin: 0; padding-left: 1.1rem; }
        .src-license { margin: 1rem 0 0; font-size: .75rem; }
      </style>`;
}

const ICON_BOOK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;

export function renderWikiPage(opts: {
  user: string;
  page: WikiPageRow;
  imageSrc: string | null;
  inbound?: Array<{ path: string; title: string; kind: string; relation: string | null }>;
  photos?: InboundExhibit[];
  related?: CoOccurrence[];
  entity?: EntityData | null;       // Wikidata facts + Wikipedia summary, when linked
  sameItem?: Array<{ path: string; title: string; kind: string; frontmatter_json: string | null }>;
  currentUser?: string;
  isSignedIn?: boolean;
  lang?: Lang;
}): string {
  const { user, page, imageSrc } = opts;
  const inbound = opts.inbound ?? [];
  const photos = opts.photos ?? [];
  const related = opts.related ?? [];
  const lang: Lang = opts.lang ?? "en";
  const L = (path: string) => linkPath(lang, path);
  let fm: Record<string, unknown> = {};
  try {
    fm = page.frontmatter_json ? JSON.parse(page.frontmatter_json) : {};
  } catch { /* ignore */ }

  const domain = typeof fm.domain === "string" ? fm.domain : null;
  const secondary = Array.isArray(fm.secondary_domains)
    ? (fm.secondary_domains as string[])
    : [];
  const period = typeof fm.period === "string" ? fm.period : null;
  const place = typeof fm.place === "string" ? fm.place : null;
  const approxYear = typeof fm.approx_year === "number" ? fm.approx_year : null;
  const confidence = typeof fm.confidence === "number" ? fm.confidence : null;

  // Age-graded summaries — fall through to whatever exists. With
  // analysis_version >= 4 these come paired with `_zh` variants.
  const _en = (k: string): string | null => (typeof (fm as any)[k] === "string" ? (fm as any)[k] : null);
  const sum_5_7    = _en("summary_5_7");
  const sum_8_10   = _en("summary_8_10");
  const sum_11_13  = _en("summary_11_13");
  const sum_5_7_zh   = _en("summary_5_7_zh");
  const sum_8_10_zh  = _en("summary_8_10_zh");
  const sum_11_13_zh = _en("summary_11_13_zh");
  const hasAgeSummaries = !!(sum_5_7 || sum_8_10 || sum_11_13);
  // Bilingual summary text: paired EN/ZH spans when both available so the
  // [data-lang] CSS rule shows the right one. When only ONE language is
  // available (legacy ingest), render plain text so the user always sees
  // something — never an empty paragraph in the non-matching lang.
  function bilingualSummary(en: string | null, zh: string | null): string {
    if (en && zh) {
      return `<span data-lang="en">${escapeHtml(en)}</span>` +
             `<span data-lang="zh">${escapeHtml(zh)}</span>`;
    }
    if (en) return escapeHtml(en);
    if (zh) return escapeHtml(zh);
    return "";
  }

  const isExhibit = page.kind === "exhibit" || page.kind === "exhibit_unknown";
  const domainClass = domain ? `domain-${escapeHtml(domain)}` : "";

  // Strip the body's leading H1 + opening blockquote — we hoist them into
  // the hero so the body reads cleanly. Also strip frontmatter.
  const md = stripFrontmatter(page.body);
  const { quote: heroQuote, body: trimmedBody } = extractLeadingQuote(md);
  const html = renderMarkdown(stripLeadingHeading(trimmedBody, page.title));
  // Only filter the body by data-lang if the LLM produced both languages
  // (post-ANALYSIS_VERSION-4 ingest emits paired <div data-lang="en"> +
  // <div data-lang="zh"> blocks). For legacy single-language bodies the
  // inner divs handle hiding themselves; tagging the outer container would
  // wipe the whole page out in the non-matching lang. Untagged → shows in
  // any UI language.
  const isBilingualBody = /<div\s+data-lang="en"/i.test(md) && /<div\s+data-lang="zh"/i.test(md);
  const pageLangAttr = isBilingualBody ? "" : "";

  // Hero chips — strict diet: only the primary domain, plus a single
  // place/period summary line. No secondary-domain rainbow.
  const chips: string[] = [];
  if (domain) chips.push(`<span class="domain-chip">${DOMAIN_EMOJI[domain] ?? ""} ${escapeHtml(domain)}</span>`);
  // Combine period + year + place into a single human-readable subtitle
  const subtitleParts: string[] = [];
  if (approxYear !== null) subtitleParts.push(formatYear(approxYear));
  else if (period) subtitleParts.push(period.replace(/-/g, " "));
  if (place) subtitleParts.push(place.replace(/-/g, " "));
  const subtitle = subtitleParts.length
    ? `<p class="wiki-subtitle">${escapeHtml(subtitleParts.join(" · "))}</p>`
    : "";
  if (confidence !== null && confidence < 0.5) {
    chips.push(`<span class="domain-chip" style="background:#FEF3C7;border-color:#FCD34D;color:#854D0E;">low confidence ${confidence.toFixed(2)}</span>`);
  }

  // Reading-level switcher: single thin row, no card. The selected band's
  // summary becomes the hero blockquote.
  const bands: Array<{ key: "5_7" | "8_10" | "11_13"; label: string; en: string | null; zh: string | null }> = [
    { key: "5_7",   label: "5–7",   en: sum_5_7,   zh: sum_5_7_zh   },
    { key: "8_10",  label: "8–10",  en: sum_8_10,  zh: sum_8_10_zh  },
    { key: "11_13", label: "11–13", en: sum_11_13, zh: sum_11_13_zh },
  ];
  const available = bands.filter((b) => b.en || b.zh);
  const defaultBand = available.find((b) => b.key === "8_10")?.key ?? available[0]?.key;
  const _defaultEntry = available.find((b) => b.key === defaultBand);
  const ageBlock = hasAgeSummaries ? `
    <p class="wiki-summary" data-summary-host>${bilingualSummary(_defaultEntry?.en ?? null, _defaultEntry?.zh ?? null)}</p>
    <div class="wiki-age-row" data-age-toggle>
      <span class="wiki-age-label">${ti("wiki.readingLevel")}</span>
      ${available.map((b) => `<button type="button" data-band="${b.key}" class="wiki-age-tab${b.key === defaultBand ? " is-active" : ""}" aria-selected="${b.key === defaultBand}">${b.label}</button>`).join("")}
      ${available.map((b) => `<template data-band-text="${b.key}" data-band-en="${escapeHtml(b.en ?? "")}" data-band-zh="${escapeHtml(b.zh ?? "")}"></template>`).join("")}
    </div>` : (heroQuote ? `<p class="wiki-summary">${escapeHtml(heroQuote)}</p>` : "");

  const actions = isExhibit ? `
    <div class="wiki-actions" role="toolbar" aria-label="Page actions">
      <a href="${L(`/wiki/${encodeURIComponent(user)}/_ask?about=${encodeURIComponent(page.path)}`)}" class="btn btn-primary">💬 ${ti("wiki.askButton")}</a>
      <a href="${L(`/wiki/${encodeURIComponent(user)}/_quiz?p=${encodeURIComponent(page.path)}`)}" class="btn btn-ghost btn-sm">📝 ${ti("wiki.quizButton")}</a>
      <a href="${L(`/wiki/${encodeURIComponent(user)}/_compare?a=${encodeURIComponent(page.path)}`)}" class="btn btn-ghost btn-sm">🔀 ${ti("wiki.compareButton")}</a>
    </div>` : `
    <div class="wiki-actions" role="toolbar" aria-label="Page actions">
      <a href="${L(`/wiki/${encodeURIComponent(user)}/_ask?about=${encodeURIComponent(page.path)}`)}" class="btn btn-ghost btn-sm">💬 ${ti("wiki.askButton")}</a>
    </div>`;

  // Place pages get an inline mini-map. Pulls lat/lon from frontmatter if
  // present; falls back to nothing if missing.
  let placeMapHtml = "";
  if (page.kind === "place" || page.kind === "civilization") {
    let fmLat: number | null = null;
    let fmLon: number | null = null;
    try {
      const f = page.frontmatter_json ? JSON.parse(page.frontmatter_json) : {};
      if (typeof f.lat === "number") fmLat = f.lat;
      if (typeof f.lon === "number") fmLon = f.lon;
    } catch { /* ignore */ }
    if (fmLat !== null && fmLon !== null) {
      placeMapHtml = `
      <section class="wiki-map" aria-label="Where this is on the map">
        <h3>📍 ${ti("wiki.onMap")}</h3>
        <div id="wiki-place-map" data-lat="${fmLat}" data-lon="${fmLon}" data-title="${escapeHtml(page.title)}"></div>
      </section>
      <link rel="stylesheet" href="/static/vendor/leaflet/leaflet.css" />
      <script src="/static/vendor/leaflet/leaflet.js"></script>
      <script>
        (function () {
          var el = document.getElementById('wiki-place-map');
          if (!el || typeof L === 'undefined') return;
          var lat = parseFloat(el.dataset.lat);
          var lon = parseFloat(el.dataset.lon);
          if (!isFinite(lat) || !isFinite(lon)) return;
          var m = L.map(el, { scrollWheelZoom: false }).setView([lat, lon], 5);
          L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap contributors',
            maxZoom: 18,
          }).addTo(m);
          L.marker([lat, lon]).addTo(m).bindPopup(el.dataset.title || '').openPopup();
        })();
      </script>`;
    }
  }

  // 2-hop co-occurrence strip — entities that share exhibits with this one
  // even if the LLM didn't link them directly.
  const relatedHtml = related.length
    ? `
    <aside class="wiki-related" aria-label="Often appears with">
      <h3>${ti("wiki.oftenWith")} <span class="muted">— ${ti("wiki.inYourCaptures")}</span></h3>
      <div class="wiki-related-row">
        ${related.map((r) => {
          const href = L(`/wiki/${encodeURIComponent(user)}/${r.path.split("/").map(encodeURIComponent).join("/")}`);
          return `<a class="wiki-related-chip" href="${href}">
            <span class="wiki-related-kind">${escapeHtml(r.kind)}</span>
            <strong>${escapeHtml(r.title)}</strong>
            <span class="wiki-related-w" title="${r.weight} shared exhibit${r.weight === 1 ? "" : "s"}">×${r.weight}</span>
          </a>`;
        }).join("")}
      </div>
    </aside>`
    : "";

  const inboundHtml = inbound.length
    ? `
    <aside class="wiki-inbound" aria-label="Pages that link here">
      <h3>${ti("wiki.whereSeen")} <span class="muted">(${inbound.length})</span></h3>
      <ul>
        ${inbound.map((l) => {
          const href = L(`/wiki/${encodeURIComponent(user)}/${l.path.split("/").map(encodeURIComponent).join("/")}`);
          const rel = l.relation ? `<span class="rel-tag">${escapeHtml(l.relation)}</span>` : "";
          return `<li><a href="${href}">${escapeHtml(l.title)}</a> <span class="muted">· ${escapeHtml(l.kind)}</span>${rel}</li>`;
        }).join("")}
      </ul>
    </aside>`
    : "";

  // Photo gallery — only meaningful on entity pages with inbound exhibits.
  // Capped at 12 visible by default; "Show all" expands inline.
  const GALLERY_INITIAL = 12;
  const galleryHtml = photos.length
    ? `
    <section class="wiki-gallery" aria-label="Photos from your captures">
      <header class="wiki-gallery-head">
        <h3>📸 ${ti("wiki.photos")} <span class="muted">(${photos.length})</span></h3>
        ${photos.length > GALLERY_INITIAL
          ? `<button type="button" class="btn btn-ghost btn-sm" data-gallery-toggle>
              <span data-lang="en">Show all ${photos.length}</span>
              <span data-lang="zh-CN">显示全部 ${photos.length}</span>
              <span data-lang="zh-TW">顯示全部 ${photos.length}</span><span data-lang="es">Mostrar las ${photos.length}</span>
            </button>`
          : ""}
      </header>
      <div class="wiki-gallery-grid" data-gallery-grid>
        ${photos.map((p, i) => {
          const src = "/media/" + p.image.split("/").map(encodeURIComponent).join("/");
          const href = L(`/wiki/${encodeURIComponent(user)}/exhibits/${encodeURIComponent(p.exhibit_id)}`);
          const dom = p.primary_domain ?? "";
          const tip = (p.title || "").trim();
          return `<a class="wiki-thumb${i >= GALLERY_INITIAL ? " is-extra" : ""} domain-${escapeHtml(dom)}"
                     href="${href}"
                     data-lightbox-trigger
                     data-src="${src}"
                     data-caption="${escapeHtml(tip)}"
                     data-href="${href}"
                     title="${escapeHtml(tip)}"${i >= GALLERY_INITIAL ? ' hidden' : ''}>
            <img src="${src}" alt="${escapeHtml(tip)}" loading="lazy" decoding="async" />
            <span class="wiki-thumb-cap">${escapeHtml(tip)}</span>
          </a>`;
        }).join("")}
      </div>
    </section>`
    : "";

  const imageHtml = imageSrc
    ? `<figure class="wiki-hero-img">
        <a href="${imageSrc}" data-lightbox-trigger data-src="${imageSrc}" data-caption="${escapeHtml(page.title)}" aria-label="Enlarge photo">
          <img src="${imageSrc}" alt="${escapeHtml(page.title)}" />
        </a>
      </figure>`
    : "";

  const body = `
  <section class="wiki ${domainClass}">
    <div class="wiki-hero">
      <div class="container wiki-container">
        <nav class="wiki-breadcrumb" aria-label="Breadcrumb">
          <a href="${L(`/wiki/${encodeURIComponent(user)}/index`)}">${escapeHtml(user)}${ti("wiki.userWikiSuffix")}</a>
          <span aria-hidden="true">›</span>
          <span>${ti(`kindLabel.${page.kind}`)}</span>
        </nav>
        <div class="wiki-hero-grid">
          ${imageHtml}
          <div class="wiki-hero-text">
            ${chips.length ? `<div class="chips">${chips.join("")}</div>` : ""}
            <h1>${(() => {
              const titleZh = typeof fm.title_zh === "string" && fm.title_zh.trim() ? fm.title_zh : "";
              if (titleZh) {
                return `<span data-lang="en">${escapeHtml(page.title)}</span>` +
                       `<span data-lang="zh">${escapeHtml(titleZh)}</span>`;
              }
              return escapeHtml(page.title);
            })()}</h1>
            ${subtitle}
            ${ageBlock}
            ${actions}
          </div>
        </div>
      </div>
    </div>
    <div class="container wiki-container">
      <article class="wiki-body"${pageLangAttr}>
        ${html}
      </article>
      ${renderSourceCard({ user, entity: opts.entity ?? null, sameItem: opts.sameItem ?? [], pageTitle: page.title, lang })}
      ${placeMapHtml}
      ${galleryHtml}
      ${relatedHtml}
      ${inboundHtml}
      <details class="wiki-meta">
        <summary>${ti("wiki.pageInfo")} <span class="muted">${ti("wiki.forGrownups")}</span></summary>
        <p class="muted">${ti("wiki.lastUpdated")} · ${escapeHtml(formatDate(page.updated_at))} · ${page.outbound_links} ${ti("wiki.outboundLinks")} · ${page.inbound_links} ${ti("wiki.inboundLinks")} · ${ti("wiki.path")} <code>${escapeHtml(page.path)}</code></p>
      </details>
    </div>
  </section>
  <style>
    .wiki-container { max-width: 880px; padding-top: 1.5rem; padding-bottom: 3rem; }
    .wiki-hero {
      background:
        linear-gradient(180deg, color-mix(in srgb, var(--d-active, var(--primary)) 8%, var(--bg)) 0%, var(--bg) 100%);
      padding: 1.25rem 0 2rem;
      border-bottom: 1px solid var(--border);
    }
    .wiki-hero .wiki-container { padding-top: .25rem; padding-bottom: .25rem; }
    .wiki-breadcrumb { font-size:.82rem; color: var(--ink-muted); display:flex; gap:.4rem; flex-wrap:wrap; margin-bottom: 1rem; }
    .wiki-breadcrumb a { color: inherit; }
    .wiki-hero-grid {
      display: grid;
      grid-template-columns: minmax(0, 360px) 1fr;
      gap: 2rem;
      align-items: start;
    }
    .wiki-hero-img { margin: 0; }
    .wiki-hero-img a {
      display: block;
      cursor: zoom-in;
      border-radius: var(--radius-lg);
      overflow: hidden;
      box-shadow: var(--shadow-md);
      transition: transform .15s ease;
    }
    .wiki-hero-img a:hover { transform: scale(1.01); }
    .wiki-hero-img img {
      width: 100%;
      aspect-ratio: 4/3;
      object-fit: cover;
      display: block;
    }
    .wiki-hero-text h1 {
      font-family: 'Fraunces', serif;
      font-size: clamp(1.6rem, 3vw, 2.1rem);
      margin: .25rem 0 .35rem;
      color: var(--ink);
      letter-spacing: -.01em;
    }
    .wiki-subtitle {
      font-size: .92rem;
      color: var(--ink-muted);
      margin: 0 0 1rem;
      letter-spacing: 0.02em;
      text-transform: capitalize;
    }
    .chips { display:flex; flex-wrap:wrap; gap:.4rem; margin: 0 0 .35rem; }
    .wiki-summary {
      font-size: 1.05rem;
      line-height: 1.6;
      color: var(--ink);
      margin: 0 0 1rem;
      max-width: 60ch;
      font-weight: 450;
    }
    .wiki-age-row {
      display: inline-flex;
      align-items: center;
      gap: .35rem;
      flex-wrap: wrap;
      margin: 0 0 1.25rem;
      padding: .25rem .35rem .25rem .65rem;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: 999px;
      font-size: .78rem;
    }
    .wiki-age-label { color: var(--ink-muted); font-weight: 500; padding-right: .15rem; }
    .wiki-age-tab {
      padding: .2rem .6rem;
      border-radius: 999px;
      border: none;
      background: transparent;
      color: var(--ink-muted);
      font-size: .8rem;
      font-weight: 500;
      cursor: pointer;
      font-family: inherit;
      transition: background .15s, color .15s;
    }
    .wiki-age-tab:hover { color: var(--ink); }
    .wiki-age-tab.is-active {
      background: var(--primary);
      color: #FFFDF8;
    }
    .wiki-actions { display:flex; gap:.5rem; flex-wrap:wrap; margin-top: .25rem; }
    .wiki-actions .btn-primary {
      padding: .65rem 1.15rem;
      font-size: .95rem;
    }

    .wiki-body { font-size: 1.02rem; line-height: 1.7; color: var(--ink); }
    .wiki-body h1 { display: none; } /* already in hero */
    .wiki-body h2 {
      margin: 2.25rem 0 .75rem;
      font-family: 'Fraunces', serif;
      font-size: 1.3rem;
      color: var(--primary);
      letter-spacing: -.005em;
    }
    .wiki-body h2::before {
      content: "";
      display: inline-block;
      width: 1.4rem;
      height: 2px;
      background: var(--d-active, var(--accent));
      margin-right: .65rem;
      vertical-align: middle;
      border-radius: 2px;
    }
    .wiki-body h3 { margin-top: 1.5rem; font-size: 1.05rem; color: var(--ink); }
    .wiki-body p { margin: 0 0 1rem; color: var(--ink); max-width: 70ch; }
    .wiki-body blockquote {
      border-left: 3px solid var(--d-active, var(--accent));
      margin: 1.25rem 0;
      padding: .35rem 1rem;
      color: var(--ink);
      font-style: italic;
      background: color-mix(in srgb, var(--d-active, var(--accent)) 7%, var(--bg-elev));
      border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
    }
    .wiki-body ul, .wiki-body ol { padding-left: 1.25rem; margin: .25rem 0 1rem; max-width: 70ch; }
    .wiki-body li { margin: .35rem 0; color: var(--ink); }
    .wiki-body ul li.task { list-style: none; margin-left: -1.25rem; }
    .wiki-body a {
      color: var(--primary-ink);
      text-decoration: underline;
      text-decoration-thickness: 1px;
      text-underline-offset: 3px;
      text-decoration-color: color-mix(in srgb, var(--primary) 40%, transparent);
    }
    .wiki-body a:hover { color: var(--primary); text-decoration-color: var(--primary); }

    .wiki-map {
      margin: 2rem 0 0;
      padding: 1rem 1.25rem 1.25rem;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-sm);
    }
    .wiki-map h3 {
      margin: 0 0 .75rem;
      font-size: 1.05rem;
      font-family: 'Fraunces', serif;
      color: var(--primary);
    }
    .wiki-map > div {
      height: 320px;
      border-radius: var(--radius);
      overflow: hidden;
      border: 1px solid var(--border);
    }

    .wiki-gallery {
      margin: 2.5rem 0 1rem;
      padding: 1.25rem 1.25rem 1rem;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-sm);
    }
    .wiki-gallery-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 1rem;
      flex-wrap: wrap;
      margin-bottom: 1rem;
    }
    .wiki-gallery-head h3 {
      margin: 0;
      font-size: 1.05rem;
      font-family: 'Fraunces', serif;
      color: var(--primary);
    }
    .wiki-gallery-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
      gap: .65rem;
    }
    .wiki-thumb {
      position: relative;
      aspect-ratio: 1 / 1;
      display: block;
      border-radius: var(--radius);
      overflow: hidden;
      background: var(--bg-soft);
      box-shadow: var(--shadow-sm);
      transition: transform .18s var(--ease), box-shadow .18s var(--ease);
      text-decoration: none;
      color: inherit;
      isolation: isolate;
      cursor: zoom-in;
    }
    .wiki-thumb img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      transition: transform .35s var(--ease);
    }
    .wiki-thumb:hover { transform: translateY(-2px); box-shadow: var(--shadow-md); color: inherit; }
    .wiki-thumb:hover img { transform: scale(1.04); }
    .wiki-thumb::after {
      /* domain-tinted top edge so a wall of photos still has subtle category cues */
      content: "";
      position: absolute;
      inset: 0 0 auto 0;
      height: 4px;
      background: var(--d-active, var(--primary));
      opacity: .65;
      z-index: 1;
    }
    .wiki-thumb-cap {
      position: absolute;
      left: 0; right: 0; bottom: 0;
      padding: .55rem .65rem .5rem;
      font-size: .78rem;
      line-height: 1.25;
      color: #FFFDF8;
      background: linear-gradient(180deg, rgba(15, 22, 32, 0) 0%, rgba(15, 22, 32, 0.78) 80%);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      opacity: 0;
      transition: opacity .18s ease;
      pointer-events: none;
    }
    .wiki-thumb:hover .wiki-thumb-cap,
    .wiki-thumb:focus-visible .wiki-thumb-cap { opacity: 1; }
    @media (max-width: 600px) {
      .wiki-gallery-grid { grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: .5rem; }
      .wiki-thumb-cap { opacity: 1; }
    }

    .wiki-related {
      margin-top: 2rem;
      padding: 1rem 1.25rem;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--bg-elev);
    }
    .wiki-related h3 {
      margin: 0 0 .85rem;
      font-size: 1rem;
      font-family: 'Fraunces', serif;
      color: var(--primary);
    }
    .wiki-related-row { display: flex; flex-wrap: wrap; gap: .5rem; }
    .wiki-related-chip {
      display: inline-flex;
      align-items: center;
      gap: .4rem;
      padding: .4rem .7rem .4rem .55rem;
      border-radius: 999px;
      background: var(--bg-soft);
      border: 1px solid var(--border);
      color: var(--ink);
      font-size: .88rem;
      transition: background .15s, border-color .15s, transform .15s;
    }
    .wiki-related-chip:hover {
      background: var(--primary-soft);
      border-color: color-mix(in srgb, var(--primary) 35%, transparent);
      transform: translateY(-1px);
      color: var(--primary-ink);
    }
    .wiki-related-kind {
      font-size: .65rem;
      letter-spacing: .04em;
      text-transform: uppercase;
      color: var(--ink-muted);
      padding: 0 .35rem;
      border-radius: 4px;
      background: var(--bg-elev);
      border: 1px solid var(--border);
    }
    .wiki-related-w {
      font-size: .72rem;
      color: var(--accent-ink);
      font-variant-numeric: tabular-nums;
      padding-left: .15rem;
    }

    .wiki-inbound {
      margin-top: 2rem;
      padding: 1rem 1.25rem;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--bg-elev);
    }
    .wiki-inbound h3 { margin: 0 0 .75rem; font-size: 1rem; color: var(--primary); }
    .wiki-inbound ul { list-style: none; padding: 0; margin: 0; display: grid; gap: .35rem; }
    .wiki-inbound li { font-size: .92rem; }
    .wiki-inbound .rel-tag { display: inline-block; margin-left: .35rem; padding: 0 .4rem; border-radius: 4px; background: var(--accent-soft); font-size: .7rem; color: var(--accent-ink); }
    .wiki-meta { margin-top: 2.5rem; }
    .wiki-meta summary { cursor: pointer; color: var(--ink-muted); font-size: .85rem; }
    .wiki-meta summary:hover { color: var(--ink-soft); }
    .wiki-meta p { margin-top: .5rem; font-size: .82rem; }

    @media (max-width: 760px) {
      .wiki-hero-grid { grid-template-columns: 1fr; gap: 1rem; }
      .wiki-hero-img img { aspect-ratio: 16/10; }
      .wiki-hero-text h1 { font-size: 1.55rem; }
    }
  </style>
  <script>
  (function () {
    var box = document.querySelector('[data-age-toggle]');
    if (!box) return;
    var host = document.querySelector('[data-summary-host]');
    var tabs = box.querySelectorAll('.wiki-age-tab');
    var bandData = {};
    box.querySelectorAll('template[data-band-text]').forEach(function (t) {
      bandData[t.dataset.bandText] = { en: t.dataset.bandEn || "", zh: t.dataset.bandZh || "" };
    });
    var stored = null;
    try { stored = localStorage.getItem('museiq-age-band'); } catch (e) {}
    function setBand(band) {
      var d = bandData[band];
      if (!d) return;
      tabs.forEach(function (t) {
        var on = t.dataset.band === band;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      if (host) {
        // Paired spans when both available; plain text when only one.
        // Plain-text branch makes legacy single-lang data still readable
        // in the non-matching UI lang.
        if (d.en && d.zh) {
          host.innerHTML = '<span data-lang="en">' + esc(d.en) + '</span>'
                         + '<span data-lang="zh">' + esc(d.zh) + '</span>';
        } else {
          host.textContent = d.en || d.zh || '';
        }
      }
      try { localStorage.setItem('museiq-age-band', band); } catch (e) {}
    }
    function esc(s) {
      return String(s).replace(/[&<>"']/g, function (c) {
        return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];
      });
    }
    if (stored && bandData[stored]) setBand(stored);
    tabs.forEach(function (t) {
      t.addEventListener('click', function () { setBand(t.dataset.band); });
    });
  })();

  // Photo gallery — Show all toggle.
  (function () {
    var btn = document.querySelector('[data-gallery-toggle]');
    var grid = document.querySelector('[data-gallery-grid]');
    if (!btn || !grid) return;
    var expanded = false;
    btn.addEventListener('click', function () {
      expanded = !expanded;
      grid.querySelectorAll('.wiki-thumb.is-extra').forEach(function (el) {
        el.hidden = !expanded;
      });
      var lang = document.documentElement.getAttribute('lang');
      var labels = {
        'en': expanded ? 'Show fewer' : 'Show all ' + grid.querySelectorAll('.wiki-thumb').length,
        'zh-CN': expanded ? '收起' : '显示全部 ' + grid.querySelectorAll('.wiki-thumb').length,
        'zh-TW': expanded ? '收起' : '顯示全部 ' + grid.querySelectorAll('.wiki-thumb').length,
      };
      btn.textContent = labels[lang] || labels['en'];
    });
  })();
  </script>`;
  return layout({ title: `${page.title} — MuseIQ Wiki`, body, currentUser: opts.currentUser ?? user, isSignedIn: opts.isSignedIn, lang });
}

// Pull a leading "> ..." block from the body so we can hoist it into the hero.
function extractLeadingQuote(md: string): { quote: string | null; body: string } {
  // skip an optional H1 first
  const lines = md.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i++;
  if (i < lines.length && /^# /.test(lines[i])) i++;
  while (i < lines.length && lines[i].trim() === "") i++;
  if (i >= lines.length || !/^>\s?/.test(lines[i])) {
    return { quote: null, body: md };
  }
  const buf: string[] = [];
  const start = i;
  while (i < lines.length && /^>\s?/.test(lines[i])) {
    buf.push(lines[i].replace(/^>\s?/, ""));
    i++;
  }
  const rest = lines.slice(0, start).concat(lines.slice(i)).join("\n");
  return { quote: buf.join(" ").trim(), body: rest };
}

function stripLeadingHeading(md: string, title: string): string {
  const re = new RegExp(`^\\s*#\\s+${title.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}\\s*\\n`, "i");
  return md.replace(re, "");
}

export function renderEncyclopediaIndex(opts: {
  user: string;
  data: EncyclopediaData;
} & ChromeOpts): string {
  const { user, data } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (path: string) => linkPath(lang, path);
  const wikiPath = (p: string) => L(`/wiki/${encodeURIComponent(user)}/${p.split("/").map(encodeURIComponent).join("/")}`);

  const navLinks = data.sections.map((s) => {
    const labelHtml = ti(s.domain === "science" ? "domain.naturalScience" : `domain.${s.domain}`);
    return `<a href="#sec-${s.domain}" class="enc-jump domain-${s.domain}">
      <span class="enc-jump-emoji">${s.emoji}</span>
      <span class="enc-jump-label">${labelHtml}</span>
      <span class="enc-jump-count">${s.total}</span>
    </a>`;
  }).join("");

  // Map encyclopedia.Domain ids to the i18n keys we have in the dictionary.
  const domainKey = (d: string) => d === "science" ? "domain.naturalScience" : `domain.${d}`;

  const sectionHtml = data.sections.map((s) => {
    const kindKeys = Object.keys(s.byKind).sort((a, b) => kindRank(a) - kindRank(b));
    const kindBlocks = kindKeys.map((k) => {
      const entries = s.byKind[k];
      const kindLabelHtml = ti(`kindLabel.${k}`); // falls through to key if missing
      const items = entries.map((e) => {
        const inb = e.inbound_links > 0
          ? `<span class="enc-meta">${e.inbound_links} link${e.inbound_links === 1 ? "" : "s"} in</span>`
          : "";
        // Paired EN/ZH spans when both available; plain text otherwise so
        // legacy single-lang entries don't disappear in the non-matching
        // UI lang. Same pattern as bilingualSummary in renderWikiPage.
        let summary = "";
        if (e.summary && e.summary_zh) {
          summary = `<span class="enc-summary">` +
            `<span data-lang="en">${escapeHtml(e.summary)}</span>` +
            `<span data-lang="zh">${escapeHtml(e.summary_zh)}</span>` +
            `</span>`;
        } else if (e.summary) {
          summary = `<span class="enc-summary">${escapeHtml(e.summary)}</span>`;
        } else if (e.summary_zh) {
          summary = `<span class="enc-summary">${escapeHtml(e.summary_zh)}</span>`;
        }
        // If the page has title_zh from a v4 ingest, render paired spans
        // so the active <html lang> picks the right one. Otherwise plain.
        const titleHtml = e.title_zh
          ? `<span data-lang="en">${escapeHtml(e.title)}</span>` +
            `<span data-lang="zh">${escapeHtml(e.title_zh)}</span>`
          : escapeHtml(e.title);
        return `<li class="enc-entry">
          <a href="${wikiPath(e.path)}" class="enc-entry-link">
            <strong>${titleHtml}</strong>
            ${summary}
          </a>
          ${inb}
        </li>`;
      }).join("");
      return `<div class="enc-kind">
        <h3 class="enc-kind-head">
          <span class="enc-kind-label">${kindLabelHtml}</span>
          <span class="enc-kind-count">${entries.length}</span>
        </h3>
        <ul class="enc-list">${items}</ul>
      </div>`;
    }).join("");

    const sectionLabelHtml = ti(domainKey(s.domain));

    return `<section class="enc-section domain-${s.domain}" id="sec-${s.domain}">
      <header class="enc-section-head">
        <span class="enc-section-emoji">${s.emoji}</span>
        <h2>${sectionLabelHtml}</h2>
        <span class="enc-section-count">${s.total} ${tx("wiki.pages", lang)}</span>
      </header>
      <div class="enc-kinds">${kindBlocks}</div>
    </section>`;
  }).join("");

  const exhibitsCard = `
    <a class="enc-exhibits" href="${L("/interactions/view")}">
      <div class="enc-exhibits-emoji">📸</div>
      <div class="enc-exhibits-text">
        <strong>${data.exhibitCount.toLocaleString()} ${ti("enc.exhibitsTitle")}</strong>
        <span class="muted">${ti("enc.exhibitsHint")}</span>
      </div>
      <span class="enc-exhibits-arrow" aria-hidden="true">→</span>
    </a>`;

  const body = `
  <section class="enc">
    <div class="container enc-container">
      <header class="enc-head">
        <p class="eyebrow">
          <span data-lang="en">${escapeHtml(user === "default" ? "Your" : user + "'s")} encyclopedia</span>
          <span data-lang="zh-CN">${escapeHtml(user)} 的百科全书</span>
          <span data-lang="zh-TW">${escapeHtml(user)} 的百科全書</span><span data-lang="es">La enciclopedia de ${escapeHtml(user)}</span>
        </p>
        <h1>${ti("enc.title")}</h1>
        <p class="muted">${data.totalPages.toLocaleString()} ${ti("enc.lede")}</p>
      </header>

      ${exhibitsCard}

      ${data.sections.length ? `<nav class="enc-nav" aria-label="Subjects">${navLinks}</nav>` : ""}

      <div class="enc-sections">${sectionHtml || `<p class="muted">${ti("enc.empty")}</p>`}</div>

      <p class="muted enc-foot">${ti("enc.lastUpdated")} ${data.lastUpdated ? escapeHtml(data.lastUpdated.slice(0, 10)) : "—"} · <a href="${L(`/wiki/${encodeURIComponent(user)}/log`)}">${ti("enc.activityLog")}</a></p>
    </div>
  </section>
  <style>
    .enc-container { max-width: 1080px; padding: 1.5rem 1.5rem 4rem; margin: 0 auto; }
    .enc-head { margin-bottom: 1.5rem; }
    .enc-head h1 { font-family: 'Fraunces', serif; font-size: clamp(2rem, 4vw, 2.8rem); margin: .25rem 0 .5rem; color: var(--ink); }
    .enc-head p { font-size: 1rem; }

    .enc-exhibits {
      display: grid;
      grid-template-columns: 56px 1fr 32px;
      gap: 1rem;
      align-items: center;
      padding: 1rem 1.25rem;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-left: 5px solid var(--primary);
      border-radius: var(--radius-lg);
      margin-bottom: 1.5rem;
      color: inherit;
      box-shadow: var(--shadow-sm);
      transition: transform .15s ease, box-shadow .15s ease;
    }
    .enc-exhibits:hover { transform: translateY(-1px); box-shadow: var(--shadow-md); color: inherit; }
    .enc-exhibits-emoji { font-size: 2.2rem; line-height: 1; }
    .enc-exhibits-text strong { font-family: 'Fraunces', serif; font-size: 1.15rem; color: var(--ink); display: block; }
    .enc-exhibits-text .muted { font-size: .9rem; }
    .enc-exhibits-arrow { font-size: 1.5rem; color: var(--primary); }

    .enc-nav {
      display: flex;
      gap: .5rem;
      flex-wrap: wrap;
      padding: .75rem;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      margin-bottom: 2rem;
      position: sticky;
      top: 64px;
      z-index: 5;
      backdrop-filter: blur(8px);
    }
    .enc-jump {
      display: inline-flex;
      align-items: center;
      gap: .4rem;
      padding: .35rem .85rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--d-active, var(--primary)) 8%, var(--bg));
      color: var(--d-active-ink, var(--primary));
      font-size: .9rem;
      font-weight: 500;
      border: 1px solid color-mix(in srgb, var(--d-active, var(--primary)) 22%, transparent);
      transition: background .15s, transform .15s;
    }
    .enc-jump:hover { color: var(--d-active-ink, var(--primary)); transform: translateY(-1px); }
    .enc-jump-emoji { font-size: 1.05rem; line-height: 1; }
    .enc-jump-count { font-size: .78rem; color: var(--ink-muted); padding: 0 .35rem; border-radius: 999px; background: var(--bg-elev); border: 1px solid var(--border); }

    .enc-sections { display: grid; gap: 2.5rem; }
    .enc-section { scroll-margin-top: 100px; }
    .enc-section-head {
      display: flex;
      align-items: baseline;
      gap: .75rem;
      padding: .5rem 0 .75rem;
      border-bottom: 2px solid color-mix(in srgb, var(--d-active, var(--primary)) 35%, transparent);
      margin-bottom: 1.25rem;
    }
    .enc-section-emoji { font-size: 1.8rem; }
    .enc-section-head h2 { font-family: 'Fraunces', serif; font-size: 1.7rem; margin: 0; color: var(--d-active-ink, var(--primary)); }
    .enc-section-count { margin-left: auto; font-size: .82rem; color: var(--ink-muted); }

    .enc-kinds { display: grid; gap: 1.5rem; grid-template-columns: 1fr; }
    .enc-kind-head {
      display: flex;
      align-items: baseline;
      gap: .5rem;
      margin: 0 0 .5rem;
      font-size: 1rem;
    }
    .enc-kind-label { font-family: 'Fraunces', serif; font-weight: 600; color: var(--ink); text-transform: capitalize; letter-spacing: -0.005em; }
    .enc-kind-count { font-size: .78rem; color: var(--ink-muted); padding: 0 .45rem; border-radius: 999px; background: var(--bg-soft); border: 1px solid var(--border); }

    .enc-list {
      list-style: none;
      padding: 0;
      margin: 0;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: .25rem .75rem;
    }
    .enc-entry {
      padding: .5rem .25rem .5rem 0;
      border-bottom: 1px dotted var(--border);
      font-size: .92rem;
    }
    .enc-entry-link {
      display: flex;
      flex-direction: column;
      gap: .15rem;
      color: inherit;
      text-decoration: none;
    }
    .enc-entry-link:hover strong { color: var(--d-active-ink, var(--primary)); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 2px; }
    .enc-entry-link strong { font-weight: 600; color: var(--ink); }
    .enc-summary { color: var(--ink-soft); font-size: .85rem; line-height: 1.4; }
    .enc-meta { font-size: .72rem; color: var(--ink-muted); margin-left: .35rem; }

    .enc-foot { font-size: .85rem; margin-top: 3rem; text-align: center; }

    @media (min-width: 760px) {
      .enc-kinds { grid-template-columns: repeat(2, 1fr); gap: 1.5rem 2rem; }
    }
    @media (min-width: 1000px) {
      .enc-kinds { grid-template-columns: repeat(3, 1fr); }
    }
  </style>`;
  return layout({ title: "Wiki index — MuseIQ", active: "wiki", body, currentUser: opts.currentUser ?? user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

export function renderWikiSyntheticPage(opts: {
  user: string;
  path: string;
  kind: "index" | "log";
  title: string;
  body: string;
} & ChromeOpts): string {
  const { user, kind, title, body } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (path: string) => linkPath(lang, path);
  const html = renderMarkdown(body);
  const pageBody = `
  <section class="wiki">
    <div class="container wiki-container">
      <nav class="wiki-breadcrumb" aria-label="Breadcrumb">
        <a href="${L(`/wiki/${encodeURIComponent(user)}/index`)}">${escapeHtml(user)}${ti("wiki.userWikiSuffix")}</a>
        <span aria-hidden="true">›</span>
        <span>${escapeHtml(kind)}</span>
      </nav>
      <article class="wiki-body">${html}</article>
      <p class="muted" style="margin-top:2rem;font-size:.85rem;">
        ${kind === "index" ? "Auto-generated index" : "Auto-generated log"} · live view
      </p>
    </div>
  </section>
  <style>
    .wiki-container { max-width: 760px; }
    .wiki-breadcrumb { font-size:.85rem; color:#64748b; margin: 0 0 1rem; display:flex; gap:.4rem; }
    .wiki-body h1 { font-family: 'Fraunces', serif; font-size: 2.4rem; margin: .25rem 0 1rem; }
    .wiki-body h2 { margin-top: 2rem; }
    .wiki-body blockquote { border-left: 3px solid var(--accent,#0ea5e9); margin: 1.25rem 0; padding: .25rem 1rem; color: #334155; font-style: italic; background: rgba(14,165,233,.05); border-radius: 0 .5rem .5rem 0; }
    .wiki-body ul li { margin: 0; }
    .wiki-body a { text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 2px; }
  </style>`;
  return layout({ title: `${title} — MuseIQ`, body: pageBody, currentUser: opts.currentUser ?? user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

export function renderWikiSearch(opts: {
  user: string;
  query: string;
  hits: WikiSearchHit[];
} & ChromeOpts): string {
  const { user, query, hits } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (path: string) => linkPath(lang, path);
  const results = hits.length
    ? `<ul class="search-results">${hits
        .map((h) => {
          const href = L(`/wiki/${encodeURIComponent(user)}/${h.path.split("/").map(encodeURIComponent).join("/")}`);
          // snippet contains <mark>…</mark> from FTS5; we trust those tags only.
          return `<li>
            <a href="${href}"><strong>${escapeHtml(h.title)}</strong></a>
            <span class="muted">· ${escapeHtml(h.kind)} · ${escapeHtml(h.path)}</span>
            <p class="snippet">${sanitizeSnippet(h.snippet)}</p>
          </li>`;
        })
        .join("")}</ul>`
    : `<p class="muted">${query
        ? `<span data-lang="en">No matches for "${escapeHtml(query)}".</span><span data-lang="zh-CN">没有匹配「${escapeHtml(query)}」的内容。</span><span data-lang="zh-TW">沒有符合「${escapeHtml(query)}」的內容。</span><span data-lang="es">Nada coincide con «${escapeHtml(query)}».</span>`
        : ti("search.empty")
      }</p>`;

  const body = `
  <section class="wiki">
    <div class="container wiki-container">
      <nav class="wiki-breadcrumb">
        <a href="${L(`/wiki/${encodeURIComponent(user)}/index`)}">${escapeHtml(user)}${ti("wiki.userWikiSuffix")}</a>
        <span aria-hidden="true">›</span>
        <span>${tx("search.button", lang)}</span>
      </nav>
      <h1>${ti("search.title")}</h1>
      <form method="get" action="${L(`/wiki/${encodeURIComponent(user)}/_search`)}" role="search" class="search-form">
        <input type="search" name="q" value="${escapeHtml(query)}" placeholder="bronze, ritual, perspective…" autofocus />
        <button class="btn btn-primary btn-sm" type="submit">${tx("search.button", lang)}</button>
      </form>
      <p class="muted" style="font-size:.85rem;">${tx("search.results", lang).replace("%n", String(hits.length))}</p>
      ${results}
    </div>
  </section>
  <style>
    .wiki-container { max-width: 760px; }
    .search-form { display:flex; gap:.5rem; margin: 1rem 0; }
    .search-form input { flex:1; padding: .5rem .75rem; border:1px solid var(--border,#e5e7eb); border-radius:.5rem; font-size:1rem; }
    .search-results { list-style: none; padding: 0; margin: 1rem 0 0; display: grid; gap: .75rem; }
    .search-results li { padding: .85rem 1rem; border:1px solid var(--border,#e5e7eb); border-radius:.6rem; background:var(--bg-elev,#fff); }
    .search-results .snippet { margin: .35rem 0 0; font-size: .9rem; color:#475569; line-height:1.4; }
    .search-results mark { background: #fef08a; color:inherit; padding: 0 1px; }
  </style>`;
  return layout({ title: query ? `"${query}" — Wiki search` : "Wiki search — MuseIQ", body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

function sanitizeSnippet(s: string): string {
  // FTS5 snippet emits text with <mark>…</mark>. Escape everything else.
  const parts = s.split(/(<\/?mark>)/g);
  return parts.map((p) => (p === "<mark>" || p === "</mark>") ? p : escapeHtml(p)).join("");
}

export function renderCompare(opts: {
  user: string;
  pathA: string;
  pathB: string;
  result: { titleA: string; titleB: string; answerMd: string } | null;
  error: string | null;
} & ChromeOpts): string {
  const { user, pathA, pathB, result, error } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (path: string) => linkPath(lang, path);
  const linkA = pathA ? L(`/wiki/${encodeURIComponent(user)}/${pathA.split("/").map(encodeURIComponent).join("/")}`) : "";
  const linkB = pathB ? L(`/wiki/${encodeURIComponent(user)}/${pathB.split("/").map(encodeURIComponent).join("/")}`) : "";
  const body = `
  <section class="wiki">
    <div class="container wiki-container">
      <nav class="wiki-breadcrumb">
        <a href="${L(`/wiki/${encodeURIComponent(user)}/index`)}">${escapeHtml(user)}${ti("wiki.userWikiSuffix")}</a>
        <span aria-hidden="true">›</span>
        <span>compare</span>
      </nav>
      <h1>${ti("compare.title")}</h1>
      <form method="get" action="${L(`/wiki/${encodeURIComponent(user)}/_compare`)}" class="ask-form" style="flex-direction:column;">
        <label>${ti("compare.pathA")}<input type="text" name="a" value="${escapeHtml(pathA)}" placeholder="exhibits/abc-123" /></label>
        <label>${ti("compare.pathB")}<input type="text" name="b" value="${escapeHtml(pathB)}" placeholder="exhibits/def-456" /></label>
        <button class="btn btn-primary" type="submit" style="align-self:flex-start;">${ti("compare.submit")}</button>
      </form>
      ${error ? `<div class="ask-error">${escapeHtml(error)}</div>` : ""}
      ${result ? `
        <div class="cmp-heads">
          <div><strong>A:</strong> <a href="${linkA}">${escapeHtml(result.titleA)}</a></div>
          <div><strong>B:</strong> <a href="${linkB}">${escapeHtml(result.titleB)}</a></div>
        </div>
        <article class="ask-answer">${renderMarkdown(result.answerMd)}</article>
      ` : ""}
    </div>
  </section>
  <style>
    .wiki-container { max-width: 760px; }
    .ask-form label { display:flex; flex-direction:column; gap:.25rem; font-size:.85rem; color:#475569; }
    .ask-form input { padding: .55rem .75rem; border:1px solid var(--border,#e5e7eb); border-radius:.5rem; font-family: ui-monospace, monospace; }
    .ask-form { gap: .75rem; margin: 1rem 0; display:flex; flex-direction: column; }
    .cmp-heads { display:flex; gap: 2rem; flex-wrap: wrap; padding: .75rem 1rem; background: rgba(0,0,0,.03); border-radius: .5rem; margin: 1rem 0; }
    .ask-answer { padding: 1rem 1.25rem; border:1px solid var(--border,#e5e7eb); border-radius: .8rem; background: var(--bg-elev,#fff); }
  </style>`;
  return layout({ title: "Compare — MuseIQ", body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

export function renderQuiz(opts: {
  user: string;
  path: string;
  quiz: { pageTitle: string; pagePath: string; questions: Array<{ prompt: string; type: "mcq" | "free"; choices?: string[]; correct_index?: number; hint?: string; explanation: string }> };
} & ChromeOpts): string {
  const { user, path, quiz } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (p: string) => linkPath(lang, p);
  const pageHref = L(`/wiki/${encodeURIComponent(user)}/${quiz.pagePath.split("/").map(encodeURIComponent).join("/")}`);
  const items = quiz.questions.map((q, i) => {
    if (q.type === "mcq" && q.choices) {
      const opts = q.choices.map((c, j) => `<label class="quiz-opt">
        <input type="radio" name="q${i}" value="${j}" data-correct="${q.correct_index === j ? 1 : 0}" />
        <span>${escapeHtml(c)}</span>
      </label>`).join("");
      return `<li class="quiz-q" data-q="${i}" data-type="mcq" data-explanation="${escapeHtml(q.explanation)}">
        <h3>${i + 1}. ${escapeHtml(q.prompt)}</h3>
        ${q.hint ? `<p class="quiz-hint">💡 ${escapeHtml(q.hint)}</p>` : ""}
        <div class="quiz-opts">${opts}</div>
        <p class="quiz-feedback" hidden></p>
      </li>`;
    }
    return `<li class="quiz-q" data-q="${i}" data-type="free" data-explanation="${escapeHtml(q.explanation)}">
      <h3>${i + 1}. ${escapeHtml(q.prompt)}</h3>
      ${q.hint ? `<p class="quiz-hint">💡 ${escapeHtml(q.hint)}</p>` : ""}
      <textarea name="q${i}" rows="3" placeholder="Type your thought…"></textarea>
      <p class="quiz-feedback" hidden></p>
    </li>`;
  }).join("");

  const body = `
  <section class="wiki">
    <div class="container wiki-container">
      <nav class="wiki-breadcrumb">
        <a href="${L(`/wiki/${encodeURIComponent(user)}/index`)}">${escapeHtml(user)}${ti("wiki.userWikiSuffix")}</a>
        <span aria-hidden="true">›</span>
        <a href="${pageHref}">${escapeHtml(quiz.pageTitle)}</a>
        <span aria-hidden="true">›</span>
        <span>quiz</span>
      </nav>
      <p class="eyebrow">Quick quiz</p>
      <h1>${escapeHtml(quiz.pageTitle)}</h1>
      <p class="muted">${quiz.questions.length} questions · click an answer to see how you did.</p>
      <ol class="quiz-list">${items}</ol>
      <button id="quiz-grade" class="btn btn-primary" type="button">${ti("quiz.grade")}</button>
      <p id="quiz-score" class="muted" style="margin-top:.75rem;"></p>
      <p style="margin-top:1rem;"><a href="${pageHref}">${ti("quiz.back")}</a></p>
    </div>
  </section>
  <style>
    .wiki-container { max-width: 760px; }
    .quiz-list { list-style: none; padding: 0; margin: 1rem 0 1.5rem; display: grid; gap: .75rem; }
    .quiz-q { padding: 1rem 1.25rem; border:1px solid var(--border,#e5e7eb); border-radius: .8rem; background: var(--bg-elev,#fff); }
    .quiz-q h3 { margin: 0 0 .35rem; font-size: 1.05rem; }
    .quiz-hint { font-size:.85rem; color:#475569; margin: 0 0 .5rem; }
    .quiz-opts { display: grid; gap: .35rem; }
    .quiz-opt { display:flex; gap:.5rem; padding: .4rem .6rem; border:1px solid var(--border,#e5e7eb); border-radius:.5rem; cursor:pointer; }
    .quiz-opt input { margin-top: .2rem; }
    .quiz-opt.right { background:#dcfce7; border-color:#86efac; }
    .quiz-opt.wrong { background:#fee2e2; border-color:#fca5a5; }
    .quiz-q textarea { width: 100%; padding: .5rem .65rem; border:1px solid var(--border,#e5e7eb); border-radius: .4rem; font-family: inherit; }
    .quiz-feedback { font-size:.9rem; padding:.5rem .65rem; border-radius:.4rem; background: rgba(14,165,233,.08); color: #0c4a6e; margin: .5rem 0 0; }
  </style>
  <script>
  (function () {
    var grade = document.getElementById('quiz-grade');
    var scoreEl = document.getElementById('quiz-score');
    if (!grade) return;
    grade.addEventListener('click', function () {
      var qs = document.querySelectorAll('.quiz-q');
      var right = 0, total = 0;
      qs.forEach(function (q) {
        var type = q.getAttribute('data-type');
        var fb = q.querySelector('.quiz-feedback');
        var explanation = q.getAttribute('data-explanation') || '';
        if (type === 'mcq') {
          total++;
          var opts = q.querySelectorAll('.quiz-opt input');
          var correctIdx = -1;
          var pickedIdx = -1;
          opts.forEach(function (input, i) {
            if (input.getAttribute('data-correct') === '1') correctIdx = i;
            if (input.checked) pickedIdx = i;
          });
          opts.forEach(function (input, i) {
            var label = input.parentElement;
            if (i === correctIdx) label.classList.add('right');
            else if (i === pickedIdx) label.classList.add('wrong');
            input.disabled = true;
          });
          if (pickedIdx === correctIdx) right++;
          fb.hidden = false;
          fb.textContent = (pickedIdx === correctIdx ? '✅ ' : '✏️ ') + explanation;
        } else {
          fb.hidden = false;
          fb.textContent = '✏️ ' + explanation;
        }
      });
      grade.disabled = true;
      grade.style.opacity = '.55';
      var lang = document.documentElement.getAttribute('lang');
      var msg = {
        'en': 'You got ' + right + ' of ' + total + ' multiple-choice questions right.',
        'zh-CN': '你答对了 ' + right + ' / ' + total + ' 道选择题。',
        'zh-TW': '你答對了 ' + right + ' / ' + total + ' 道選擇題。',
      };
      scoreEl.textContent = msg[lang] || msg['en'];
    });
  })();
  </script>`;
  return layout({ title: `Quiz: ${quiz.pageTitle} — MuseIQ`, body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

export function renderWikiAsk(opts: {
  user: string;
  question: string;
  contextPath?: string;
  answer: { answerMd: string; citations: Array<{ path: string; title: string; kind: string }>; shortlistedPaths: string[] } | null;
  error: string | null;
} & ChromeOpts): string {
  const { user, question, contextPath, answer, error } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (path: string) => linkPath(lang, path);
  const answerHtml = answer ? renderMarkdown(answer.answerMd) : "";
  const citationsHtml = answer && answer.citations.length
    ? `<aside class="ask-cites">
        <h3>${ti("ask.pagesRead")}</h3>
        <ul>
          ${answer.citations.map((c) => {
            const href = L(`/wiki/${encodeURIComponent(user)}/${c.path.split("/").map(encodeURIComponent).join("/")}`);
            return `<li><a href="${href}">${escapeHtml(c.title)}</a> <span class="muted">· ${escapeHtml(c.kind)}</span></li>`;
          }).join("")}
        </ul>
      </aside>`
    : "";
  const body = `
  <section class="wiki">
    <div class="container wiki-container">
      <nav class="wiki-breadcrumb">
        <a href="${L(`/wiki/${encodeURIComponent(user)}/index`)}">${escapeHtml(user)}${ti("wiki.userWikiSuffix")}</a>
        <span aria-hidden="true">›</span>
        <span>ask</span>
      </nav>
      <h1>${ti("ask.title")}</h1>
      <p class="muted">${ti("ask.lede")}</p>
      <form method="get" action="${L(`/wiki/${encodeURIComponent(user)}/_ask`)}" class="ask-form">
        ${contextPath ? `<input type="hidden" name="about" value="${escapeHtml(contextPath)}" />` : ""}
        <textarea name="q" rows="3" placeholder="${tx("ask.placeholder", "en")}" autofocus>${escapeHtml(question)}</textarea>
        <button class="btn btn-primary" type="submit">${ti("ask.submit")}</button>
      </form>
      ${error ? `<div class="ask-error">${escapeHtml(error)}</div>` : ""}
      ${answer ? `<article class="ask-answer">${answerHtml}</article>${citationsHtml}` : ""}
    </div>
  </section>
  <style>
    .wiki-container { max-width: 760px; }
    .ask-form { display:flex; gap:.5rem; margin: 1.25rem 0; align-items:stretch; flex-direction: column; }
    .ask-form textarea { padding: .65rem .8rem; border:1px solid var(--border,#e5e7eb); border-radius:.6rem; font-size: 1rem; resize: vertical; font-family: inherit; }
    .ask-form button { align-self: flex-start; }
    .ask-error { padding: .75rem 1rem; background:#fee2e2; border:1px solid #fca5a5; border-radius: .5rem; color:#991b1b; margin: 1rem 0; }
    .ask-answer { padding: 1rem 1.25rem; border:1px solid var(--border,#e5e7eb); border-radius: .8rem; background: var(--bg-elev,#fff); margin-top: 1.25rem; }
    .ask-answer p { line-height: 1.6; }
    .ask-cites { margin-top: 1rem; padding: .75rem 1rem; background: rgba(0,0,0,.02); border:1px dashed var(--border,#e5e7eb); border-radius: .6rem; font-size: .9rem; }
    .ask-cites h3 { margin: 0 0 .4rem; font-size: .9rem; }
    .ask-cites ul { padding-left: 1.2rem; margin: 0; }
  </style>`;
  return layout({ title: question ? `${question} — Wiki ask` : "Ask the wiki", body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

export function renderQuests(opts: {
  user: string;
  quests: Array<{ id: string; title: string; description: string; emoji: string; current: number; target: number; hint?: string; completed: boolean; earnedAt?: string }>;
} & ChromeOpts): string {
  const { quests } = opts;
  const earned = quests.filter((q) => q.earnedAt).length;
  const inProgress = quests.filter((q) => !q.earnedAt && q.current > 0);
  const locked = quests.filter((q) => !q.earnedAt && q.current === 0);

  const card = (q: typeof quests[number]) => {
    const pct = Math.min(100, Math.round((q.current / Math.max(1, q.target)) * 100));
    const tone = q.completed
      ? "background:#dcfce7;border-color:#86efac;"
      : q.current > 0
      ? "background:#fef9c3;border-color:#fde047;"
      : "background:var(--bg-elev,#fff);";
    return `
    <article class="quest" style="${tone}">
      <div class="quest-emoji">${q.emoji}</div>
      <div class="quest-body">
        <h3>${(q as any).title_zh ? `<span data-lang="en">${escapeHtml(q.title)}</span><span data-lang="zh">${escapeHtml((q as any).title_zh)}</span>` : escapeHtml(q.title)} ${q.earnedAt ? `<span class="earned">${ti("quests.earned")} ${escapeHtml((q.earnedAt || "").slice(0, 10))}</span>` : ""}</h3>
        <p class="quest-desc">${(q as any).description_zh ? `<span data-lang="en">${escapeHtml(q.description)}</span><span data-lang="zh">${escapeHtml((q as any).description_zh)}</span>` : escapeHtml(q.description)}</p>
        <div class="quest-bar"><div class="quest-bar-fill" style="width:${pct}%;"></div></div>
        <p class="quest-progress">${q.current} / ${q.target}${q.hint && !q.completed ? ` <span class="muted">· ${(q as any).hint_zh ? `<span data-lang="en">${escapeHtml(q.hint)}</span><span data-lang="zh">${escapeHtml((q as any).hint_zh)}</span>` : escapeHtml(q.hint)}</span>` : ""}</p>
      </div>
    </article>`;
  };

  const body = `
  <section class="wiki">
    <div class="container" style="max-width: 820px;">
      <header style="margin-bottom: 1.5rem;">
        <p class="eyebrow">${ti("quests.eyebrow")}</p>
        <h1>${ti("quests.title")}</h1>
        <p class="muted">
          <span data-lang="en">${earned} of ${quests.length} earned · ${inProgress.length} in progress</span>
          <span data-lang="zh-CN">已获得 ${earned} / ${quests.length} · ${inProgress.length} 个进行中</span>
          <span data-lang="zh-TW">已獲得 ${earned} / ${quests.length} · ${inProgress.length} 個進行中</span><span data-lang="es">${earned} de ${quests.length} ganadas · ${inProgress.length} en curso</span>
        </p>
      </header>
      ${earned ? `<h2 style="font-size:1.1rem;margin-top:1.5rem;">${ti("quests.earnedSection")} (${earned})</h2><div class="quest-grid">${quests.filter((q) => q.earnedAt).map(card).join("")}</div>` : ""}
      ${inProgress.length ? `<h2 style="font-size:1.1rem;margin-top:1.5rem;">${ti("quests.inProgressSection")} (${inProgress.length})</h2><div class="quest-grid">${inProgress.map(card).join("")}</div>` : ""}
      ${locked.length ? `<h2 style="font-size:1.1rem;margin-top:1.5rem;">${ti("quests.upNext")} (${locked.length})</h2><div class="quest-grid">${locked.map(card).join("")}</div>` : ""}
    </div>
  </section>
  <style>
    .quest-grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: .75rem; margin-bottom: 1rem; }
    .quest { display:flex; gap: 1rem; padding: 1rem; border: 1px solid var(--border,#e5e7eb); border-radius: .75rem; }
    .quest-emoji { font-size: 2rem; line-height: 1; }
    .quest-body { flex:1; }
    .quest h3 { margin: 0 0 .25rem; font-size: 1.05rem; display:flex; gap:.5rem; align-items:baseline; flex-wrap:wrap; }
    .quest h3 .earned { font-size:.7rem; padding: .1rem .5rem; border-radius: 999px; background:#16a34a; color:#fff; font-weight:500; }
    .quest-desc { margin: 0 0 .5rem; font-size: .9rem; color:#475569; }
    .quest-bar { height: 6px; background: rgba(0,0,0,.08); border-radius: 999px; overflow: hidden; margin: .35rem 0; }
    .quest-bar-fill { height: 100%; background: linear-gradient(90deg,#0ea5e9,#22d3ee); border-radius: 999px; transition: width .3s ease; }
    .quest-progress { margin: .25rem 0 0; font-size: .82rem; color: #334155; }
  </style>`;
  return layout({ title: "Quests — MuseIQ", body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

export function renderKnowledgeGraph(opts: {
  user: string;
  data: GraphData;
} & ChromeOpts): string {
  const { user, data } = opts;
  const lang: Lang = opts.lang ?? "en";
  const langPx = langPrefix(lang);
  const dataJson = JSON.stringify({
    nodes: data.nodes,
    edges: data.edges.map((e) => ({ source: e.source, target: e.target, weight: e.weight, via: e.via })),
  });
  const body = `
  <section class="wiki">
    <div class="container kg-container">
      <header style="margin-bottom: 1rem;">
        <p class="eyebrow">${ti("graph.eyebrow")}</p>
        <h1>${ti("graph.title")}</h1>
        <p class="muted">${data.nodes.length} ${ti("graph.entityPages")}, ${data.edges.length} ${ti("graph.connections")}. ${ti("graph.lede")}</p>
      </header>

      <div class="kg-toolbar">
        <div class="kg-filters" id="kg-filters">
          <button type="button" class="kg-filter is-active" data-domain="all">${ti("graph.filterAll")}</button>
          <button type="button" class="kg-filter domain-history" data-domain="history">🏺 ${ti("domain.history")}</button>
          <button type="button" class="kg-filter domain-art" data-domain="art">🎨 ${ti("domain.art")}</button>
          <button type="button" class="kg-filter domain-science" data-domain="science">🦖 ${ti("domain.science")}</button>
          <button type="button" class="kg-filter domain-tech" data-domain="tech">⚙️ ${ti("domain.tech")}</button>
          <button type="button" class="kg-filter domain-culture" data-domain="culture">🌍 ${ti("domain.culture")}</button>
          <button type="button" class="kg-filter" data-domain="other">✨ ${ti("domain.other")}</button>
        </div>
        <div class="kg-controls">
          <input type="search" id="kg-search" placeholder="${tx("graph.findPlaceholder", "en")}" />
          <button type="button" id="kg-reset">${ti("graph.resetView")}</button>
        </div>
      </div>

      <div id="kg-wrap" class="kg-wrap">
        <svg id="kg-svg"></svg>
        <div id="kg-tip" class="kg-tip" hidden></div>
        ${data.nodes.length === 0 ? `<div class="kg-empty"><p class="muted">${ti("graph.empty")}</p></div>` : ""}
      </div>

      <p class="muted" style="font-size:.85rem;margin-top:.75rem;">Tip: hover a node to see its label, click to open the page. Drag the canvas to pan. Drag a node to rearrange.</p>
    </div>
  </section>

  <style>
    .kg-container { max-width: 1280px; padding: 1.5rem 1.5rem 4rem; }
    .kg-toolbar { display: flex; gap: 1rem; flex-wrap: wrap; justify-content: space-between; margin: 0 0 .75rem; align-items: center; }
    .kg-filters { display: flex; gap: .35rem; flex-wrap: wrap; }
    .kg-filter {
      padding: .35rem .75rem;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--bg-elev);
      color: var(--ink-soft);
      font-size: .82rem;
      font-weight: 500;
      cursor: pointer;
      font-family: inherit;
      transition: background .15s, color .15s, border-color .15s;
    }
    .kg-filter:hover { color: var(--ink); border-color: var(--border-strong); }
    .kg-filter.is-active {
      background: var(--primary);
      color: #FFFDF8;
      border-color: var(--primary);
    }
    .kg-filter.domain-history.is-active  { background: var(--d-history); color:#FFFDF8; border-color: var(--d-history); }
    .kg-filter.domain-art.is-active      { background: var(--d-art);     color:#FFFDF8; border-color: var(--d-art); }
    .kg-filter.domain-science.is-active  { background: var(--d-science); color:#FFFDF8; border-color: var(--d-science); }
    .kg-filter.domain-tech.is-active     { background: var(--d-tech);    color:#FFFDF8; border-color: var(--d-tech); }
    .kg-filter.domain-culture.is-active  { background: var(--d-culture); color:#FFFDF8; border-color: var(--d-culture); }

    .kg-controls { display: flex; gap: .35rem; align-items: center; }
    .kg-controls input {
      padding: .35rem .65rem;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg-elev);
      color: var(--ink);
      font-size: .85rem;
      font-family: inherit;
      width: 200px;
    }
    .kg-controls button {
      padding: .35rem .8rem;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg-elev);
      color: var(--ink);
      font-size: .82rem;
      cursor: pointer;
      font-family: inherit;
    }

    .kg-wrap {
      position: relative;
      background: var(--bg-elev);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-sm);
      overflow: hidden;
      height: 720px;
    }
    .kg-wrap svg { width: 100%; height: 100%; cursor: grab; user-select: none; }
    .kg-wrap svg:active { cursor: grabbing; }

    .kg-edge { stroke-opacity: 0.45; }
    .kg-node circle { cursor: pointer; transition: stroke-width .15s ease; }
    .kg-node circle:hover { stroke: var(--ink); stroke-width: 2.5px; }
    .kg-node text {
      font-family: 'Inter', sans-serif;
      pointer-events: none;
      user-select: none;
    }
    .kg-node.is-dim { opacity: 0.18; }
    .kg-node.is-dim text { display: none; }
    .kg-edge.is-dim { stroke-opacity: 0.06; }

    .kg-empty {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 2rem;
      pointer-events: none;
    }

    .kg-tip {
      position: absolute;
      pointer-events: none;
      background: var(--ink);
      color: #FFFDF8;
      padding: .5rem .7rem;
      border-radius: 8px;
      font-size: .82rem;
      max-width: 240px;
      box-shadow: var(--shadow-md);
      z-index: 10;
      transform: translate(-50%, -100%);
      margin-top: -10px;
    }
    .kg-tip strong { display: block; }
    .kg-tip small { color: var(--accent); font-size: .68rem; letter-spacing: .04em; text-transform: uppercase; }
  </style>

  <script src="/static/vendor/d3.min.js"></script>
  <script>
  (function () {
    var raw = ${dataJson};
    if (!raw.nodes.length || typeof d3 === 'undefined') return;

    var COLOR = {
      history: getCSS('--d-history'),
      art: getCSS('--d-art'),
      science: getCSS('--d-science'),
      tech: getCSS('--d-tech'),
      technology: getCSS('--d-tech'),
      culture: getCSS('--d-culture'),
      other: getCSS('--ink-muted'),
    };
    function getCSS(name) {
      return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#475569';
    }

    var wrap = document.getElementById('kg-wrap');
    var svgEl = document.getElementById('kg-svg');
    var tipEl = document.getElementById('kg-tip');
    var rect = wrap.getBoundingClientRect();
    var W = rect.width, H = rect.height;

    var svg = d3.select(svgEl).attr('viewBox', '0 0 ' + W + ' ' + H);
    var viewport = svg.append('g').attr('class', 'kg-viewport');

    var nodes = raw.nodes.map(function (n) { return Object.assign({}, n); });
    var links = raw.edges.map(function (e) { return Object.assign({}, e); });

    function radius(n) {
      // Sized by inbound count, capped so popular hubs don't dominate
      return 4 + Math.min(14, Math.sqrt(Math.max(1, n.inbound)) * 1.6);
    }

    var linkSel = viewport.append('g').attr('class', 'edges')
      .selectAll('line').data(links).enter().append('line')
        .attr('class', 'kg-edge')
        .attr('stroke', function (d) { return d.via === 'direct' ? '#94a3b8' : '#cbd5e1'; })
        .attr('stroke-dasharray', function (d) { return d.via === 'direct' ? '4 3' : null; })
        .attr('stroke-width', function (d) { return Math.max(0.6, Math.min(3.5, Math.log2(d.weight + 1) * 1.1)); });

    var nodeSel = viewport.append('g').attr('class', 'nodes')
      .selectAll('g').data(nodes).enter().append('g')
        .attr('class', 'kg-node');

    nodeSel.append('circle')
      .attr('r', radius)
      .attr('fill', function (d) { return COLOR[d.domain] || COLOR.other; })
      .attr('stroke', '#FFFDF8')
      .attr('stroke-width', 1.5);

    nodeSel.append('text')
      .attr('y', function (d) { return -(radius(d) + 4); })
      .attr('text-anchor', 'middle')
      .attr('font-size', function (d) { return d.inbound >= 5 ? 11 : 10; })
      .attr('font-weight', function (d) { return d.inbound >= 5 ? 600 : 500; })
      .attr('fill', 'var(--ink)')
      .attr('opacity', function (d) { return d.inbound >= 3 ? 0.92 : 0; })
      .text(function (d) {
        var t = d.title || d.id;
        return t.length > 22 ? t.slice(0, 21) + '…' : t;
      });

    nodeSel.on('mouseenter', function (event, d) {
      var t = d3.select(this).select('text');
      t.attr('opacity', 1);
      var c = this.getBoundingClientRect();
      var w = wrap.getBoundingClientRect();
      tipEl.hidden = false;
      tipEl.innerHTML = '<small>' + esc(d.kind) + ' · ' + esc(d.domain) + '</small><strong>' + esc(d.title) + '</strong>'
        + (d.inbound > 0 ? '<div style="font-size:.7rem;color:#cbd5e1;margin-top:.15rem;">' + d.inbound + ' exhibit' + (d.inbound===1?'':'s') + ' link here</div>' : '');
      tipEl.style.left = (c.left - w.left + c.width / 2) + 'px';
      tipEl.style.top = (c.top - w.top) + 'px';
    });
    nodeSel.on('mouseleave', function (event, d) {
      d3.select(this).select('text').attr('opacity', d.inbound >= 3 ? 0.92 : 0);
      tipEl.hidden = true;
    });
    nodeSel.on('click', function (event, d) {
      window.location.href = '${langPx}/wiki/${user}/' + d.id.split('/').map(encodeURIComponent).join('/');
    });

    // Soft clamp so nodes never escape the viewport — keeps everything
    // clickable + visible without needing the user to zoom out.
    var pad = 24;
    function clampX(x, r) { return Math.max(pad + r, Math.min(W - pad - r, x)); }
    function clampY(y, r) { return Math.max(pad + r, Math.min(H - pad - r, y)); }

    var sim = d3.forceSimulation(nodes)
      .force('link', d3.forceLink(links).id(function (d) { return d.id; })
        .distance(function (l) { return 36 + 18 / (l.weight + 1); })
        .strength(function (l) { return Math.min(0.85, 0.1 + l.weight * 0.06); }))
      // Weaker repulsion; with 500 nodes the previous -220 was throwing
      // peripheral nodes off-canvas.
      .force('charge', d3.forceManyBody().strength(-90).distanceMax(280))
      .force('center', d3.forceCenter(W / 2, H / 2))
      .force('x', d3.forceX(W / 2).strength(0.04))
      .force('y', d3.forceY(H / 2).strength(0.04))
      .force('collide', d3.forceCollide().radius(function (d) { return radius(d) + 6; }))
      .alphaDecay(0.045)
      .on('tick', function () {
        nodes.forEach(function (n) {
          var r = radius(n);
          n.x = clampX(n.x, r);
          n.y = clampY(n.y, r);
        });
        linkSel
          .attr('x1', function (d) { return d.source.x; })
          .attr('y1', function (d) { return d.source.y; })
          .attr('x2', function (d) { return d.target.x; })
          .attr('y2', function (d) { return d.target.y; });
        nodeSel.attr('transform', function (d) { return 'translate(' + d.x + ',' + d.y + ')'; });
      });

    // Drag
    var drag = d3.drag()
      .on('start', function (event, d) {
        if (!event.active) sim.alphaTarget(0.3).restart();
        d.fx = d.x; d.fy = d.y;
      })
      .on('drag', function (event, d) {
        d.fx = event.x; d.fy = event.y;
      })
      .on('end', function (event, d) {
        if (!event.active) sim.alphaTarget(0);
        // Release after drag — let layout reflow
        d.fx = null; d.fy = null;
      });
    nodeSel.call(drag);

    // Pan + zoom. Filter out events whose target is inside a node so that
    // mousedown on a node starts a drag (not a pan), and clicks on a node
    // pass through to the click handler.
    var zoom = d3.zoom().scaleExtent([0.2, 4])
      .filter(function (event) {
        if (event.type === 'wheel') return true;
        return !(event.target && event.target.closest && event.target.closest('.kg-node'));
      })
      .on('zoom', function (event) {
        viewport.attr('transform', event.transform.toString());
      });
    svg.call(zoom).on('dblclick.zoom', null);
    document.getElementById('kg-reset').addEventListener('click', function () {
      svg.transition().duration(300).call(zoom.transform, d3.zoomIdentity);
    });

    // Domain filter
    var activeDomain = 'all';
    document.querySelectorAll('.kg-filter').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll('.kg-filter').forEach(function (x) { x.classList.remove('is-active'); });
        b.classList.add('is-active');
        activeDomain = b.getAttribute('data-domain');
        applyFilter();
      });
    });
    function applyFilter() {
      nodeSel.classed('is-dim', function (d) {
        return activeDomain !== 'all' && d.domain !== activeDomain;
      });
      linkSel.classed('is-dim', function (l) {
        if (activeDomain === 'all') return false;
        var s = typeof l.source === 'object' ? l.source : nodes.find(function (n) { return n.id === l.source; });
        var t = typeof l.target === 'object' ? l.target : nodes.find(function (n) { return n.id === l.target; });
        return !(s && t && s.domain === activeDomain && t.domain === activeDomain);
      });
    }

    // Search highlight
    var searchEl = document.getElementById('kg-search');
    searchEl.addEventListener('input', function () {
      var q = (searchEl.value || '').toLowerCase().trim();
      if (!q) { applyFilter(); return; }
      nodeSel.classed('is-dim', function (d) {
        return d.title.toLowerCase().indexOf(q) < 0;
      });
      linkSel.classed('is-dim', function (l) {
        var s = typeof l.source === 'object' ? l.source : nodes.find(function (n) { return n.id === l.source; });
        var t = typeof l.target === 'object' ? l.target : nodes.find(function (n) { return n.id === l.target; });
        return !(s && t && (s.title.toLowerCase().indexOf(q) >= 0 || t.title.toLowerCase().indexOf(q) >= 0));
      });
    });

    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];
      });
    }
  })();
  </script>`;
  return layout({ title: "Knowledge graph — MuseIQ", active: "graph", body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

export function renderTimeline(opts: {
  user: string;
  points: Array<{ id: string; title: string; title_zh?: string | null; approx_year: number; primary_domain: string | null; child_summary: string | null }>;
} & ChromeOpts): string {
  const { user, points } = opts;
  const lang: Lang = opts.lang ?? "en";
  const langPx = langPrefix(lang);
  const data = points.map((p) => ({
    id: p.id,
    title: (lang === "zh-CN" || lang === "zh-TW") && p.title_zh ? p.title_zh : p.title,
    year: p.approx_year,
    domain: (() => {
      const d = (p.primary_domain ?? "other").toLowerCase();
      return d === "technology" ? "tech" : d;
    })(),
    summary: p.child_summary ?? "",
  }));
  const dataJson = JSON.stringify(data);

  const body = `
  <section class="wiki">
    <div class="container">
      <header class="tt-head">
        <p class="eyebrow">${ti("timeline.eyebrow")}</p>
        <h1>${ti("timeline.title")}</h1>
        <p class="muted">${points.length} ${ti("timeline.lede")}</p>
      </header>

      <div class="tt-legend" aria-label="Domain legend">
        <span class="tt-leg tt-d-history">🏺 ${ti("domain.history")}</span>
        <span class="tt-leg tt-d-art">🎨 ${ti("domain.art")}</span>
        <span class="tt-leg tt-d-science">🦖 ${ti("domain.science")}</span>
        <span class="tt-leg tt-d-tech">⚙️ ${ti("domain.tech")}</span>
        <span class="tt-leg tt-d-culture">🌍 ${ti("domain.culture")}</span>
      </div>

      <div class="tt-frame" id="tt-frame">
        ${points.length === 0
          ? `<p class="muted" style="padding:2rem;">${ti("timeline.empty")}</p>`
          : `<div class="tt-controls">
              <button type="button" data-tt-zoom="-1" aria-label="${tx("timeline.zoomOut", lang)}">−</button>
              <button type="button" data-tt-zoom="+1" aria-label="${tx("timeline.zoomIn", lang)}">＋</button>
              <button type="button" data-tt-reset aria-label="${tx("timeline.reset", lang)}">${ti("timeline.reset")}</button>
            </div>
            <div class="tt-scroll" id="tt-scroll">
              <div class="tt-inner" id="tt-inner">
                <div class="tt-stripes" id="tt-stripes" aria-hidden="true">
                  <div></div><div></div><div></div><div></div><div></div><div></div>
                </div>
                <svg class="tt-edges" id="tt-edges" aria-hidden="true"></svg>
                <div class="tt-grid" id="tt-grid" data-convert-zh></div>
              </div>
            </div>
            <div id="tt-tip" class="tt-tip" hidden></div>`
        }
      </div>
    </div>
  </section>

  <style>
    .tt-head { margin-bottom: 1rem; }
    .tt-legend { display:flex; gap:.5rem; flex-wrap: wrap; margin: 0 0 .9rem; font-size:.8rem; }
    .tt-leg { padding:.2rem .6rem; border-radius:999px; background: var(--bg-elev); border:1px solid var(--border); letter-spacing:.02em; }
    .tt-d-history  { color: var(--d-history-ink);  border-color: color-mix(in srgb, var(--d-history) 36%, transparent); }
    .tt-d-art      { color: var(--d-art-ink);      border-color: color-mix(in srgb, var(--d-art) 36%, transparent); }
    .tt-d-science  { color: var(--d-science-ink);  border-color: color-mix(in srgb, var(--d-science) 36%, transparent); }
    .tt-d-tech     { color: var(--d-tech-ink);     border-color: color-mix(in srgb, var(--d-tech) 36%, transparent); }
    .tt-d-culture  { color: var(--d-culture-ink);  border-color: color-mix(in srgb, var(--d-culture) 36%, transparent); }

    /* Outer frame — heavy Civ-style border with gold inner trim */
    .tt-frame {
      position: relative;
      background:
        radial-gradient(circle at 20% 0%, rgba(217,154,41,.07), transparent 55%),
        radial-gradient(circle at 90% 100%, rgba(30,58,95,.08), transparent 60%),
        linear-gradient(180deg, #F1E6CE 0%, #E8D9B5 100%);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-lg);
      box-shadow:
        inset 0 0 0 1px rgba(217,154,41,.35),
        inset 0 0 0 2px rgba(255,253,248,.6),
        var(--shadow-md);
      overflow: hidden;
    }
    [data-theme="dark"] .tt-frame {
      background:
        radial-gradient(circle at 20% 0%, rgba(233,183,99,.08), transparent 55%),
        radial-gradient(circle at 90% 100%, rgba(120,166,200,.10), transparent 60%),
        linear-gradient(180deg, #1A2334 0%, #111824 100%);
      box-shadow:
        inset 0 0 0 1px rgba(233,183,99,.28),
        inset 0 0 0 2px rgba(255,255,255,.04),
        var(--shadow-md);
    }
    /* Decorative parchment grain via SVG noise */
    .tt-frame::before {
      content: ""; position: absolute; inset: 0; pointer-events: none;
      opacity: .35; mix-blend-mode: multiply;
      background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='220' height='220'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.42  0 0 0 0 0.32  0 0 0 0 0.18  0 0 0 0.18 0'/></filter><rect width='100%25' height='100%25' filter='url(%23n)'/></svg>");
    }
    [data-theme="dark"] .tt-frame::before { opacity: .25; mix-blend-mode: screen; }

    .tt-controls {
      position: absolute; top: .75rem; right: .75rem; z-index: 6;
      display: flex; gap: .3rem;
    }
    .tt-controls button {
      min-width: 36px; height: 36px; padding: 0 .55rem;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: linear-gradient(180deg, var(--bg-elev) 0%, color-mix(in srgb, var(--bg-elev) 80%, var(--accent-soft)) 100%);
      color: var(--ink);
      font-family: 'Fraunces', serif;
      font-size: 1.05rem; font-weight: 600;
      cursor: pointer;
      box-shadow: 0 1px 0 rgba(255,253,248,.5) inset, var(--shadow-sm);
    }
    .tt-controls button:hover {
      border-color: var(--accent);
      color: var(--accent-ink);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 30%, transparent), var(--shadow-sm);
    }
    .tt-controls [data-tt-reset] { font-size: .85rem; font-weight: 500; }

    .tt-scroll {
      overflow-x: auto;
      overflow-y: hidden;
      padding: 4.5rem 1.25rem 1.25rem;
      scrollbar-width: thin;
      scrollbar-color: var(--border-strong) transparent;
    }
    .tt-inner {
      position: relative;
      transform-origin: top left;
      transition: transform .2s var(--ease);
      width: max-content;
    }
    .tt-grid {
      display: grid;
      grid-template-columns: 116px repeat(6, minmax(212px, 1fr));
      grid-template-rows: 68px repeat(5, minmax(122px, auto));
      gap: 0;
      position: relative;
      z-index: 2;
    }
    /* Edges SVG layer underneath the cards */
    .tt-edges {
      position: absolute; inset: 0;
      width: 100%; height: 100%;
      pointer-events: none;
      z-index: 1;
      overflow: visible;
    }

    /* Era band headers (top row) */
    .tt-era {
      grid-row: 1;
      padding: .55rem .85rem .5rem;
      border-bottom: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
      position: relative;
      text-align: center;
    }
    .tt-era + .tt-era { border-left: 1px dashed color-mix(in srgb, var(--border-strong) 70%, transparent); }
    .tt-era::after {
      content: ""; position: absolute; left: 12%; right: 12%; bottom: -4px; height: 2px;
      background: linear-gradient(90deg, transparent, var(--accent), transparent);
      border-radius: 2px;
    }
    .tt-era-name {
      font-family: 'Fraunces', serif; font-weight: 600;
      font-size: .98rem; color: var(--ink); margin: 0;
      letter-spacing: .02em;
    }
    .tt-era-latin {
      display:block; font-family: 'Fraunces', serif; font-style: italic;
      font-size: .68rem; letter-spacing: .22em; text-transform: uppercase;
      color: var(--accent-ink); opacity: .8; margin-top: .1rem;
    }

    /* Row labels (domain) */
    .tt-row {
      grid-column: 1;
      display: flex; align-items: center; justify-content: flex-end;
      padding: .5rem .85rem .5rem .25rem;
      border-right: 2px solid color-mix(in srgb, var(--accent) 45%, transparent);
      position: relative;
    }
    .tt-row::after {
      content: ""; position: absolute; right: -4px; top: 18%; bottom: 18%; width: 2px;
      background: linear-gradient(180deg, transparent, var(--accent), transparent);
      border-radius: 2px;
    }
    .tt-row-label {
      font-family: 'Fraunces', serif; font-weight: 600;
      font-size: .92rem; line-height: 1.15;
      text-align: right;
      color: var(--ink);
    }
    .tt-row-icon { font-size: 1.35rem; display:block; margin-bottom: .15rem; }

    /* Cells (a domain × era container) — transparent so SVG edges show through */
    .tt-cell {
      position: relative;
      padding: .55rem;
      display: flex; flex-direction: column; gap: .5rem;
      min-height: 100%;
    }
    /* Era column tints painted as a backdrop layer behind the edges */
    .tt-stripes {
      position: absolute;
      top: 68px; left: 116px; right: 0; bottom: 0;
      z-index: 0;
      pointer-events: none;
      display: grid;
      grid-template-columns: repeat(6, 1fr);
    }
    .tt-stripes > div:nth-child(odd)  { background: color-mix(in srgb, var(--accent-soft) 16%, transparent); }
    .tt-stripes > div:nth-child(even) { background: color-mix(in srgb, var(--primary-soft) 14%, transparent); }
    [data-theme="dark"] .tt-stripes > div:nth-child(odd)  { background: color-mix(in srgb, var(--accent) 6%, transparent); }
    [data-theme="dark"] .tt-stripes > div:nth-child(even) { background: color-mix(in srgb, var(--primary) 9%, transparent); }

    /* Tech-tree NODE — Civ 7 style stone tablet with gold corner brackets */
    .tt-node {
      position: relative;
      background: linear-gradient(180deg, var(--bg-elev) 0%, color-mix(in srgb, var(--bg-elev) 88%, var(--bg-soft)) 100%);
      border: 1px solid var(--border-strong);
      border-radius: 4px;
      padding: .55rem .65rem .5rem;
      cursor: pointer;
      box-shadow:
        inset 0 1px 0 rgba(255,253,248,.7),
        inset 0 -1px 0 rgba(0,0,0,.04),
        0 1px 2px rgba(30,58,95,.12);
      transition: transform .18s var(--ease), box-shadow .18s var(--ease), border-color .18s var(--ease);
      isolation: isolate;
    }
    [data-theme="dark"] .tt-node {
      box-shadow:
        inset 0 1px 0 rgba(255,255,255,.05),
        inset 0 -1px 0 rgba(0,0,0,.3),
        0 1px 2px rgba(0,0,0,.4);
    }
    /* Gold bracket corners — Civ 7 signature */
    .tt-node::before, .tt-node::after {
      content: ""; position: absolute;
      width: 9px; height: 9px;
      border: 1.5px solid var(--accent);
      pointer-events: none;
      opacity: .85;
    }
    .tt-node::before { top: 2px; left: 2px; border-right: none; border-bottom: none; }
    .tt-node::after  { bottom: 2px; right: 2px; border-left: none; border-top: none; }
    .tt-node:hover {
      transform: translateY(-1px);
      border-color: var(--accent);
      box-shadow:
        inset 0 1px 0 rgba(255,253,248,.7),
        0 0 0 2px color-mix(in srgb, var(--accent) 30%, transparent),
        0 6px 18px rgba(217,154,41,.25);
    }
    .tt-node:hover::before, .tt-node:hover::after { opacity: 1; }

    /* Left rail accent in domain color */
    .tt-node[data-d="history"]  { border-left: 3px solid var(--d-history); }
    .tt-node[data-d="art"]      { border-left: 3px solid var(--d-art); }
    .tt-node[data-d="science"]  { border-left: 3px solid var(--d-science); }
    .tt-node[data-d="tech"]     { border-left: 3px solid var(--d-tech); }
    .tt-node[data-d="culture"]  { border-left: 3px solid var(--d-culture); }
    .tt-node[data-d="other"]    { border-left: 3px solid var(--ink-muted); }

    .tt-node-title {
      font-family: 'Fraunces', serif;
      font-weight: 600;
      font-size: .88rem;
      line-height: 1.2;
      color: var(--ink);
      margin: 0 0 .25rem;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .tt-node-year {
      display: inline-block;
      font-family: 'Fraunces', serif;
      font-style: italic;
      font-size: .68rem;
      letter-spacing: .14em;
      text-transform: uppercase;
      color: var(--accent-ink);
      background: color-mix(in srgb, var(--accent-soft) 80%, transparent);
      border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
      border-radius: 2px;
      padding: .05rem .35rem;
    }

    /* Tooltip */
    .tt-tip {
      position: absolute;
      pointer-events: none;
      background: linear-gradient(180deg, #1F2A3A 0%, #14202F 100%);
      color: #F3E7CC;
      padding: .55rem .75rem;
      border: 1px solid var(--accent);
      border-radius: 4px;
      font-size: .8rem;
      max-width: 300px;
      box-shadow:
        inset 0 0 0 1px rgba(217,154,41,.25),
        0 12px 30px rgba(0,0,0,.35);
      z-index: 20;
      transform: translate(-50%, -100%);
      margin-top: -10px;
    }
    .tt-tip strong { display:block; font-family:'Fraunces',serif; font-size: .92rem; margin-bottom: .25rem; color:#FFFDF8; }
    .tt-tip .tt-tip-year { display:block; color: var(--accent); font-size: .66rem; letter-spacing: .18em; text-transform: uppercase; margin-bottom: .3rem; }
    .tt-tip .tt-tip-sum { line-height: 1.4; opacity:.9; }

    /* Edge paths — gold sinew between same-domain neighbors */
    .tt-edge {
      fill: none;
      stroke: url(#tt-edge-grad);
      stroke-width: 2.6;
      stroke-linecap: round;
      filter: drop-shadow(0 0 2px rgba(168,111,28,.6));
    }

    @media (max-width: 720px) {
      .tt-grid { grid-template-columns: 92px repeat(6, 180px); grid-template-rows: 60px repeat(5, minmax(110px, auto)); }
      .tt-row-label { font-size: .8rem; }
      .tt-era-name { font-size: .85rem; }
      .tt-era-latin { font-size: .6rem; letter-spacing: .14em; }
    }
  </style>

  <script>
  (function () {
    var data = ${dataJson};
    var frame = document.getElementById('tt-frame');
    if (!frame || !data.length) return;
    var grid = document.getElementById('tt-grid');
    var edgesSvg = document.getElementById('tt-edges');
    var inner = document.getElementById('tt-inner');
    var scroll = document.getElementById('tt-scroll');
    var tipEl = document.getElementById('tt-tip');
    if (!grid || !edgesSvg || !inner) return;

    var NAMES = ${JSON.stringify(Object.fromEntries(
      ["era.prehistoric", "era.ancient", "era.medieval", "era.renaissance", "era.industrial", "era.modern",
       "domain.history", "domain.art", "domain.science", "domain.tech", "domain.culture", "domain.other"]
        .map((k) => [k, tx(k, lang)]),
    ))};
    var ERAS = [
      { id: 'prehistoric', label: NAMES['era.prehistoric'], latin: 'Praehistoria',  max: -3000 },
      { id: 'ancient',     label: NAMES['era.ancient'],     latin: 'Antiquitas',    max: 500 },
      { id: 'medieval',    label: NAMES['era.medieval'],    latin: 'Medium Aevum',  max: 1500 },
      { id: 'renaissance', label: NAMES['era.renaissance'], latin: 'Renascentia',   max: 1800 },
      { id: 'industrial',  label: NAMES['era.industrial'],  latin: 'Industria',     max: 1945 },
      { id: 'modern',      label: NAMES['era.modern'],      latin: 'Modernus',      max: Infinity },
    ];
    var DOMAINS = [
      { id: 'history', label: NAMES['domain.history'],    icon: '🏺' },
      { id: 'art', label: NAMES['domain.art'],        icon: '🎨' },
      { id: 'science', label: NAMES['domain.science'],    icon: '🦖' },
      { id: 'tech', label: NAMES['domain.tech'], icon: '⚙️' },
      { id: 'culture', label: NAMES['domain.culture'],    icon: '🌍' },
    ];

    function eraIndex(y) {
      for (var i = 0; i < ERAS.length; i++) if (y < ERAS[i].max) return i;
      return ERAS.length - 1;
    }
    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];
      });
    }
    function formatYear(y) {
      if (y === 0) return '0';
      if (y < 0) {
        var a = Math.abs(y);
        if (a >= 1e6) return (a / 1e6).toFixed(0) + 'M BCE';
        if (a >= 1e3) return (a / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'k BCE';
        return a + ' BCE';
      }
      return y + ' CE';
    }

    // ── 1. Era band header row ────────────────────────────────────────
    ERAS.forEach(function (era, i) {
      var el = document.createElement('div');
      el.className = 'tt-era';
      el.style.gridColumn = (i + 2) + ' / ' + (i + 3);
      el.innerHTML = '<p class="tt-era-name">' + esc(era.label) + '</p>'
        + '<span class="tt-era-latin">' + esc(era.latin) + '</span>';
      grid.appendChild(el);
    });

    // ── 2. Domain row labels + empty cells ────────────────────────────
    var cellRefs = {}; // cellRefs[domain][era] = container element
    DOMAINS.forEach(function (dom, ri) {
      cellRefs[dom.id] = {};
      var label = document.createElement('div');
      label.className = 'tt-row';
      label.style.gridRow = (ri + 2) + ' / ' + (ri + 3);
      label.innerHTML = '<div><span class="tt-row-icon">' + dom.icon + '</span>'
        + '<div class="tt-row-label">' + esc(dom.label) + '</div></div>';
      grid.appendChild(label);

      ERAS.forEach(function (era, ei) {
        var cell = document.createElement('div');
        cell.className = 'tt-cell';
        cell.setAttribute('data-era', String(ei));
        cell.setAttribute('data-domain', dom.id);
        cell.style.gridColumn = (ei + 2) + ' / ' + (ei + 3);
        cell.style.gridRow = (ri + 2) + ' / ' + (ri + 3);
        grid.appendChild(cell);
        cellRefs[dom.id][ei] = cell;
      });
    });

    // ── 3. Bucket data + render nodes ─────────────────────────────────
    var sorted = data.slice().sort(function (a, b) { return a.year - b.year; });
    var nodeEls = []; // chronological order, for connector drawing

    sorted.forEach(function (d) {
      var dom = d.domain;
      if (!cellRefs[dom]) dom = 'other';
      var ei = eraIndex(d.year);
      // unknown domain — drop into culture row as a soft fallback
      var cell = (cellRefs[dom] && cellRefs[dom][ei]) || cellRefs['culture'][ei];
      var node = document.createElement('div');
      node.className = 'tt-node';
      node.setAttribute('data-d', cellRefs[dom] ? dom : 'other');
      node.setAttribute('data-id', d.id);
      node.setAttribute('role', 'button');
      node.setAttribute('tabindex', '0');
      node.innerHTML =
        '<h3 class="tt-node-title">' + esc(d.title) + '</h3>'
        + '<span class="tt-node-year">' + formatYear(d.year) + '</span>';
      cell.appendChild(node);
      nodeEls.push({ el: node, point: d, domain: cellRefs[dom] ? dom : 'other' });
    });

    // ── 4. Interaction: hover tooltip + click navigation ──────────────
    nodeEls.forEach(function (n) {
      var d = n.point;
      n.el.addEventListener('mouseenter', function () {
        if (!tipEl) return;
        var r = n.el.getBoundingClientRect();
        var fr = frame.getBoundingClientRect();
        tipEl.hidden = false;
        tipEl.innerHTML = '<strong>' + esc(d.title) + '</strong>'
          + '<span class="tt-tip-year">' + formatYear(d.year) + '</span>'
          + (d.summary ? '<div class="tt-tip-sum">' + esc(d.summary) + '</div>' : '');
        tipEl.style.left = (r.left - fr.left + r.width / 2) + 'px';
        tipEl.style.top  = (r.top  - fr.top) + 'px';
      });
      n.el.addEventListener('mouseleave', function () { if (tipEl) tipEl.hidden = true; });
      var go = function () {
        window.location.href = '${langPx}/wiki/${user}/exhibits/' + encodeURIComponent(d.id);
      };
      n.el.addEventListener('click', go);
      n.el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
      });
    });

    // Walk the offsetParent chain to get el position relative to root.
    // Coordinates are pre-transform (unscaled), which is what we need
    // so the SVG (also inside .tt-inner) scales with the grid.
    function offsetTo(el, root) {
      var x = 0, y = 0;
      while (el && el !== root) {
        x += el.offsetLeft;
        y += el.offsetTop;
        el = el.offsetParent;
      }
      return { x: x, y: y };
    }

    // ── 5. Draw connector edges between same-domain chronological neighbors
    function drawEdges() {
      while (edgesSvg.firstChild) edgesSvg.removeChild(edgesSvg.firstChild);
      var W = inner.offsetWidth;
      var H = inner.offsetHeight;
      edgesSvg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      edgesSvg.setAttribute('width',  W);
      edgesSvg.setAttribute('height', H);

      var SVG_NS = 'http://www.w3.org/2000/svg';
      var defs = document.createElementNS(SVG_NS, 'defs');
      defs.innerHTML =
        '<linearGradient id="tt-edge-grad" x1="0%" y1="0%" x2="100%" y2="0%">' +
        '  <stop offset="0%"  stop-color="#A86F1C" stop-opacity=".95"/>' +
        '  <stop offset="50%" stop-color="#E0AE40" stop-opacity="1"/>' +
        '  <stop offset="100%" stop-color="#A86F1C" stop-opacity=".95"/>' +
        '</linearGradient>';
      edgesSvg.appendChild(defs);

      var byDomain = {};
      nodeEls.forEach(function (n) {
        (byDomain[n.domain] = byDomain[n.domain] || []).push(n);
      });
      Object.keys(byDomain).forEach(function (dom) {
        var arr = byDomain[dom].slice().sort(function (a, b) { return a.point.year - b.point.year; });
        for (var i = 0; i < arr.length - 1; i++) {
          var a = offsetTo(arr[i].el, inner);
          var b = offsetTo(arr[i + 1].el, inner);
          var ax = a.x + arr[i].el.offsetWidth;
          var ay = a.y + arr[i].el.offsetHeight / 2;
          var bx = b.x;
          var by = b.y + arr[i + 1].el.offsetHeight / 2;
          var dx = Math.max(28, (bx - ax) * 0.45);
          var d  = 'M ' + ax + ' ' + ay
                 + ' C ' + (ax + dx) + ' ' + ay
                 +   ' ' + (bx - dx) + ' ' + by
                 +   ' ' + bx + ' ' + by;
          var path = document.createElementNS(SVG_NS, 'path');
          path.setAttribute('d', d);
          path.setAttribute('class', 'tt-edge');
          edgesSvg.appendChild(path);
        }
      });
    }

    // Draw after layout settles
    requestAnimationFrame(function () { requestAnimationFrame(drawEdges); });
    window.addEventListener('resize', drawEdges);

    // ── 6. Zoom controls (CSS transform on .tt-inner) ─────────────────
    var scale = 1;
    function applyScale() {
      inner.style.transform = 'scale(' + scale + ')';
      // Keep edge layer aligned after scale (it lives inside .tt-inner so it scales too)
    }
    document.querySelectorAll('[data-tt-zoom]').forEach(function (b) {
      b.addEventListener('click', function () {
        var dir = parseInt(b.getAttribute('data-tt-zoom'), 10);
        scale = Math.min(1.8, Math.max(0.5, scale * (dir > 0 ? 1.15 : 0.87)));
        applyScale();
      });
    });
    var reset = document.querySelector('[data-tt-reset]');
    if (reset) reset.addEventListener('click', function () {
      scale = 1; applyScale();
      if (scroll) scroll.scrollTo({ left: 0, top: 0, behavior: 'smooth' });
    });
  })();
  </script>`;
  return layout({ title: "Timeline — MuseIQ", active: "timeline", body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang });
}

export function renderMap(opts: {
  user: string;
  points: Array<{ id: string; title: string; title_zh?: string | null; lat: number; lon: number; primary_domain: string | null; child_summary: string | null }>;
} & ChromeOpts): string {
  const { user, points } = opts;
  const lang: Lang = opts.lang ?? "en";
  const langPx = langPrefix(lang);
  const ptJson = JSON.stringify(points.map((p) => ({
    id: p.id, title: (lang === "zh-CN" || lang === "zh-TW") && p.title_zh ? p.title_zh : p.title, lat: p.lat, lon: p.lon,
    domain: p.primary_domain ?? "",
    summary: p.child_summary ?? "",
  })));
  const body = `
  <section class="wiki">
    <div class="container">
      <h1>${ti("map.title")}</h1>
      <p class="muted">${points.length} ${ti("map.lede")}</p>
      ${points.length === 0
        ? `<p class="muted">${ti("map.empty")}</p>`
        : `<div id="map" style="height:540px;border-radius:1rem;overflow:hidden;border:1px solid var(--border,#e5e7eb);"></div>`
      }
    </div>
  </section>
  <link rel="stylesheet" href="/static/vendor/leaflet/leaflet.css" />
  <script src="/static/vendor/leaflet/leaflet.js"></script>
  <script>
    (function () {
      var pts = ${ptJson};
      if (!pts.length || typeof L === 'undefined') return;
      var map = L.map('map').setView([20, 0], 2);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors',
        maxZoom: 18,
      }).addTo(map);
      var emoji = { history: '🏺', art: '🎨', science: '🦖', tech: '⚙️', technology: '⚙️', culture: '🌍' };
      var bounds = [];
      pts.forEach(function (p) {
        var m = L.marker([p.lat, p.lon]).addTo(map);
        var e = emoji[p.domain] || '📍';
        var summary = p.summary ? '<p style="margin:.4rem 0 0;font-size:.85rem;color:#475569;">' + escapeHtml(p.summary) + '</p>' : '';
        m.bindPopup(
          '<strong>' + e + ' ' + escapeHtml(p.title) + '</strong>' + summary +
          '<p style="margin:.4rem 0 0;"><a href="${langPx}/wiki/${encodeURIComponent(user)}/exhibits/' + encodeURIComponent(p.id) + '">Open wiki page →</a></p>'
        );
        bounds.push([p.lat, p.lon]);
      });
      if (bounds.length > 1) map.fitBounds(bounds, { padding: [40, 40] });
      function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, function (c) {
          return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];
        });
      }
    })();
  </script>`;
  return layout({ title: "Map — MuseIQ", body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}

function formatYear(y: number): string {
  if (y === 0) return "0";
  if (y < 0) {
    const a = Math.abs(y);
    if (a >= 1_000_000) return (a / 1_000_000).toFixed(0) + "M BCE";
    if (a >= 1_000) return (a / 1_000).toFixed(0) + "k BCE";
    return a + " BCE";
  }
  return y + " CE";
}

export function renderLintReport(opts: {
  user: string;
  findings: Array<{ severity: "info" | "warn" | "error"; category: string; path: string | null; message: string }>;
}): string {
  const { user, findings } = opts;
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  const colors: Record<string, string> = {
    error: "background:#fee2e2;color:#991b1b;border-color:#fca5a5;",
    warn: "background:#fef3c7;color:#854d0e;border-color:#fcd34d;",
    info: "background:#dbeafe;color:#1e3a8a;border-color:#93c5fd;",
  };
  const items = findings.length
    ? findings.map((f) => {
        const href = f.path
          ? `/wiki/${encodeURIComponent(user)}/${f.path.split("/").map(encodeURIComponent).join("/")}`
          : null;
        return `<li>
          <span class="lint-sev" style="${colors[f.severity]}">${f.severity}</span>
          <span class="lint-cat">${escapeHtml(f.category)}</span>
          ${href ? `<a href="${href}" class="lint-path">${escapeHtml(f.path ?? "")}</a>` : `<span class="lint-path muted">(no path)</span>`}
          <span class="lint-msg">${escapeHtml(f.message)}</span>
        </li>`;
      }).join("")
    : `<li class="muted">No findings — wiki looks healthy.</li>`;
  const body = `
  <section class="list">
    <div class="container" style="max-width: 900px;">
      <header class="list-header">
        <div class="list-title">
          <p class="eyebrow">Admin · Lint</p>
          <h1>Wiki health for ${escapeHtml(user)}</h1>
          <p class="muted">${findings.length} finding${findings.length === 1 ? "" : "s"}: ${counts.error ?? 0} error · ${counts.warn ?? 0} warn · ${counts.info ?? 0} info</p>
        </div>
        <div><a class="btn btn-ghost btn-sm" href="/admin/photos">← Back to admin</a></div>
      </header>
      <ul class="lint-list">${items}</ul>
    </div>
  </section>
  <style>
    .lint-list { list-style: none; padding: 0; margin: 0; display: grid; gap: .35rem; }
    .lint-list li { display: grid; grid-template-columns: 60px 110px 1fr; gap: .6rem; align-items: baseline; padding: .5rem .75rem; border:1px solid var(--border,#e5e7eb); border-radius:.5rem; background:var(--bg-elev,#fff); font-size:.9rem; }
    .lint-sev { padding: .05rem .4rem; border-radius:999px; font-size:.7rem; font-weight:600; text-align:center; border:1px solid; }
    .lint-cat { font-family: ui-monospace, monospace; color:#475569; font-size:.8rem; }
    .lint-path { font-family: ui-monospace, monospace; font-size:.8rem; }
    .lint-msg { grid-column: 1 / -1; padding-left: 0; color:#334155; }
  </style>`;
  return layout({ title: "Wiki lint — MuseIQ", body });
}

export function renderWikiNotFound(opts: { user: string; path: string } & ChromeOpts): string {
  const { user, path } = opts;
  const lang: Lang = opts.lang ?? "en";
  const L = (p: string) => linkPath(lang, p);
  const body = `
  <section class="error-screen">
    <div class="container error-inner">
      <h1>${tx("wiki.notFoundTitle", lang)}</h1>
      <p class="muted"><code>${escapeHtml(path)}</code></p>
      <p><a class="btn btn-primary" href="${L(`/wiki/${encodeURIComponent(user)}/index`)}">${tx("wiki.backToIndex", lang)}</a></p>
    </div>
  </section>`;
  return layout({ title: `${tx("wiki.notFoundTitle", lang)} — MuseIQ`, body, currentUser: opts.currentUser ?? opts.user, isSignedIn: opts.isSignedIn, lang: opts.lang });
}
