// Normalised view of a Wikidata item: the few facts a museum visitor cares
// about, labels in the site's languages, and Wikipedia lead summaries.
// Cached in D1 (wikidata_entities) and shared by every user's wiki.

import {
  fetchSummary, getEntities, QID_RE,
  type RawEntity, type RawSnak, type WikiLang, type WikiSummary, type WikimediaEnv,
} from "./client";

export type LangKey = "en" | "zh-CN" | "zh-TW" | "es";
export type Labels = Partial<Record<LangKey, string>>;

export type WdTime = { year: number; month?: number; day?: number; precision: number };
export type FactKey =
  | "born" | "died" | "birthplace" | "citizenship" | "occupation" | "movement"
  | "creator" | "inception" | "material" | "collection" | "location" | "inventory"
  | "genre" | "start" | "end" | "country" | "instance";
export type Fact =
  | { key: FactKey; time: WdTime }
  | { key: FactKey; items: Array<{ qid: string; labels: Labels }> }
  | { key: FactKey; text: string };

export type EntityData = {
  qid: string;
  labels: Labels;
  descriptions: Labels;
  aliases: Partial<Record<WikiLang, string[]>>;  // other names, per language
  types: string[];                              // P31 values
  facts: Fact[];
  coords?: { lat: number; lon: number };
  image?: string;                               // Commons file name (P18)
  summaries: Partial<Record<WikiLang, WikiSummary>>;
};

// property → fact, in display order
const FACT_PROPS: Array<{ pid: string; key: FactKey; max: number }> = [
  { pid: "P170", key: "creator", max: 3 },
  { pid: "P571", key: "inception", max: 1 },
  { pid: "P569", key: "born", max: 1 },
  { pid: "P19", key: "birthplace", max: 1 },
  { pid: "P570", key: "died", max: 1 },
  { pid: "P580", key: "start", max: 1 },
  { pid: "P582", key: "end", max: 1 },
  { pid: "P186", key: "material", max: 4 },
  { pid: "P217", key: "inventory", max: 2 },
  { pid: "P195", key: "collection", max: 2 },
  { pid: "P276", key: "location", max: 1 },
  { pid: "P136", key: "genre", max: 2 },
  { pid: "P135", key: "movement", max: 3 },
  { pid: "P106", key: "occupation", max: 3 },
  { pid: "P27", key: "citizenship", max: 2 },
  { pid: "P17", key: "country", max: 1 },
  { pid: "P31", key: "instance", max: 2 },
];

export function pickLabels(src: Record<string, { value: string }> | undefined): Labels {
  if (!src) return {};
  const out: Labels = {};
  const en = src.en?.value;
  const cn = src["zh-cn"]?.value ?? src["zh-hans"]?.value ?? src.zh?.value;
  const tw = src["zh-tw"]?.value ?? src["zh-hant"]?.value;
  const es = src.es?.value;
  if (en) out.en = en;
  if (cn) out["zh-CN"] = cn;
  if (tw) out["zh-TW"] = tw;
  if (es) out.es = es;
  return out;
}

/** Best statements for a property: preferred rank if any, else normal; never deprecated. */
export function bestSnaks(e: RawEntity, pid: string): RawSnak[] {
  const all = (e.claims?.[pid] ?? []).filter((c) => c.rank !== "deprecated" && c.mainsnak?.snaktype === "value");
  const preferred = all.filter((c) => c.rank === "preferred");
  return (preferred.length ? preferred : all).map((c) => c.mainsnak!) ;
}

export function itemIds(e: RawEntity, pid: string): string[] {
  const out: string[] = [];
  for (const s of bestSnaks(e, pid)) {
    const v = s.datavalue?.value as { id?: string } | undefined;
    if (s.datavalue?.type === "wikibase-entityid" && v?.id && QID_RE.test(v.id)) out.push(v.id);
  }
  return out;
}

function parseTime(s: RawSnak): WdTime | null {
  if (s.datavalue?.type !== "time") return null;
  const v = s.datavalue.value as { time?: string; precision?: number };
  const m = /^([+-])(\d+)-(\d\d)-(\d\d)T/.exec(v.time ?? "");
  if (!m) return null;
  const year = (m[1] === "-" ? -1 : 1) * parseInt(m[2], 10);
  const precision = v.precision ?? 9;
  if (precision < 6) return null;               // coarser than a millennium: not useful here
  const t: WdTime = { year, precision };
  if (precision >= 10 && m[3] !== "00") t.month = parseInt(m[3], 10);
  if (precision >= 11 && m[4] !== "00") t.day = parseInt(m[4], 10);
  return t;
}

