// Museum packs: a compact, offline-ready description of one museum and the
// best-known objects in it, for the iOS app to download before a visit.
// With a pack on the phone, reading a wall label is enough to identify the
// object and show a verified summary with no network at all.
//
// Built from Wikidata (CC0) and Wikipedia lead sections (CC BY-SA 4.0),
// cached in R2. Museum search and "museums near me" come from the Wikidata
// Query Service, and from Wikidata's own search when that service is down
// or throttling.

import {
  fetchExtracts, getEntities, QID_RE, searchItems, sparql,
  type SparqlRow, type WikiLang, type WikimediaEnv,
} from "./client";
import {
  formatWdTime, itemIds, labelFor, loadEntity, normalizeEntity, pickLabels, summaryFor,
  type Labels, type LangKey,
} from "./entity";

export const PACK_VERSION = 1;
const MAX_ITEMS = 300;
const FRESH_DAYS = 30;
const PARTIAL_FRESH_HOURS = 6;

export type PackLang = LangKey;
export const PACK_LANGS: PackLang[] = ["en", "zh-CN", "zh-TW", "es"];

export type MuseumHit = {
  qid: string;
  name: string;
  description?: string;
  country?: string;
  lat?: number;
  lon?: number;
  image?: string;
  distance_km?: number;
};

export type PackItem = {
  qid: string;
  title: string;
  aliases: string[];
  creator?: string;
  date?: string;
  material?: string;
  inventory?: string[];
  description?: string;
  summary?: string;
  summary_lang?: string;        // set when the summary is not in the pack's language
  wikipedia_url?: string;
  image?: string;
};

export type Pack = {
  version: number;
  qid: string;
  lang: PackLang;
  generated_at: string;
  partial?: boolean;            // some summaries could not be fetched; rebuilt sooner
  museum: { qid: string; name: string; description?: string; summary?: string; url?: string; lat?: number; lon?: number; image?: string };
  items: PackItem[];
  attribution: string;
};

/** Label-service fallback chain for a UI language. */
function labelChain(lang: PackLang): string {
  switch (lang) {
    case "zh-CN": return "zh-cn,zh-hans,zh,en";
    case "zh-TW": return "zh-tw,zh-hant,zh,en";
    case "es": return "es,en";
    default: return "en";
  }
}
function wikiFor(lang: PackLang): { wiki: WikiLang; variant?: "zh-cn" | "zh-tw" } {
  if (lang === "zh-CN") return { wiki: "zh", variant: "zh-cn" };
  if (lang === "zh-TW") return { wiki: "zh", variant: "zh-tw" };
  return { wiki: lang === "es" ? "es" : "en" };
}

const qidOf = (uri: string | undefined) => (uri ?? "").split("/").pop() ?? "";
const val = (r: SparqlRow, k: string) => r[k]?.value;

