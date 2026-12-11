// Thin clients for the Wikimedia APIs. Everything here runs server-side, so
// readers never talk to Wikipedia/Wikidata themselves — that keeps the site
// working where those hosts are blocked, and keeps reader IPs private.
//
// Rate limits (https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits):
// a client that does not identify itself gets 10 requests a minute; one with
// a compliant User-Agent — "<app>/<version> (<contact URL or email>)" — gets
// 200. Set WIKIMEDIA_USER_AGENT (wrangler.toml [vars]) to get the higher
// limit; without it the linker crawls and museum packs come out partial.

export type WikimediaEnv = { WIKIMEDIA_USER_AGENT?: string };

/** True when requests carry contact details and so get the normal rate limit. */
export function isIdentified(env: WikimediaEnv): boolean {
  return /\(.*(@|https?:\/\/).*\)/.test(env.WIKIMEDIA_USER_AGENT ?? "");
}

const DEFAULT_UA = "museum-guide-worker/1.2";
const WD_API = "https://www.wikidata.org/w/api.php";
const WDQS = "https://query.wikidata.org/sparql";

export const QID_RE = /^Q[1-9]\d{0,9}$/;

export class WikimediaError extends Error {
  status?: number;
  constructor(msg: string, status?: number) {
    super(msg);
    this.status = status;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson<T>(env: WikimediaEnv, url: string, opts: { headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<T> {
  const ua = env.WIKIMEDIA_USER_AGENT || DEFAULT_UA;
  // Wikimedia throttles bursts with 429 + a short Retry-After, and answers
  // 503 when overloaded. Wait as told, a few times.
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { "User-Agent": ua, "Api-User-Agent": ua, Accept: "application/json", ...opts.headers },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      });
    } catch (e) {
      throw new WikimediaError(`request failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.ok) {
      const body = (await res.json()) as T;
      // The action API reports its own failures (lagged servers, rate
      // limits, bad parameters) with HTTP 200 and an `error` object. That
      // must never be read as "no results": a page would be recorded as
      // having no match when the question was never answered.
      const apiError = (body as { error?: { code?: unknown; info?: unknown } } | null)?.error;
      if (apiError && typeof apiError === "object" && typeof apiError.code === "string") {
        const busy = apiError.code === "maxlag" || apiError.code === "ratelimited";
        throw new WikimediaError(`API error ${apiError.code} from ${new URL(url).host}`, busy ? 429 : 502);
      }
      return body;
    }
    await res.body?.cancel();       // the error body is never useful here
    const retryAfter = Number(res.headers.get("retry-after"));
    if ((res.status === 429 || res.status === 503) && attempt < 3 && Number.isFinite(retryAfter) && retryAfter <= 5) {
      await sleep((Math.max(retryAfter, 1) + attempt) * 1000);
      continue;
    }
    throw new WikimediaError(`HTTP ${res.status} from ${new URL(url).host}`, res.status);
  }
}

// ───────────────────────────── Wikidata action API ─────────────────────────────

export type SearchHit = { id: string; label?: string; description?: string; matchType?: string; matchText?: string };

export async function searchEntities(env: WikimediaEnv, query: string, language: string, limit = 7): Promise<SearchHit[]> {
  const u = new URL(WD_API);
  u.search = new URLSearchParams({
    action: "wbsearchentities",
    search: query.slice(0, 200),
    language,
    uselang: language,
    type: "item",
    limit: String(limit),
    format: "json",
  }).toString();
  const d = await getJson<{ search?: Array<{ id: string; label?: string; description?: string; match?: { type?: string; text?: string } }> }>(env, u.toString());
  return (d.search ?? []).map((s) => ({ id: s.id, label: s.label, description: s.description, matchType: s.match?.type, matchText: s.match?.text }));
}

/**
 * Full-text search over Wikidata items (CirrusSearch), which understands
 * `haswbstatement:` and `nearcoord:` filters. Returns item ids, best first.
 */
export async function searchItems(env: WikimediaEnv, srsearch: string, limit = 20): Promise<string[]> {
  const u = new URL(WD_API);
  u.search = new URLSearchParams({
    action: "query",
    list: "search",
    srsearch: srsearch.slice(0, 600),
    srnamespace: "0",
    srlimit: String(Math.min(50, limit)),
    srprop: "",
    format: "json",
  }).toString();
  const d = await getJson<{ query?: { search?: Array<{ title: string }> } }>(env, u.toString(), { timeoutMs: 15_000 });
  return (d.query?.search ?? []).map((h) => h.title).filter((t) => QID_RE.test(t));
}

export type RawSnak = { snaktype?: string; datavalue?: { type: string; value: unknown } };
export type RawEntity = {
  id: string;
  missing?: string;
  labels?: Record<string, { value: string }>;
  descriptions?: Record<string, { value: string }>;
  aliases?: Record<string, Array<{ value: string }>>;
  claims?: Record<string, Array<{ rank?: string; mainsnak?: RawSnak }>>;
  sitelinks?: Record<string, { title: string }>;
};

export const LABEL_LANGS = "en|zh|zh-cn|zh-hans|zh-tw|zh-hant|es";

/** Up to 50 ids per call (API limit). `full` adds claims + sitelinks. */
export async function getEntities(env: WikimediaEnv, ids: string[], full: boolean): Promise<Record<string, RawEntity>> {
  const out: Record<string, RawEntity> = {};
  for (let i = 0; i < ids.length; i += 50) {
    const u = new URL(WD_API);
    u.search = new URLSearchParams({
      action: "wbgetentities",
      ids: ids.slice(i, i + 50).join("|"),
      props: full ? "labels|descriptions|aliases|claims|sitelinks" : "labels",
      languages: LABEL_LANGS,
      sitefilter: "enwiki|zhwiki|eswiki",
      format: "json",
    }).toString();
    const d = await getJson<{ entities?: Record<string, RawEntity> }>(env, u.toString(), { timeoutMs: 15_000 });
    for (const [id, e] of Object.entries(d.entities ?? {})) {
      if (e.missing === undefined) out[id] = e;
    }
  }
  return out;
}

// ───────────────────────────── Wikidata Query Service ─────────────────────────────

export type SparqlRow = Record<string, { type: string; value: string } | undefined>;

export async function sparql(env: WikimediaEnv, query: string, timeoutMs = 45_000): Promise<SparqlRow[]> {
  const d = await getJson<{ results?: { bindings?: SparqlRow[] } }>(
    env,
    `${WDQS}?query=${encodeURIComponent(query)}`,
    { headers: { Accept: "application/sparql-results+json" }, timeoutMs },
  );
  return d.results?.bindings ?? [];
}

// ───────────────────────────── Wikipedia ─────────────────────────────

export type WikiLang = "en" | "zh" | "es";
export type WikiSummary = { title: string; extract: string; url: string };

/** Chinese Wikipedia stores one text and converts script on the way out. */
function variantFor(wiki: WikiLang, variant?: "zh-cn" | "zh-tw"): "zh-cn" | "zh-tw" | null {
  return wiki === "zh" ? (variant ?? "zh-cn") : null;
}

export function articleUrl(wiki: WikiLang, title: string): string {
  return `https://${wiki}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
}

/** Lead-section summary of one article, or null if it has none. */
export async function fetchSummary(env: WikimediaEnv, wiki: WikiLang, title: string, variant?: "zh-cn" | "zh-tw"): Promise<WikiSummary | null> {
  const v = variantFor(wiki, variant);
  const url = `https://${wiki}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}?redirect=true`;
  try {
    const d = await getJson<{ type?: string; title?: string; extract?: string; content_urls?: { desktop?: { page?: string } } }>(
      env, url, { headers: v ? { "Accept-Language": v } : {} },
    );
    if (!d.extract || d.type === "disambiguation") return null;
    return { title: d.title ?? title, extract: clipExtract(d.extract), url: d.content_urls?.desktop?.page ?? articleUrl(wiki, title) };
  } catch (e) {
    if (e instanceof WikimediaError && e.status === 404) return null;
    throw e;
  }
}

/**
 * Lead-section extracts for many articles: 20 titles per request (API cap
 * for intro extracts). Returns a map keyed by the title that was asked for.
 */
export async function fetchExtracts(
  env: WikimediaEnv,
  wiki: WikiLang,
  titles: string[],
  opts: { variant?: "zh-cn" | "zh-tw"; concurrency?: number; onThrottled?: () => void } = {},
): Promise<Map<string, WikiSummary>> {
  const out = new Map<string, WikiSummary>();
  let throttled = false;
  const v = variantFor(wiki, opts.variant);
  const chunks: string[][] = [];
  for (let i = 0; i < titles.length; i += 20) chunks.push(titles.slice(i, i + 20));

  const runChunk = async (chunk: string[]) => {
    const u = new URL(`https://${wiki}.wikipedia.org/w/api.php`);
    const params: Record<string, string> = {
      action: "query",
      prop: "extracts|info",
      inprop: "url",
      exintro: "1",
      explaintext: "1",
      exlimit: "20",
      redirects: "1",
      titles: chunk.join("|"),
      format: "json",
      formatversion: "2",
    };
    if (v) params.variant = v;
    u.search = new URLSearchParams(params).toString();
    type Resp = {
      query?: {
        normalized?: Array<{ from: string; to: string }>;
        redirects?: Array<{ from: string; to: string }>;
        pages?: Array<{ title: string; extract?: string; fullurl?: string; missing?: boolean }>;
      };
    };
    let d: Resp;
    try {
      d = await getJson<Resp>(env, u.toString(), { timeoutMs: 20_000 });
    } catch (e) {
      console.error("wikipedia extracts failed", wiki, e instanceof Error ? e.message : e);
      if (e instanceof WikimediaError && e.status === 429) throttled = true;
      return;                       // a pack with some summaries missing beats no pack
    }
    const hop = new Map<string, string>();
    for (const n of d.query?.normalized ?? []) hop.set(n.from, n.to);
    const redirect = new Map<string, string>();
    for (const r of d.query?.redirects ?? []) redirect.set(r.from, r.to);
    const byTitle = new Map<string, { title: string; extract?: string; fullurl?: string }>();
    for (const p of d.query?.pages ?? []) if (!p.missing) byTitle.set(p.title, p);
    for (const asked of chunk) {
      let t = hop.get(asked) ?? asked;
      t = redirect.get(t) ?? t;
      const p = byTitle.get(t);
      if (p?.extract) out.set(asked, { title: p.title, extract: clipExtract(p.extract), url: p.fullurl ?? articleUrl(wiki, p.title) });
    }
  };

  const n = Math.min(3, Math.max(1, opts.concurrency ?? 3));     // Wikimedia asks for 3 or fewer at once
  for (let i = 0; i < chunks.length && !throttled; i += n) {
    await Promise.all(chunks.slice(i, i + n).map(runChunk));
  }
  if (throttled && opts.onThrottled) opts.onThrottled();
  return out;
}

/** Trim an extract to roughly `max` characters, ending on a sentence. */
export function clipExtract(text: string, max = 700): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("。"), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > max * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "") + "…";
}
