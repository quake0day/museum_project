export function nowISO(): string {
  return new Date().toISOString();
}

export function decodeDataUrl(dataUrl: string): {
  bytes: Uint8Array;
  contentType: string;
  ext: string;
} {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) throw new Error("invalid base64 image format");
  const contentType = match[1];
  const base64 = match[2];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const subtype = contentType.split("/")[1].split("+")[0].toLowerCase();
  const ext = subtype === "jpeg" ? "jpg" : subtype;
  return { bytes, contentType, ext };
}

export function normalizeId(id: string): string {
  if (!id) return crypto.randomUUID();
  const s = id.replace(/-/g, "").toLowerCase();
  if (s.length === 32 && /^[0-9a-f]{32}$/.test(s)) {
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
  }
  return id;
}

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (ch) =>
    ch === "&" ? "&amp;" :
    ch === "<" ? "&lt;" :
    ch === ">" ? "&gt;" :
    ch === '"' ? "&quot;" : "&#39;"
  );
}

export function escapeAttr(s: string): string {
  return escapeHtml(s);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t).toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Bilingual date — emits paired <span data-lang> blocks so the active
// <html lang> picks the right locale-formatted variant. Used in places
// where the date is the only language signal on a card / row.
export function formatDateBilingual(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const opts: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  };
  const d = new Date(t);
  const en    = d.toLocaleString("en-US",  opts);
  const zh_CN = d.toLocaleString("zh-CN",  opts);
  const zh_TW = d.toLocaleString("zh-TW",  opts);
  const es    = d.toLocaleString("es",     opts);
  return `<span data-lang="en">${en}</span>` +
         `<span data-lang="zh-CN">${zh_CN}</span>` +
         `<span data-lang="zh-TW">${zh_TW}</span>` +
         `<span data-lang="es">${es}</span>`;
}

export function truncate(s: string, n: number): string {
  if (!s) return "";
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}

// ─── crypto / cookie helpers (admin session) ───

const enc = new TextEncoder();

function bytesToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmacSign(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return bytesToBase64Url(sig);
}

// Constant-time string compare to mitigate timing attacks on token / password checks.
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signSession(secret: string, ttlSeconds = 8 * 3600): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `admin:${exp}`;
  const sig = await hmacSign(secret, payload);
  return `${exp}.${sig}`;
}

export async function verifySession(secret: string, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const expStr = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const exp = parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = await hmacSign(secret, `admin:${exp}`);
  return timingSafeEqual(expected, sig);
}

// ─── language detection (CJK heuristic) ───
//
// Returns 'en' if mostly Latin letters, 'zh' if mostly CJK characters,
// 'mixed' when both meaningfully present, 'unknown' for empty/symbols-only.
// This drives the data-lang attribute on user-generated content so the
// per-page lang toggle can hide non-matching items via CSS.
export type LangTag = "en" | "zh" | "mixed" | "unknown";

export function detectLang(s: string | null | undefined): LangTag {
  if (!s) return "unknown";
  const text = String(s);
  if (!text.trim()) return "unknown";
  let cjk = 0;
  let latin = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    // CJK Unified Ideographs + Extension A + B + Japanese kana ranges.
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x20000 && cp <= 0x2a6df) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7a3) // Hangul too — counts as non-Latin
    ) {
      cjk++;
    } else if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
      latin++;
    }
  }
  const total = cjk + latin;
  if (total === 0) return "unknown";
  const cjkRatio = cjk / total;
  if (cjkRatio > 0.5) return "zh";
  if (cjkRatio < 0.1) return "en";
  return "mixed";
}

// ─── user identity ───
//
// Slugify a free-text name into a stable user_id: lowercase letters and
// digits of any script, joined by hyphens, max 32 chars.
// "Si Chen" → "si-chen", "Chen" → "chen", "小明" → "小明".
export function slugifyUserName(s: string): string | null {
  if (typeof s !== "string") return null;
  const slug = s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")       // strip Latin diacritics: é → e
    .normalize("NFC")                      // recompose Hangul etc.
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return slug.length >= 1 && slug.length <= 32 ? slug : null;
}

/** True when `s` is already in canonical slug form. */
export function isUserSlug(s: string): boolean {
  return typeof s === "string" && s.length > 0 && slugifyUserName(s) === s;
}

// Sign/verify a session token. Format: `<encoded user_id>.<exp>.<sig>` with
// the signature over `user:<user_id>:<exp>` so swapping the user_id
// invalidates the token. The user_id is percent-encoded so non-ASCII names
// survive cookies and Authorization headers; for ASCII slugs the encoding is
// the identity, so tokens issued before Unicode names keep verifying.
async function hmacForUser(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return bytesToBase64Url(sig);
}

export async function signUserToken(
  secret: string,
  userId: string,
  ttlSeconds = 30 * 24 * 3600,
): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = await hmacForUser(secret, `user:${userId}:${exp}`);
  return `${encodeURIComponent(userId)}.${exp}.${sig}`;
}

/** Verify signature + expiry. Returns the user and expiry (unix seconds) so
 *  the caller can also compare the issue time against users.session_epoch. */
export async function verifyUserTokenDetailed(
  secret: string,
  token: string | undefined,
): Promise<{ user: string; exp: number } | null> {
  if (!token) return null;
  const dot1 = token.indexOf(".");
  if (dot1 <= 0) return null;
  const dot2 = token.indexOf(".", dot1 + 1);
  if (dot2 <= dot1) return null;
  let user: string;
  try {
    user = decodeURIComponent(token.slice(0, dot1));
  } catch {
    return null;
  }
  const expStr = token.slice(dot1 + 1, dot2);
  const sig = token.slice(dot2 + 1);
  if (!isUserSlug(user)) return null;
  if (!/^[0-9]{1,12}$/.test(expStr)) return null;
  const exp = parseInt(expStr, 10);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
  const expected = await hmacForUser(secret, `user:${user}:${exp}`);
  return timingSafeEqual(expected, sig) ? { user, exp } : null;
}

export async function verifyUserToken(
  secret: string,
  token: string | undefined,
): Promise<string | null> {
  return (await verifyUserTokenDetailed(secret, token))?.user ?? null;
}

export function parseCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const parts = header.split(/;\s*/);
  for (const p of parts) {
    const eq = p.indexOf("=");
    if (eq < 0) continue;
    if (p.slice(0, eq) === name) return decodeURIComponent(p.slice(eq + 1));
  }
  return undefined;
}