function parsePoint(wkt: string | undefined): { lat: number; lon: number } | null {
  const m = /Point\(([-\d.]+) ([-\d.]+)\)/i.exec(wkt ?? "");
  if (!m) return null;
  const lon = parseFloat(m[1]), lat = parseFloat(m[2]);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

/** Commons file URL scaled to a phone-friendly width. */
function commonsImage(uri: string | undefined, width = 640): string | undefined {
  if (!uri) return undefined;
  const file = uri.split("Special:FilePath/")[1];
  return file ? `https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=${width}` : undefined;
}

function toHits(rows: SparqlRow[]): MuseumHit[] {
  const seen = new Set<string>();
  const out: MuseumHit[] = [];
  for (const r of rows) {
    const qid = qidOf(val(r, "item"));
    if (!QID_RE.test(qid) || seen.has(qid)) continue;
    seen.add(qid);
    const name = val(r, "itemLabel");
    if (!name || name === qid) continue;          // no label in any language we asked for
    const hit: MuseumHit = { qid, name };
    const d = val(r, "itemDescription"); if (d) hit.description = d;
    const c = val(r, "countryLabel"); if (c && !/^Q\d+$/.test(c)) hit.country = c;
    const p = parsePoint(val(r, "coord")); if (p) { hit.lat = p.lat; hit.lon = p.lon; }
    const img = commonsImage(val(r, "image"), 320); if (img) hit.image = img;
    const dist = parseFloat(val(r, "dist") ?? ""); if (Number.isFinite(dist)) hit.distance_km = Math.round(dist * 100) / 100;
    out.push(hit);
  }
  return out;
}

// Museums and the things visitors treat as museums: Q33506 museum (and
// every subclass — art museum, science museum, memorial hall …).
const IS_MUSEUM = "?item wdt:P31/wdt:P279* wd:Q33506.";

// The kinds of museum the fallback search recognises. The query service
// follows every subclass of "museum"; plain search can only match the
// kinds listed here, so it is the second choice.
const MUSEUM_TYPES = [
  "Q33506",    // museum
  "Q207694",   // art museum
  "Q16735822", // history museum
  "Q1970365",  // natural history museum
  "Q588140",   // science museum
  "Q17431399", // national museum
  "Q3329412",  // archaeological museum
  "Q866133",   // university museum
  "Q1007870",  // art gallery
  "Q1863818",  // maritime museum
  "Q2772772",  // military museum
  "Q756102",   // open-air museum
  "Q24699794", // museum building
  "Q2087181",  // historic house museum
  "Q2398990",  // technology museum
  "Q10624527", // biographical museum
  "Q28737012", // museum of culture
  "Q1595639",  // local museum
  "Q4409567",  // prefectural museum
];
const IS_MUSEUM_FILTER = `haswbstatement:${MUSEUM_TYPES.map((t) => `P31=${t}`).join("|")}`;

function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Turn item ids into hits with three API calls at most (items, then country names). */
async function hitsForIds(env: WikimediaEnv, ids: string[], lang: PackLang, from?: { lat: number; lon: number }): Promise<MuseumHit[]> {
  if (!ids.length) return [];
  const raw = await getEntities(env, ids, true);
  const countryOf = new Map<string, string>();
  for (const id of ids) {
    const c = raw[id] ? itemIds(raw[id], "P17")[0] : undefined;
    if (c) countryOf.set(id, c);
  }
  let countryLabels: Record<string, Labels> = {};
  try {
    const countries = await getEntities(env, [...new Set(countryOf.values())], false);
    countryLabels = Object.fromEntries(Object.entries(countries).map(([id, e]) => [id, pickLabels(e.labels)]));
  } catch { /* the country is a nicety; the hit stands without it */ }

  const out: MuseumHit[] = [];
  for (const id of ids) {
    if (!raw[id]) continue;
    const e = normalizeEntity(raw[id], {});
    const name = labelFor(e.labels, lang);
    if (!name) continue;
    const hit: MuseumHit = { qid: id, name };
    const d = labelFor(e.descriptions, lang); if (d) hit.description = d;
    const c = labelFor(countryLabels[countryOf.get(id) ?? ""], lang); if (c) hit.country = c;
    if (e.coords) {
      hit.lat = e.coords.lat; hit.lon = e.coords.lon;
      if (from) hit.distance_km = Math.round(distanceKm(from, e.coords) * 100) / 100;
    }
    if (e.image) hit.image = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(e.image.replace(/ /g, "_"))}?width=320`;
    out.push(hit);
  }
  return out;
}

export async function searchMuseums(env: WikimediaEnv, q: string, lang: PackLang): Promise<MuseumHit[]> {
  const text = q.replace(/["\\\n\r]/g, " ").trim().slice(0, 80);
  if (!text) return [];
  try {
    return await searchMuseumsSparql(env, text, lang);
  } catch (e) {
    console.error("museum search: query service failed, using plain search", e instanceof Error ? e.message : e);
    // Strip search operators so the visitor's text is only ever text.
    const words = text.replace(/[:|()~*]/g, " ").replace(/\s+/g, " ").trim();
    if (!words) return [];
    return (await hitsForIds(env, await searchItems(env, `${words} ${IS_MUSEUM_FILTER}`, 20), lang)).slice(0, 12);
  }
}

async function searchMuseumsSparql(env: WikimediaEnv, text: string, lang: PackLang): Promise<MuseumHit[]> {
  const searchLang = lang === "zh-CN" || lang === "zh-TW" ? "zh" : lang;
  const rows = await sparql(env, `
SELECT ?item ?itemLabel ?itemDescription ?coord ?countryLabel ?image WHERE {
  SERVICE wikibase:mwapi {
    bd:serviceParam wikibase:endpoint "www.wikidata.org"; wikibase:api "EntitySearch";
                    mwapi:search "${text}"; mwapi:language "${searchLang}"; mwapi:limit "30".
    ?item wikibase:apiOutputItem mwapi:item. ?num wikibase:apiOrdinal true.
  }
  ${IS_MUSEUM}
  OPTIONAL { ?item wdt:P625 ?coord } OPTIONAL { ?item wdt:P17 ?country } OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${labelChain(lang)}". }
} ORDER BY ?num LIMIT 40`, 20_000);
  return toHits(rows).slice(0, 12);
}

export async function nearbyMuseums(env: WikimediaEnv, lat: number, lon: number, radiusKm: number, lang: PackLang): Promise<MuseumHit[]> {
  const r = Math.min(50, Math.max(0.2, radiusKm));
  try {
    return await nearbyMuseumsSparql(env, lat, lon, r, lang);
  } catch (e) {
    console.error("nearby museums: query service failed, using plain search", e instanceof Error ? e.message : e);
    const ids = await searchItems(env, `nearcoord:${Math.round(r * 1000)}m,${lat.toFixed(4)},${lon.toFixed(4)} ${IS_MUSEUM_FILTER}`, 40);
    const hits = await hitsForIds(env, ids, lang, { lat, lon });
    return hits
      .filter((h) => h.distance_km !== undefined && h.distance_km <= r)
      .sort((a, b) => (a.distance_km ?? 0) - (b.distance_km ?? 0))
      .slice(0, 25);
  }
}

async function nearbyMuseumsSparql(env: WikimediaEnv, lat: number, lon: number, r: number, lang: PackLang): Promise<MuseumHit[]> {
  const rows = await sparql(env, `
SELECT ?item ?itemLabel ?itemDescription ?coord ?dist ?countryLabel ?image WHERE {
  SERVICE wikibase:around {
    ?item wdt:P625 ?coord.
    bd:serviceParam wikibase:center "Point(${lon.toFixed(5)} ${lat.toFixed(5)})"^^geo:wktLiteral;
                    wikibase:radius "${r}"; wikibase:distance ?dist.
  }
  ${IS_MUSEUM}
  OPTIONAL { ?item wdt:P17 ?country } OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${labelChain(lang)}". }
} ORDER BY ?dist LIMIT 60`, 25_000);
  return toHits(rows).slice(0, 25);
}

function yearText(iso: string | undefined, lang: PackLang): string | undefined {
  const m = /^(-?)0*(\d+)-/.exec(iso ?? "");
  if (!m) return undefined;
  const year = (m[1] ? -1 : 1) * parseInt(m[2], 10);
  return year ? formatWdTime({ year, precision: 9 }, lang) : undefined;
}

const joined = (s: string | undefined) =>
  (s ?? "").split("; ").map((x) => x.trim()).filter((x) => x && !x.startsWith("http") && !/^Q\d+$/.test(x));

function titleFromArticle(url: string | undefined): string | null {
  if (!url) return null;
  try { return decodeURIComponent(url.split("/wiki/")[1] ?? "").replace(/_/g, " ") || null; } catch { return null; }
}

export async function buildPack(env: WikimediaEnv, db: D1Database, qid: string, lang: PackLang): Promise<Pack | null> {
  const museumEntity = await loadEntity(env, db, qid);
  if (!museumEntity) return null;
  const { wiki, variant } = wikiFor(lang);

  // 1. The museum's best-known objects: in its collection (or one of its
  //    departments) or located there, ranked by how many Wikipedias cover them.
  const top = await sparql(env, `
SELECT ?item (MAX(?s) AS ?sl) WHERE {
  ?c wdt:P361? wd:${qid}.
  ?item wdt:P195|wdt:P276 ?c.
  ?item wikibase:sitelinks ?s. FILTER(?s > 0)
} GROUP BY ?item ORDER BY DESC(?sl) LIMIT ${MAX_ITEMS}`);
  const ids = top.map((r) => qidOf(val(r, "item"))).filter((id) => QID_RE.test(id) && id !== qid);

  // 2. What a label would say about each of them.
  const rows = ids.length ? await sparql(env, `
SELECT ?item ?itemLabel ?itemDescription (SAMPLE(?en) AS ?enLabel) (SAMPLE(?ttl) AS ?nativeTitle)
       (GROUP_CONCAT(DISTINCT ?creatorLabel; separator="; ") AS ?creators) (SAMPLE(?date) AS ?inception)
       (GROUP_CONCAT(DISTINCT ?materialLabel; separator="; ") AS ?materials)
       (GROUP_CONCAT(DISTINCT ?inv; separator="; ") AS ?inventory)
       (SAMPLE(?img) AS ?image) (SAMPLE(?art) AS ?article) (SAMPLE(?artEn) AS ?articleEn) (SAMPLE(?coll) AS ?collection) WHERE {
  VALUES ?item { ${ids.map((id) => `wd:${id}`).join(" ")} }
  OPTIONAL { ?item rdfs:label ?en. FILTER(LANG(?en) = "en") }
  OPTIONAL { ?item wdt:P1476 ?ttl. }
  OPTIONAL { ?item wdt:P170 ?creator. }
  OPTIONAL { ?item wdt:P571 ?date. }
  OPTIONAL { ?item wdt:P186 ?material. }
  OPTIONAL { ?item wdt:P217 ?inv. }
  OPTIONAL { ?item wdt:P18 ?img. }
  OPTIONAL { ?item wdt:P195 ?coll. }
  OPTIONAL { ?art schema:about ?item; schema:isPartOf <https://${wiki}.wikipedia.org/>. }
  ${wiki === "en" ? "" : "OPTIONAL { ?artEn schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>. }"}
  SERVICE wikibase:label {
    bd:serviceParam wikibase:language "${labelChain(lang)}".
    ?item rdfs:label ?itemLabel; schema:description ?itemDescription.
    ?creator rdfs:label ?creatorLabel. ?material rdfs:label ?materialLabel.
  }
} GROUP BY ?item ?itemLabel ?itemDescription`, 55_000) : [];
  // "Located in the museum" also matches galas, cafés and the building's own
  // wings. Keep what a visitor can stand in front of: something catalogued
  // in a collection, or with a maker, a material or an accession number.
  const isExhibit = (r: SparqlRow) =>
    !!(val(r, "collection") || joined(val(r, "creators")).length || joined(val(r, "materials")).length || val(r, "inventory"));
  const byId = new Map(rows.filter(isExhibit).map((r) => [qidOf(val(r, "item")), r]));

  // 3. Wikipedia lead sections, in the pack's language where the article
  //    exists and in English otherwise.
  let partial = false;
  const onThrottled = () => { partial = true; };
  const local = new Map<string, string>();        // qid → article title
  const english = new Map<string, string>();
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) continue;
    const t = titleFromArticle(val(r, "article"));
    if (t) { local.set(id, t); continue; }
    const te = titleFromArticle(val(r, "articleEn"));
    if (te) english.set(id, te);
  }
  const localExtracts = await fetchExtracts(env, wiki, [...local.values()], { variant, onThrottled });
  const enExtracts = english.size && !partial ? await fetchExtracts(env, "en", [...english.values()], { onThrottled }) : new Map();

  const items: PackItem[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    const title = r && val(r, "itemLabel");
    if (!r || !title || title === id) continue;
    const item: PackItem = { qid: id, title, aliases: [] };
    for (const a of [val(r, "enLabel"), val(r, "nativeTitle")]) {
      if (a && a !== title && !item.aliases.includes(a)) item.aliases.push(a);
    }
    const creators = joined(val(r, "creators")); if (creators.length) item.creator = creators.slice(0, 3).join("; ");
    const date = yearText(val(r, "inception"), lang); if (date) item.date = date;
    const materials = joined(val(r, "materials")); if (materials.length) item.material = materials.slice(0, 4).join("; ");
    const inv = joined(val(r, "inventory")); if (inv.length) item.inventory = inv.slice(0, 4);
    const desc = val(r, "itemDescription"); if (desc) item.description = desc;
    const img = commonsImage(val(r, "image")); if (img) item.image = img;
    const lt = local.get(id), et = english.get(id);
    const s = lt ? localExtracts.get(lt) : et ? enExtracts.get(et) : undefined;
    if (s) {
      item.summary = s.extract;
      item.wikipedia_url = s.url;
      if (!lt && wiki !== "en") item.summary_lang = "en";
    }
    items.push(item);
  }

  const ms = summaryFor(museumEntity, lang);
  const pack: Pack = {
    version: PACK_VERSION,
    qid,
    lang,
    generated_at: new Date().toISOString(),
    museum: {
      qid,
      name: labelFor(museumEntity.labels, lang) ?? qid,
      description: labelFor(museumEntity.descriptions, lang),
      summary: ms?.summary.extract,
      url: ms?.summary.url,
      lat: museumEntity.coords?.lat,
      lon: museumEntity.coords?.lon,
      image: museumEntity.image ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(museumEntity.image)}?width=640` : undefined,
    },
    items,
    attribution:
      "Facts from Wikidata (CC0). Summaries from Wikipedia, licensed CC BY-SA 4.0 — see each item's wikipedia_url for authors. Images are on Wikimedia Commons under their own licenses.",
  };
  if (partial) pack.partial = true;
  return pack;
}

const packKey = (qid: string, lang: PackLang) => `packs/v${PACK_VERSION}/${qid}/${lang}.json`;

/** Cached pack if still fresh, else null. */
export async function getStoredPack(bucket: R2Bucket, qid: string, lang: PackLang): Promise<string | null> {
  const obj = await bucket.get(packKey(qid, lang));
  if (!obj) return null;
  const ageMs = Date.now() - obj.uploaded.getTime();
  const maxMs = obj.customMetadata?.partial === "1" ? PARTIAL_FRESH_HOURS * 3600_000 : FRESH_DAYS * 86400_000;
  if (ageMs > maxMs) return null;
  return obj.text();
}

export async function storePack(bucket: R2Bucket, pack: Pack): Promise<string> {
  const body = JSON.stringify(pack);
  await bucket.put(packKey(pack.qid, pack.lang), body, {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
    customMetadata: { partial: pack.partial ? "1" : "0", items: String(pack.items.length) },
  });
  return body;
}
