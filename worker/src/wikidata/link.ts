// Entity linking: tie a wiki page to the Wikidata item it is about, so the
// page can show verified facts and a Wikipedia summary — and so two pages
// that turn out to be the same thing ("Baroque", "Baroque Style") can be
// merged.
//
// The matcher is deliberately conservative. A page with no link is merely
// plain; a page linked to the wrong item shows a child wrong facts with an
// encyclopedia's authority. Every rule below errs toward "no match".

import {
  getEntities, searchEntities,
  type RawEntity, type WikimediaEnv,
} from "./client";
import { hydrateEntity, isEntityFresh, itemIds, pickLabels, saveEntity, bestSnaks } from "./entity";
import { sha256Hex } from "../wiki/util";

export const LINKABLE_KINDS = [
  "person", "place", "period", "style", "technique", "material", "civilization", "museum", "concept", "exhibit",
] as const;

// ───────────────────────────── type vocabularies (P31 values) ─────────────────────────────

/** Never the subject of a museum wiki page. */
const NEVER = new Set([
  "Q4167410",   // Wikimedia disambiguation page
  "Q13406463",  // Wikimedia list article
  "Q4167836",   // Wikimedia category
  "Q11266439",  // Wikimedia template
  "Q13442814",  // scholarly article
  "Q101352",    // family name
  "Q202444",    // given name
]);
/** Homonyms that hijack general terms: works and organisations named after the idea. */
const NOT_A_TOPIC = new Set([
  "Q5",         // human
  "Q11424",     // film
  "Q482994",    // album
  "Q7366",      // song
  "Q134556",    // single
  "Q215380",    // musical group
  "Q7889",      // video game
  "Q5398426",   // television series
  "Q571",       // book
  "Q7725634",   // literary work
  "Q3305213",   // painting
  "Q4830453",   // business
  "Q41298",     // magazine
  "Q1002697",   // periodical
  "Q11032",     // newspaper
  "Q16521",     // taxon — handled separately for materials/concepts below
]);
const PERSON_TYPES = new Set([
  "Q5",         // human
  "Q178885",    // deity
  "Q4271324",   // mythical character
  "Q22989102",  // Greek mythological figure
  "Q20643955",  // human biblical figure
  "Q95074",     // fictional character
  "Q15632617",  // fictional human
  "Q11688446",  // Roman deity
]);
const MUSEUM_WORDS = /museum|gallery|galler|museo|musée|institut|collection|library|博物|美术|美術|艺术馆|藝術館|纪念馆|紀念館/i;

// ───────────────────────────── name comparison ─────────────────────────────