/**
 * Turn a raw entity into EntityData. `refLabels` supplies labels for the
 * items its statements point at (creator, birthplace, …).
 */
export function normalizeEntity(e: RawEntity, refLabels: Record<string, Labels>): EntityData {
  const aliases: EntityData["aliases"] = {};
  const aliasSources: Array<[WikiLang, string[]]> = [["en", ["en"]], ["zh", ["zh", "zh-cn", "zh-hans"]], ["es", ["es"]]];
  for (const [lang, codes] of aliasSources) {
    const list: string[] = [];
    for (const code of codes) {
      for (const a of e.aliases?.[code] ?? []) if (list.length < 6 && !list.includes(a.value)) list.push(a.value);
    }
    if (list.length) aliases[lang] = list;
  }
  // "Country" and "where it is" describe things that have a place: a
  // building, a town, an object in a collection. On an idea (Baroque, oil
  // paint) Wikidata's values for them are incidental and read as nonsense.
  const has = (pid: string) => bestSnaks(e, pid).length > 0;
  const isPlaced = has("P625");
  const isObject = has("P195") || has("P170") || has("P217");
  const facts: Fact[] = [];
  for (const { pid, key, max } of FACT_PROPS) {
    if (key === "country" && !isPlaced) continue;
    if (key === "location" && !isObject && !isPlaced) continue;
    const snaks = bestSnaks(e, pid);
    if (!snaks.length) continue;
    const kind = snaks[0].datavalue?.type;
    if (kind === "time") {
      const t = parseTime(snaks[0]);
      if (t) facts.push({ key, time: t });
    } else if (kind === "wikibase-entityid") {
      const items = itemIds(e, pid).slice(0, max).map((qid) => ({ qid, labels: refLabels[qid] ?? {} })).filter((i) => Object.keys(i.labels).length);
      if (items.length) facts.push({ key, items });
    } else if (kind === "string") {
      const text = snaks.slice(0, max).map((s) => String(s.datavalue?.value ?? "")).filter(Boolean).join("; ");
      if (text) facts.push({ key, text: text.slice(0, 120) });
    }
  }
  const data: EntityData = {
    qid: e.id,
    labels: pickLabels(e.labels),
    descriptions: pickLabels(e.descriptions),
    aliases,
    types: itemIds(e, "P31"),
    facts,
    summaries: {},
  };
  const coord = bestSnaks(e, "P625")[0]?.datavalue;
  if (coord?.type === "globecoordinate") {
    const v = coord.value as { latitude?: number; longitude?: number; globe?: string };
    if (typeof v.latitude === "number" && typeof v.longitude === "number" && (!v.globe || v.globe.endsWith("/Q2"))) {
      data.coords = { lat: v.latitude, lon: v.longitude };
    }
  }
  const img = bestSnaks(e, "P18")[0]?.datavalue;
  if (img?.type === "string" && typeof img.value === "string") data.image = img.value;
  return data;
}

/** QIDs whose labels normalizeEntity will want. */
export function referencedIds(e: RawEntity): string[] {
  const ids = new Set<string>();
  for (const { pid, max } of FACT_PROPS) for (const id of itemIds(e, pid).slice(0, max)) ids.add(id);
  return [...ids];
}

const SITE: Record<WikiLang, string> = { en: "enwiki", zh: "zhwiki", es: "eswiki" };

/** Build EntityData from an already-fetched raw entity (2–4 more requests). */
export async function hydrateEntity(env: WikimediaEnv, raw: RawEntity): Promise<EntityData> {
  const refs = referencedIds(raw);
  const refLabels: Record<string, Labels> = {};
  if (refs.length) {
    const got = await getEntities(env, refs, false);
    for (const [id, r] of Object.entries(got)) refLabels[id] = pickLabels(r.labels);
  }
  const data = normalizeEntity(raw, refLabels);
  await Promise.all((Object.keys(SITE) as WikiLang[]).map(async (wiki) => {
    const title = raw.sitelinks?.[SITE[wiki]]?.title;
    if (!title) return;
    try {
      const s = await fetchSummary(env, wiki, title);
      if (s) data.summaries[wiki] = s;
    } catch (e) {
      console.error("summary fetch failed", wiki, raw.id, e instanceof Error ? e.message : e);
    }
  }));
  return data;
}

const CACHE_DAYS = 45;

export async function getCachedEntity(db: D1Database, qid: string): Promise<EntityData | null> {
  const row = await db.prepare("SELECT data_json, fetched_at FROM wikidata_entities WHERE qid = ?1").bind(qid).first<{ data_json: string; fetched_at: string }>();
  if (!row) return null;
  try { return JSON.parse(row.data_json) as EntityData; } catch { return null; }
}

export async function isEntityFresh(db: D1Database, qid: string): Promise<boolean> {
  const row = await db.prepare("SELECT fetched_at FROM wikidata_entities WHERE qid = ?1").bind(qid).first<{ fetched_at: string }>();
  return !!row && Date.now() - Date.parse(row.fetched_at) < CACHE_DAYS * 86400_000;
}

export async function saveEntity(db: D1Database, data: EntityData): Promise<void> {
  await db
    .prepare(
      `INSERT INTO wikidata_entities (qid, data_json, fetched_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(qid) DO UPDATE SET data_json = excluded.data_json, fetched_at = excluded.fetched_at`,
    )
    .bind(data.qid, JSON.stringify(data), new Date().toISOString())
    .run();
}

/** Cached entity, fetching and caching it on a miss. Null if Wikidata has no such item. */
export async function loadEntity(env: WikimediaEnv, db: D1Database, qid: string): Promise<EntityData | null> {
  if (!QID_RE.test(qid)) return null;
  if (await isEntityFresh(db, qid)) return getCachedEntity(db, qid);
  const raw = (await getEntities(env, [qid], true))[qid];
  if (!raw) return getCachedEntity(db, qid);
  const data = await hydrateEntity(env, raw);
  await saveEntity(db, data);
  return data;
}

// ───────────────────────────── display helpers ─────────────────────────────

export function labelFor(labels: Labels | undefined, lang: LangKey): string | undefined {
  if (!labels) return undefined;
  if (lang === "zh-TW") return labels["zh-TW"] ?? labels["zh-CN"] ?? labels.en;
  if (lang === "zh-CN") return labels["zh-CN"] ?? labels["zh-TW"] ?? labels.en;
  if (lang === "es") return labels.es ?? labels.en;
  return labels.en ?? labels.es ?? labels["zh-CN"];
}

const ORDINAL_EN = (n: number) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
};
const ROMAN = (n: number) => {
  const map: Array<[number, string]> = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  let out = "";
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
};
const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "15 April 1452", "c. 1600s", "3rd century BCE", "公元前1350年" … */
export function formatWdTime(t: WdTime, lang: LangKey): string {
  const zh = lang === "zh-CN" || lang === "zh-TW";
  const bce = t.year < 0;
  const y = Math.abs(t.year);
  const era = (s: string) => (bce ? (zh ? `公元前${s}` : lang === "es" ? `${s} a. C.` : `${s} BCE`) : s);
  if (t.precision <= 6) {
    const n = Math.max(1, Math.ceil(y / 1000));
    return era(zh ? `${n}千纪` : lang === "es" ? `${ROMAN(n)} milenio` : `${ORDINAL_EN(n)} millennium`);
  }
  if (t.precision === 7) {
    const n = Math.max(1, Math.ceil(y / 100));
    return era(zh ? `${n}世纪` : lang === "es" ? `siglo ${ROMAN(n)}` : `${ORDINAL_EN(n)} century`);
  }
  if (t.precision === 8) {
    const d = Math.floor(y / 10) * 10;
    return era(zh ? `${d}年代` : lang === "es" ? `década de ${d}` : `${d}s`);
  }
  if (t.month && t.day) {
    if (zh) return era(`${y}年${t.month}月${t.day}日`);
    if (lang === "es") return era(`${t.day} de ${MONTHS_ES[t.month - 1]} de ${y}`);
    return era(`${t.day} ${MONTHS_EN[t.month - 1]} ${y}`);
  }
  if (t.month) {
    if (zh) return era(`${y}年${t.month}月`);
    if (lang === "es") return era(`${MONTHS_ES[t.month - 1]} de ${y}`);
    return era(`${MONTHS_EN[t.month - 1]} ${y}`);
  }
  return era(zh ? `${y}年` : String(y));
}

export function summaryFor(data: EntityData, lang: LangKey): { wiki: WikiLang; summary: WikiSummary } | null {
  const order: WikiLang[] = lang === "zh-CN" || lang === "zh-TW" ? ["zh", "en"] : lang === "es" ? ["es", "en"] : ["en"];
  for (const w of order) {
    const s = data.summaries[w];
    if (s) return { wiki: w, summary: s };
  }
  return null;
}