export function normName(s: string | undefined | null): string {
  if (!s) return "";
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^(the|a|an)\s+/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Chinese names differ in interpuncts and spacing, not in substance. */
function normZh(s: string | undefined | null): string {
  return (s ?? "").normalize("NFKC").replace(/[\s·•‧・\-—,，、()（）《》「」"“”]/g, "");
}

// ───────────────────────────── scoring ─────────────────────────────

export type LinkContext = { personQids: Set<string> };
const ACCEPT = 5;

/** 0 = not the same thing. Higher = more confident. */
export function scoreCandidate(
  kind: string,
  title: string,
  titleZh: string | null,
  e: RawEntity,
  rank: number,
  ctx: LinkContext,
): number {
  const types = itemIds(e, "P31");
  if (types.some((t) => NEVER.has(t))) return 0;

  const want = normName(title);
  const exactEn = !!want && normName(e.labels?.en?.value) === want;
  const aliasEn = !!want && (e.aliases?.en ?? []).some((a) => normName(a.value) === want);
  const zhNames: string[] = [];
  for (const k of ["zh", "zh-cn", "zh-hans", "zh-tw", "zh-hant"]) {
    if (e.labels?.[k]) zhNames.push(e.labels[k].value);
    for (const a of e.aliases?.[k] ?? []) zhNames.push(a.value);
  }
  const wantZh = normZh(titleZh);
  const zhMatch = !!wantZh && zhNames.some((n) => normZh(n) === wantZh);
  if (!exactEn && !aliasEn && !zhMatch) return 0;       // the names must agree in some language

  const hasWiki = !!(e.sitelinks?.enwiki || e.sitelinks?.zhwiki);
  const has = (pid: string) => bestSnaks(e, pid).length > 0;
  let score = (exactEn ? 3 : aliasEn ? 2 : 0) + (zhMatch ? 3 : 0) + (hasWiki ? 1 : 0) + (rank === 0 ? 1 : 0);

  switch (kind) {
    case "person":
      if (!types.some((t) => PERSON_TYPES.has(t)) && !has("P569")) return 0;
      return score + 3;

    case "place":
      if (types.includes("Q5")) return 0;
      if (!has("P625") && !has("P17") && !has("P30")) return 0;
      return score + 2;

    case "museum": {
      if (!has("P625") && !has("P131") && !has("P17")) return 0;
      const text = `${e.labels?.en?.value ?? ""} ${e.descriptions?.en?.value ?? ""} ${zhNames.join(" ")}`;
      if (!MUSEUM_WORDS.test(text)) return 0;
      return score + 3;
    }

    case "exhibit": {
      if (types.includes("Q5")) return 0;
      const creators = itemIds(e, "P170");
      if (creators.some((c) => ctx.personQids.has(c))) return score + 4;   // maker agrees: strong
      // We know who made it and Wikidata names someone else: a different work.
      if (ctx.personQids.size && creators.length) return 0;
      // No maker to confirm with (most antiquities): the object must be a
      // collection item and its name must agree in English *and* Chinese.
      const isObject = has("P195") || has("P276") || has("P186") || has("P170");
      if (!(isObject && zhMatch && (exactEn || aliasEn))) return 0;
      return score;
    }

    default: {
      // period, style, technique, material, civilization, concept
      if (types.some((t) => NOT_A_TOPIC.has(t) && t !== "Q16521")) return 0;
      if (!hasWiki) return 0;
      if (kind === "concept" && !(exactEn && (zhMatch || rank === 0))) return 0;
      return score;
    }
  }
}

// ───────────────────────────── linker ─────────────────────────────

type PageLite = { user_id: string; path: string; kind: string; title: string; frontmatter_json: string | null };
export type LinkOutcome = { user: string; path: string; title: string; qid: string | null; label?: string; score?: number; merged?: number; error?: string };

async function findMatch(
  env: WikimediaEnv,
  page: PageLite,
  titleZh: string | null,
  ctx: LinkContext,
): Promise<{ raw: RawEntity; score: number } | null> {
  const tryQuery = async (query: string, language: string, limit: number, title = page.title) => {
    const hits = await searchEntities(env, query, language, limit);
    if (!hits.length) return null;
    const raws = await getEntities(env, hits.map((h) => h.id), true);
    let best: { raw: RawEntity; score: number } | null = null;
    hits.forEach((h, rank) => {
      const raw = raws[h.id];
      if (!raw) return;
      const score = scoreCandidate(page.kind, title, titleZh, raw, rank, ctx);
      if (score >= ACCEPT && (!best || score > best.score)) best = { raw, score };
    });
    return best as { raw: RawEntity; score: number } | null;
  };
  const viaEn = await tryQuery(page.title, "en", 6);
  if (viaEn) return viaEn;
  // "Niitsitapi (Blackfeet)": look the name up without its bracketed note.
  // Only the part before the bracket is used — what is inside is as often a
  // qualifier ("Marche (Italy)") as a second name.
  const bare = /^([^()]{3,}?)\s*[(（][^()（）]+[)）]$/.exec(page.title.trim())?.[1]?.trim();
  if (bare && bare !== page.title) {
    const viaBare = await tryQuery(bare, "en", 6, bare);
    if (viaBare) return viaBare;
  }
  if (!titleZh) return null;
  // Chinese collections are often better covered under their Chinese name.
  return tryQuery(titleZh, "zh", 4);
}

async function linkOne(env: WikimediaEnv, db: D1Database, page: PageLite): Promise<LinkOutcome> {
  const out: LinkOutcome = { user: page.user_id, path: page.path, title: page.title, qid: null };
  let titleZh: string | null = null;
  try {
    const fm = page.frontmatter_json ? JSON.parse(page.frontmatter_json) : {};
    if (typeof fm.title_zh === "string" && fm.title_zh.trim()) titleZh = fm.title_zh.trim();
  } catch { /* no frontmatter */ }

  const ctx: LinkContext = { personQids: new Set() };
  if (page.kind === "exhibit") {
    const people = await db
      .prepare(
        `SELECT wp.qid FROM wiki_links wl
         JOIN wiki_pages wp ON wp.user_id = wl.user_id AND wp.path = wl.dst_path
         WHERE wl.user_id = ?1 AND wl.src_path = ?2 AND wp.kind = 'person' AND wp.qid IS NOT NULL`,
      )
      .bind(page.user_id, page.path)
      .all<{ qid: string }>();
    for (const r of people.results ?? []) ctx.personQids.add(r.qid);
  }

  const match = await findMatch(env, page, titleZh, ctx);
  const now = new Date().toISOString();
  if (!match) {
    await db.prepare("UPDATE wiki_pages SET qid_checked_at = ?3 WHERE user_id = ?1 AND path = ?2").bind(page.user_id, page.path, now).run();
    return out;
  }
  const qid = match.raw.id;
  if (!(await isEntityFresh(db, qid))) await saveEntity(db, await hydrateEntity(env, match.raw));
  await db.prepare("UPDATE wiki_pages SET qid = ?3, qid_checked_at = ?4 WHERE user_id = ?1 AND path = ?2").bind(page.user_id, page.path, qid, now).run();
  out.qid = qid;
  out.label = pickLabels(match.raw.labels).en;
  out.score = match.score;
  if (page.kind !== "exhibit") out.merged = await mergeDuplicates(db, page.user_id, page.kind, qid);
  return out;
}

/**
 * Link up to `limit` pages that have not been looked at yet. Entity pages
 * go before exhibits, because an exhibit is confirmed through its maker.
 * A failed lookup (network, rate limit) leaves the page for the next run.
 */
export async function linkBatch(
  env: WikimediaEnv,
  db: D1Database,
  limit: number,
  onlyUser?: string,
  onlyPaths?: string[],
): Promise<LinkOutcome[]> {
  const kinds = LINKABLE_KINDS.map((k) => `'${k}'`).join(",");
  let rows: D1Result<PageLite>;
  if (onlyUser && onlyPaths?.length) {
    // Re-check named pages, whether or not they were looked at before.
    const paths = onlyPaths.slice(0, limit);
    const marks = paths.map((_, n) => `?${n + 2}`).join(",");
    rows = await db
      .prepare(
        `SELECT user_id, path, kind, title, frontmatter_json FROM wiki_pages
         WHERE user_id = ?1 AND kind IN (${kinds}) AND path IN (${marks})
         ORDER BY CASE kind WHEN 'exhibit' THEN 1 ELSE 0 END, inbound_links DESC`,
      )
      .bind(onlyUser, ...paths)
      .all<PageLite>();
  } else {
    rows = await db
      .prepare(
        `SELECT user_id, path, kind, title, frontmatter_json FROM wiki_pages
         WHERE qid_checked_at IS NULL AND kind IN (${kinds}) AND (?2 IS NULL OR user_id = ?2)
         ORDER BY CASE kind WHEN 'exhibit' THEN 1 ELSE 0 END, inbound_links DESC
         LIMIT ?1`,
      )
      .bind(limit, onlyUser ?? null)
      .all<PageLite>();
  }
  const out: LinkOutcome[] = [];
  for (const page of rows.results ?? []) {
    try {
      if (out.length) await new Promise((r) => setTimeout(r, 300));   // stay well under Wikimedia's burst limit
      out.push(await linkOne(env, db, page));
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error("wikidata link failed", page.path, error);
      out.push({ user: page.user_id, path: page.path, title: page.title, qid: null, error });
      break;      // most likely rate-limited or offline: stop, retry next tick
    }
  }
  return out;
}

// ───────────────────────────── merging duplicates ─────────────────────────────

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Rewrite links to `from` so they point at `to`. Longer paths sharing the prefix are left alone. */
export function rewriteWikiLinks(body: string, userId: string, from: string, to: string): string {
  const re = new RegExp(`(/wiki/${escapeRegex(userId)}/)${escapeRegex(from)}(?=[)"'#?\\s<]|$)`, "g");
  return body.replace(re, `$1${to}`);
}

/**
 * Fold `from` into `to`: links and source counts move, linking pages are
 * rewritten, and a redirect (with the old body, so the merge can be undone)
 * takes the old page's place. One transaction.
 */
export async function mergePage(db: D1Database, userId: string, from: string, to: string, reason: string): Promise<boolean> {
  if (from === to) return false;
  const dup = await db.prepare("SELECT body, source_count, title FROM wiki_pages WHERE user_id = ?1 AND path = ?2").bind(userId, from).first<{ body: string; source_count: number; title: string }>();
  const canon = await db.prepare("SELECT path FROM wiki_pages WHERE user_id = ?1 AND path = ?2").bind(userId, to).first<{ path: string }>();
  if (!dup || !canon) return false;

  const now = new Date().toISOString();
  const linking = await db
    .prepare(
      `SELECT path, body FROM wiki_pages
       WHERE user_id = ?1 AND path != ?2
         AND path IN (SELECT src_path FROM wiki_links WHERE user_id = ?1 AND dst_path = ?2)`,
    )
    .bind(userId, from)
    .all<{ path: string; body: string }>();

  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO wiki_redirects (user_id, from_path, to_path, reason, archived_body, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(user_id, from_path) DO UPDATE SET to_path = excluded.to_path, reason = excluded.reason, archived_body = excluded.archived_body, created_at = excluded.created_at`,
    ).bind(userId, from, to, reason, dup.body, now),
    // Anything that already redirected to the duplicate now goes straight to the survivor.
    db.prepare("UPDATE wiki_redirects SET to_path = ?3 WHERE user_id = ?1 AND to_path = ?2").bind(userId, from, to),
  ];
  for (const p of linking.results ?? []) {
    const body = rewriteWikiLinks(p.body, userId, from, to);
    if (body === p.body) continue;
    stmts.push(
      db.prepare("UPDATE wiki_pages SET body = ?3, body_hash = ?4, updated_at = ?5 WHERE user_id = ?1 AND path = ?2")
        .bind(userId, p.path, body, await sha256Hex(body), now),
    );
  }
  stmts.push(
    db.prepare(
      `INSERT OR IGNORE INTO wiki_links (user_id, src_path, dst_path, relation)
       SELECT user_id, src_path, ?3, relation FROM wiki_links WHERE user_id = ?1 AND dst_path = ?2 AND src_path != ?3`,
    ).bind(userId, from, to),
    db.prepare("DELETE FROM wiki_links WHERE user_id = ?1 AND (dst_path = ?2 OR src_path = ?2)").bind(userId, from),
    db.prepare("UPDATE wiki_pages SET source_count = source_count + ?3, updated_at = ?4 WHERE user_id = ?1 AND path = ?2").bind(userId, to, dup.source_count, now),
    db.prepare("DELETE FROM wiki_pages WHERE user_id = ?1 AND path = ?2").bind(userId, from),
    db.prepare(
      `UPDATE wiki_pages SET
         inbound_links  = (SELECT COUNT(*) FROM wiki_links wl WHERE wl.user_id = wiki_pages.user_id AND wl.dst_path = wiki_pages.path),
         outbound_links = (SELECT COUNT(*) FROM wiki_links wl WHERE wl.user_id = wiki_pages.user_id AND wl.src_path = wiki_pages.path)
       WHERE user_id = ?1`,
    ).bind(userId),
    db.prepare("INSERT INTO wiki_log (user_id, ts, kind, ref_path, message, meta_json) VALUES (?1, ?2, 'merge', ?3, ?4, ?5)")
      .bind(userId, now, to, `Merged "${dup.title}" into this page`, JSON.stringify({ from, to, reason })),
  );
  await db.batch(stmts);
  return true;
}

/** Merge same-kind pages that resolved to the same Wikidata item. Returns how many were folded away. */
export async function mergeDuplicates(db: D1Database, userId: string, kind: string, qid: string): Promise<number> {
  const rows = await db
    .prepare(
      `SELECT path FROM wiki_pages WHERE user_id = ?1 AND kind = ?2 AND qid = ?3
       ORDER BY inbound_links DESC, LENGTH(path) ASC, created_at ASC`,
    )
    .bind(userId, kind, qid)
    .all<{ path: string }>();
  const paths = (rows.results ?? []).map((r) => r.path);
  let merged = 0;
  for (const dup of paths.slice(1)) {
    if (await mergePage(db, userId, dup, paths[0], `same Wikidata item ${qid}`)) merged++;
  }
  return merged;
}

/** Where `path` lives now, if it was merged away. */
export async function resolveRedirect(db: D1Database, userId: string, path: string): Promise<string | null> {
  const row = await db.prepare("SELECT to_path FROM wiki_redirects WHERE user_id = ?1 AND from_path = ?2").bind(userId, path).first<{ to_path: string }>();
  return row?.to_path ?? null;
}

export async function loadRedirects(db: D1Database, userId: string): Promise<Map<string, string>> {
  const rows = await db.prepare("SELECT from_path, to_path FROM wiki_redirects WHERE user_id = ?1").bind(userId).all<{ from_path: string; to_path: string }>();
  return new Map((rows.results ?? []).map((r) => [r.from_path, r.to_path]));
}
