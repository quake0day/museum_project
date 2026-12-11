import { Hono } from "hono";
import type { Context } from "hono";
import {
  deleteInteractionCascade,
  getInteractionById,
  getInteractions,
  getStats,
  saveInteractionRow,
  ensureUserRow,
  getUserRow,
  getUserByEmail,
  setPendingPin,
  activatePendingPin,
  clearPendingPin,
  setRecoveryToken,
  clearRecoveryToken,
  replaceActivePin,
} from "./db";
import type { UserRow } from "./db";
import {
  renderAdminList,
  renderAdminLogin,
  renderError,
  renderHome,
  renderList,
  renderWikiPage,
  renderWikiSyntheticPage,
  renderWikiNotFound,
  renderWikiSearch,
  renderLintReport,
  renderTimeline,
  renderMap,
  renderQuests,
  renderWikiAsk,
  renderCompare,
  renderQuiz,
  renderStudentHome,
  renderEncyclopediaIndex,
  renderKnowledgeGraph,
  renderLogin,
  renderSecurity,
  renderForgotPin,
  renderResetPin,
} from "./templates";
import type { SecurityState } from "./templates";
import {
  decodeDataUrl,
  normalizeId,
  nowISO,
  parseCookie,
  signSession,
  signUserToken,
  slugifyUserName,
  timingSafeEqual,
  verifySession,
  verifyUserTokenDetailed,
} from "./util";
import {
  attemptLogin,
  bumpSessionEpoch,
  claimAccount,
  clientIp,
  isReservedName,
  rateLimitOk,
} from "./account";
import type { Lang } from "./i18n";
import { SUPPORTED as LANGS, SEGMENT_LANG, negotiateLang, tx } from "./i18n";
import {
  hashPin,
  verifyPin,
  isValidPin,
  generateToken,
  hashToken,
  verifyToken,
} from "./auth";
import { sendEmail, pinVerifyTemplate, pinRecoveryTemplate } from "./email";
import { analyseImage, availableModels } from "./ai/vision";
import { getAiProvider } from "./ai";
import { ingestExhibit } from "./wiki/ingest";
import { getWikiPage, getInboundLinks, getInboundExhibits, getCoOccurringEntities, wikiStats, searchWiki } from "./wiki/db";
import type { WikiPageRow } from "./wiki/db";
import { translateEntityPage, findStaleEntityPages } from "./wiki/translate";
import { buildIndexPage, buildLogPage } from "./wiki/index_render";
import { buildEncyclopedia } from "./wiki/encyclopedia";
import { buildKnowledgeGraph } from "./wiki/graph";
import { runLint } from "./wiki/lint";
import { getMapPoints, getTimelinePoints } from "./wiki/views";
import { evaluateQuests } from "./wiki/quests";
import { buildDashboard } from "./wiki/dashboard";
import { askWiki } from "./wiki/query";
import { comparePages } from "./wiki/compare";
import { generateQuiz } from "./wiki/quiz";
import { defaultModel, streamAnswer, StreamError, type ChatTurn } from "./ai/stream";
import { linkBatch, resolveRedirect } from "./wikidata/link";
import { getCachedEntity } from "./wikidata/entity";
import { QID_RE, isIdentified } from "./wikidata/client";
import { buildPack, getStoredPack, nearbyMuseums, searchMuseums, storePack, PACK_LANGS, type PackLang } from "./wikidata/packs";

export type Bindings = {
  DB: D1Database;
  MEDIA: R2Bucket;
  AI?: any;                      // Cloudflare Workers AI binding
  PAGE_SIZE?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_SESSION_SECRET?: string;
  AI_PROVIDER?: string;
  AI_MODEL_CHAT?: string;
  DEEPSEEK_API_KEY?: string;
  ANALYZE_DEFAULT_MODEL?: string;  // model id the app uses unless the user picks one
  WIKIMEDIA_USER_AGENT?: string;   // "<app>/<version> (<contact>)", per Wikimedia's API etiquette
  WIKIDATA_LINKING?: string;       // "off" stops the cron linker
  WIKIDATA_BATCH_SIZE?: string;    // pages linked per cron tick (default 4)
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_BASE_URL?: string;
  GEMINI_API_KEY?: string;
  DEFAULT_USER_ID?: string;
  RESEND_API_KEY?: string;
  MUSEIQ_FROM_EMAIL?: string;
};

const ADMIN_COOKIE = "museiq_admin";
const ADMIN_TTL_SECONDS = 8 * 3600;
const USER_COOKIE = "museiq_user";
const USER_TTL_SECONDS = 30 * 24 * 3600;

const LANG_COOKIE = "museiq_lang";
const LANG_TTL_SECONDS = 365 * 24 * 3600;

// Hono context vars for the user identity, set by the auth middleware below.
type Variables = {
  currentUser: string;     // resolved per request — cookie if signed-in, else default
  isSignedIn: boolean;     // distinguishes "viewer = default" from "actually logged in"
  lang: Lang;              // user's preferred UI language (en | zh)
};

type InteractionRequest = {
  id?: string;
  response?: string;
  image?: string;
  date?: string;
  label?: string;        // OCR text of the exhibit's wall label
  museum_qid?: string;   // Wikidata id of the museum, when the app knows it
  lang?: string;         // language the explanation was written in
};

// Upload limits for POST /api/interactions/list.
const UPLOAD_MAX_ITEMS = 10;
const UPLOAD_MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const UPLOAD_MAX_BODY_BYTES = 48 * 1024 * 1024;
const UPLOAD_DAILY_ITEMS = 500;
// SVG is deliberately absent: /media serves uploads from this origin, and an
// SVG can carry script.
const UPLOAD_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/gif"]);

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// URL-based language routing. Paths starting with /cn, /tw, /en set the
// language and re-dispatch with the prefix stripped, so all downstream
// routes (and link helpers) only ever see the canonical (unprefixed) path
// plus c.var.lang.
//
// The trick to passing lang through the re-dispatch: we splice an extra
// `museiq_lang=<lang>` entry into the outgoing request's Cookie header,
// which the cookie middleware below picks up the same way it would for a
// real browser cookie. The user's actual cookie is also set on the OUTGOING
// response so the next non-prefixed visit remembers the choice.
app.use("*", async (c, next) => {
  const url = new URL(c.req.url);
  const m = url.pathname.match(/^\/(cn|tw|en|es)(\/|$)/);
  if (m) {
    const newLang = SEGMENT_LANG[m[1]];
    // Strip the prefix
    const stripped = url.pathname.slice(m[0].endsWith("/") ? m[0].length - 1 : m[0].length) || "/";
    url.pathname = stripped;
    // Build a new request whose Cookie header reflects the URL-chosen lang
    const incomingCookie = c.req.raw.headers.get("cookie") || "";
    const cookieParts = incomingCookie
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith(`${LANG_COOKIE}=`));
    cookieParts.push(`${LANG_COOKIE}=${encodeURIComponent(newLang)}`);
    const newHeaders = new Headers(c.req.raw.headers);
    newHeaders.set("cookie", cookieParts.join("; "));
    const newReq = new Request(url.toString(), {
      method: c.req.raw.method,
      headers: newHeaders,
      body: ["GET", "HEAD"].includes(c.req.raw.method) ? undefined : c.req.raw.body,
      redirect: "manual",
    });
    const child = await app.fetch(newReq, c.env, c.executionCtx);
    // Persist the choice on the outgoing response so next no-prefix visit
    // remembers it.
    const headers = new Headers(child.headers);
    headers.append(
      "Set-Cookie",
      `${LANG_COOKIE}=${encodeURIComponent(newLang)}; Secure; SameSite=Lax; Path=/; Max-Age=${LANG_TTL_SECONDS}`,
    );
    return new Response(child.body, { status: child.status, headers });
  }
  await next();
});

// Baseline security headers on everything the worker renders.
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
  c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
});

// Resolve the current user once per request. The session token travels in
// the museiq_user cookie (browsers) or an `Authorization: Bearer` header
// (iOS). Falls back to DEFAULT_USER_ID so anonymous browsing still sees the
// public showcase.
//
// A valid signature is not enough: the account must have a PIN, and the
// token must have been issued after users.session_epoch. That is what kills
// sessions minted back when a name alone was enough to sign in, and what
// signs other devices out after a PIN change.
app.use("*", async (c, next) => {
  const secret = sessionSecret(c.env);
  let user = defaultUserId(c.env);
  let signedIn = false;
  if (secret) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") || "")?.[1];
    const token = bearer || parseCookie(c.req.raw.headers.get("cookie"), USER_COOKIE);
    const verified = await verifyUserTokenDetailed(secret, token);
    if (verified && !isReservedName(verified.user, defaultUserId(c.env))) {
      try {
        const row = await c.env.DB
          .prepare("SELECT pin_hash, session_epoch FROM users WHERE user_id = ?1")
          .bind(verified.user)
          .first<{ pin_hash: string | null; session_epoch: number | null }>();
        const issuedAt = verified.exp - USER_TTL_SECONDS;
        if (row?.pin_hash && issuedAt >= (row.session_epoch ?? 0)) {
          user = verified.user;
          signedIn = true;
        }
      } catch (e) {
        console.error("session lookup failed", errMsg(e));
      }
    }
  }
  c.set("currentUser", user);
  c.set("isSignedIn", signedIn);

  // Language: explicit choice (cookie, set by the picker or a /cn|/tw|/es
  // URL) wins; otherwise negotiate from the browser's Accept-Language.
  const langRaw = parseCookie(c.req.raw.headers.get("cookie"), LANG_COOKIE);
  const lang: Lang = (langRaw && (LANGS as readonly string[]).includes(langRaw))
    ? (langRaw as Lang)
    : negotiateLang(c.req.header("accept-language"));
  c.set("lang", lang);
  await next();
});

// POST /api/lang { lang } — set the lang cookie. Used by the header toggle.
app.post("/api/lang", async (c) => {
  let body: { lang?: string } = {};
  try { body = await c.req.json(); } catch { /* allow empty */ }
  const lang = body.lang;
  if (typeof lang !== "string" || !(LANGS as readonly string[]).includes(lang)) {
    return c.json({ error: "lang must be one of " + LANGS.join(",") }, 400);
  }
  c.header(
    "Set-Cookie",
    `${LANG_COOKIE}=${encodeURIComponent(lang)}; Secure; SameSite=Lax; Path=/; Max-Age=${LANG_TTL_SECONDS}`,
  );
  return c.json({ ok: true, lang });
});

// ───────────────────────────── Pages ─────────────────────────────

app.get("/", async (c) => {
  try {
    const user = c.var.currentUser;
    const data = await buildDashboard(c.env.DB, user);
    return c.html(renderStudentHome({
      user, data, isSignedIn: c.var.isSignedIn, lang: c.var.lang,
    }));
  } catch (err) {
    console.error("home error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

app.get("/about", async (c) => {
  try {
    const stats = await getStats(c.env.DB, c.var.currentUser);
    return c.html(renderHome({ stats, ...chrome(c) }));
  } catch (err) {
    console.error("about error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// /me alias to the student home
app.get("/me", (c) => c.redirect("/", 302));

// ───────────────────────────── Login ─────────────────────────────

app.get("/login", (c) => {
  const next = c.req.query("next") ?? "/";
  return c.html(renderLogin({ step: "name", next, error: null, ...chrome(c) }));
});

// Sign-in is name → PIN. Every account has a 6-digit PIN:
//   • name has a PIN      → ask for it (5 wrong tries → 15 min lock)
//   • name has no PIN yet → brand new, or a legacy name-only account. The
//     visitor must choose a PIN (mode=setup) before any session is issued.
app.post("/login", async (c) => {
  const secret = sessionSecret(c.env);
  if (!secret) return c.html(renderError("Auth secret not configured", chrome(c)), 500);
  const lang = c.var.lang;
  const form = await c.req.formData().catch(() => null);
  const str = (k: string) => { const v = form?.get(k); return typeof v === "string" ? v : ""; };
  const name = str("name").trim();
  const next = safeNextPath(str("next"));
  const pin = str("pin");
  const mode = str("mode");
  const view = (step: "name" | "pin" | "setup", error: string | null, status: 200 | 400 | 401 | 409 | 429, extra: { nameValue?: string; lockedUntilSec?: number; emailValue?: string } = {}) =>
    c.html(renderLogin({ step, next, error, ...chrome(c), ...extra }), status);

  const slug = slugifyUserName(name);
  if (!slug) return view("name", tx("login.error", lang), 400, { nameValue: name });
  if (isReservedName(slug, defaultUserId(c.env))) {
    return view("name", tx("login.reserved", lang), 400, { nameValue: name });
  }
  if (!(await rateLimitOk(c.env.DB, `login:${clientIp(c.req.raw)}`, 40, 600))) {
    return view("name", tx("login.tooMany", lang), 429, { nameValue: name });
  }

  if (mode === "setup") {
    const confirm = str("pin_confirm");
    const email = str("email").trim().toLowerCase();
    if (!isValidPin(pin)) return view("setup", tx("login.badPin", lang), 400, { nameValue: slug, emailValue: email });
    if (pin !== confirm) return view("setup", tx("login.pinMismatch", lang), 400, { nameValue: slug, emailValue: email });
    if (email && !isValidEmail(email)) return view("setup", tx("security.flash.badEmail", lang), 400, { nameValue: slug, emailValue: email });
    if (!(await rateLimitOk(c.env.DB, `signup:${clientIp(c.req.raw)}`, 10, 3600))) {
      return view("setup", tx("login.tooMany", lang), 429, { nameValue: slug, emailValue: email });
    }
    const claim = await claimAccount(c.env.DB, slug, pin, name.slice(0, 64));
    if (claim.kind === "taken") {
      // Someone set a PIN for this name in the meantime — it's theirs now.
      return view("pin", tx("login.nameTaken", lang), 409, { nameValue: slug });
    }
    if (claim.kind !== "ok") return view("setup", tx("login.badPin", lang), 400, { nameValue: slug, emailValue: email });
    await startSession(c, slug);
    if (email) await sendRecoveryEmailVerification(c, slug, email);
    return c.redirect(next, 303);
  }

  const result = await attemptLogin(c.env.DB, slug, pin);
  switch (result.kind) {
    case "needs_setup":
      return view("setup", null, 200, { nameValue: slug });
    case "needs_pin":
      return view("pin", null, 200, { nameValue: slug, lockedUntilSec: result.lockedFor });
    case "locked":
      return view("pin", null, 429, { nameValue: slug, lockedUntilSec: result.lockedFor });
    case "wrong_pin":
      return view("pin", result.lockedFor ? null : tx("login.wrongPin", lang), 401,
        { nameValue: slug, lockedUntilSec: result.lockedFor });
    case "ok":
      await startSession(c, slug);
      return c.redirect(next, 303);
  }
});

// JSON login for iOS — same rules as POST /login. On success the session
// token is returned in the body (for `Authorization: Bearer`) and also set
// as a cookie.
app.post("/api/login", async (c) => {
  if (!sessionSecret(c.env)) return c.json({ error: "Auth secret not configured" }, 500);
  let body: { name?: unknown; pin?: unknown } = {};
  try { body = await c.req.json(); } catch { /* fall through */ }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const pin = typeof body.pin === "string" ? body.pin : "";
  const slug = slugifyUserName(name);
  if (!slug) return c.json({ ok: false, error: "invalid_name" }, 400);
  if (isReservedName(slug, defaultUserId(c.env))) return c.json({ ok: false, error: "reserved" }, 403);
  if (!(await rateLimitOk(c.env.DB, `login:${clientIp(c.req.raw)}`, 40, 600))) {
    return c.json({ ok: false, error: "rate_limited" }, 429);
  }

  const result = await attemptLogin(c.env.DB, slug, pin);
  switch (result.kind) {
    case "needs_setup":
      return c.json({ ok: false, needsSetup: true, user: slug });
    case "needs_pin":
      return c.json({ ok: false, requiresPin: true, locked: result.lockedFor > 0, retryAfter: result.lockedFor });
    case "locked":
      return c.json({ ok: false, requiresPin: true, locked: true, retryAfter: result.lockedFor }, 429);
    case "wrong_pin":
      return c.json({
        ok: false, requiresPin: true, error: "wrong_pin",
        locked: result.lockedFor > 0, retryAfter: result.lockedFor,
      }, 401);
    case "ok": {
      const token = await startSession(c, slug);
      return c.json({ ok: true, user: slug, token, requiresPin: false });
    }
  }
});

// JSON sign-up for iOS: create an account (or claim a legacy name that never
// had a PIN) by choosing its PIN. Optional email is staged for verification
// so the PIN can be recovered later.
app.post("/api/signup", async (c) => {
  if (!sessionSecret(c.env)) return c.json({ error: "Auth secret not configured" }, 500);
  let body: { name?: unknown; pin?: unknown; email?: unknown } = {};
  try { body = await c.req.json(); } catch { /* fall through */ }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const pin = typeof body.pin === "string" ? body.pin : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const slug = slugifyUserName(name);
  if (!slug) return c.json({ ok: false, error: "invalid_name" }, 400);
  if (isReservedName(slug, defaultUserId(c.env))) return c.json({ ok: false, error: "reserved" }, 403);
  if (!isValidPin(pin)) return c.json({ ok: false, error: "invalid_pin" }, 400);
  if (email && !isValidEmail(email)) return c.json({ ok: false, error: "invalid_email" }, 400);
  if (!(await rateLimitOk(c.env.DB, `signup:${clientIp(c.req.raw)}`, 10, 3600))) {
    return c.json({ ok: false, error: "rate_limited" }, 429);
  }
  const claim = await claimAccount(c.env.DB, slug, pin, name.slice(0, 64));
  if (claim.kind === "taken") return c.json({ ok: false, error: "name_taken" }, 409);
  if (claim.kind !== "ok") return c.json({ ok: false, error: "invalid_pin" }, 400);
  const token = await startSession(c, slug);
  const emailSent = email ? await sendRecoveryEmailVerification(c, slug, email) : false;
  return c.json({ ok: true, user: slug, token, emailPending: emailSent });
});

app.post("/logout", (c) => {
  c.header("Set-Cookie", userCookie("", 0));
  return c.redirect("/login", 303);
});

// ───────────────────────────── /me/security ─────────────────────────────

app.get("/me/security", async (c) => {
  if (!c.var.isSignedIn) return c.redirect("/login?next=/me/security", 302);
  const row = await ensureUserRow(c.env.DB, c.var.currentUser);
  const flashKey = c.req.query("flash");
  const flash = flashFromKey(flashKey, c.var.lang);
  return c.html(renderSecurity({
    state: securityStateOf(row),
    isPublic: !!row.is_public,
    flash,
    currentUser: c.var.currentUser,
    isSignedIn: c.var.isSignedIn,
    lang: c.var.lang,
  }));
});

app.post("/me/security/start-pin", async (c) => {
  if (!c.var.isSignedIn) return c.redirect("/login?next=/me/security", 302);
  const userId = c.var.currentUser;
  const form = await c.req.formData();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const pin = String(form.get("pin") || "");
  const pinConfirmRaw = form.get("pin_confirm");
  const reuseActive = form.get("reuse_active") === "1";

  if (!isValidEmail(email)) return c.redirect("/me/security?flash=bad_email", 303);

  // Email uniqueness — reject if another user owns this email.
  const taken = await getUserByEmail(c.env.DB, email);
  if (taken && taken.user_id !== userId) {
    return c.redirect("/me/security?flash=email_taken", 303);
  }

  // Two paths: brand-new PIN setup vs change-email-only (reuse current PIN).
  let pinPayload: { hash: string; salt: string; iterations: number };
  if (reuseActive) {
    // Verify the user knows the active PIN, then reuse the existing hash.
    const row = await ensureUserRow(c.env.DB, userId);
    if (!row.pin_hash || !row.pin_salt || !row.pin_iterations) {
      return c.redirect("/me/security?flash=bad_pin", 303);
    }
    const ok = await verifyPin(pin, { hash: row.pin_hash, salt: row.pin_salt, iterations: row.pin_iterations });
    if (!ok) return c.redirect("/me/security?flash=wrong_pin", 303);
    pinPayload = { hash: row.pin_hash, salt: row.pin_salt, iterations: row.pin_iterations };
  } else {
    if (!isValidPin(pin)) return c.redirect("/me/security?flash=bad_pin", 303);
    const pinConfirm = typeof pinConfirmRaw === "string" ? pinConfirmRaw : "";
    if (pin !== pinConfirm) return c.redirect("/me/security?flash=pin_mismatch", 303);
    pinPayload = await hashPin(pin);
  }

  const token = generateToken();
  const tokenHash = await hashToken(token);
  const ttlMin = 30;
  const expires = new Date(Date.now() + ttlMin * 60_000).toISOString();

  await setPendingPin(c.env.DB, userId, {
    pendingEmail: email,
    pendingPinHash: pinPayload.hash,
    pendingPinSalt: pinPayload.salt,
    pendingPinIterations: pinPayload.iterations,
    pendingTokenHash: tokenHash,
    pendingExpiresAt: expires,
  });

  const link = `${baseUrl(c.req.url)}/me/security/verify?u=${encodeURIComponent(userId)}&token=${token}`;
  const tpl = pinVerifyTemplate({ link, user: userId, ttlMinutes: ttlMin });
  try {
    await sendEmail(c.env, { to: email, ...tpl });
  } catch (e) {
    console.error("send pin verify email failed", errMsg(e));
    return c.redirect("/me/security?flash=email_failed", 303);
  }
  return c.redirect("/me/security?flash=pending", 303);
});

app.get("/me/security/verify", async (c) => {
  // Anyone with a valid link can land here — even if not signed in. Once
  // verified we still require the user to be the same as the link's user_id
  // before activating, so a stray click can't alter someone else's account.
  const userId = c.req.query("u") || "";
  const token = c.req.query("token") || "";
  if (!userId || !token) return c.html(renderError("Invalid verification link", chrome(c)), 400);
  const row = await getUserRow(c.env.DB, userId);
  if (!row || !row.pending_token_hash || !row.pending_expires_at) {
    return c.html(renderError("That verification link is invalid or has been used.", chrome(c)), 400);
  }
  if (Date.parse(row.pending_expires_at) < Date.now()) {
    await clearPendingPin(c.env.DB, userId);
    return c.html(renderError("That verification link has expired. Start over from the security page.", chrome(c)), 400);
  }
  const tokenOk = await verifyToken(token, row.pending_token_hash);
  if (!tokenOk) return c.html(renderError("That verification link is invalid or has been used.", chrome(c)), 400);

  let pinChanges = true;
  try { pinChanges = JSON.parse(row.pending_pin_hash || "{}").h !== row.pin_hash; } catch { /* treat as changed */ }
  const result = await activatePendingPin(c.env.DB, userId);
  if (!result.ok) {
    return c.html(renderError("Could not activate PIN.", chrome(c)), 500);
  }
  if (pinChanges) {
    // A different PIN went live → sign out sessions that knew the old one.
    await bumpSessionEpoch(c.env.DB, userId);
    if (c.var.isSignedIn && c.var.currentUser === userId) await startSession(c, userId);
  }

  // If the user is already signed in as this account, send them back to
  // /me/security with a success flash. Otherwise to /login.
  if (c.var.isSignedIn && c.var.currentUser === userId) {
    return c.redirect("/me/security?flash=activated", 303);
  }
  return c.redirect(`/login?next=/me/security`, 303);
});

app.post("/me/security/cancel-pin", async (c) => {
  if (!c.var.isSignedIn) return c.redirect("/login?next=/me/security", 302);
  await clearPendingPin(c.env.DB, c.var.currentUser);
  return c.redirect("/me/security?flash=cancelled", 303);
});

app.post("/me/security/resend", async (c) => {
  if (!c.var.isSignedIn) return c.redirect("/login?next=/me/security", 302);
  const userId = c.var.currentUser;
  const row = await ensureUserRow(c.env.DB, userId);
  if (!row.pending_email) return c.redirect("/me/security", 303);

  // Reissue token (don't re-hash PIN; reuse existing pending payload).
  const token = generateToken();
  const tokenHash = await hashToken(token);
  const ttlMin = 30;
  const expires = new Date(Date.now() + ttlMin * 60_000).toISOString();

  await c.env.DB.prepare(
    `UPDATE users SET pending_token_hash = ?2, pending_expires_at = ?3,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE user_id = ?1`,
  ).bind(userId, tokenHash, expires).run();

  const link = `${baseUrl(c.req.url)}/me/security/verify?u=${encodeURIComponent(userId)}&token=${token}`;
  const tpl = pinVerifyTemplate({ link, user: userId, ttlMinutes: ttlMin });
  try {
    await sendEmail(c.env, { to: row.pending_email, ...tpl });
  } catch (e) {
    console.error("resend pin verify email failed", errMsg(e));
    return c.redirect("/me/security?flash=email_failed", 303);
  }
  return c.redirect("/me/security?flash=pending", 303);
});

app.post("/me/security/change-pin", async (c) => {
  if (!c.var.isSignedIn) return c.redirect("/login?next=/me/security", 302);
  const userId = c.var.currentUser;
  const form = await c.req.formData();
  const current = String(form.get("current_pin") || "");
  const next = String(form.get("new_pin") || "");
  const confirm = String(form.get("new_pin_confirm") || "");

  if (!isValidPin(next)) return c.redirect("/me/security?flash=bad_pin", 303);
  if (next !== confirm) return c.redirect("/me/security?flash=pin_mismatch", 303);

  const row = await ensureUserRow(c.env.DB, userId);
  if (!row.pin_hash || !row.pin_salt || !row.pin_iterations) {
    return c.redirect("/me/security?flash=bad_pin", 303);
  }
  const ok = await verifyPin(current, { hash: row.pin_hash, salt: row.pin_salt, iterations: row.pin_iterations });
  if (!ok) return c.redirect("/me/security?flash=wrong_pin", 303);

  const newHash = await hashPin(next);
  await replaceActivePin(c.env.DB, userId, newHash);
  // New PIN → every other device is signed out; this one gets a fresh session.
  await bumpSessionEpoch(c.env.DB, userId);
  await startSession(c, userId);
  return c.redirect("/me/security?flash=changed", 303);
});

// A PIN can no longer be switched off — it is the only thing standing
// between a child's captures and anyone who can guess their name.

// Who may read /wiki/<me>: just me (default), or anyone with the link.
app.post("/me/security/visibility", async (c) => {
  if (!c.var.isSignedIn) return c.redirect("/login?next=/me/security", 302);
  const form = await c.req.formData();
  const makePublic = form.get("public") === "1";
  await c.env.DB.prepare(
    "UPDATE users SET is_public = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = ?1",
  ).bind(c.var.currentUser, makePublic ? 1 : 0).run();
  return c.redirect(`/me/security?flash=${makePublic ? "now_public" : "now_private"}`, 303);
});

// ───────────────────────────── Forgot / Reset PIN ─────────────────────────────

app.get("/login/forgot", (c) => {
  const nameValue = c.req.query("name") || "";
  return c.html(renderForgotPin({
    nameValue, currentUser: c.var.currentUser, isSignedIn: c.var.isSignedIn, lang: c.var.lang,
  }));
});

app.post("/login/forgot", async (c) => {
  const form = await c.req.formData();
  const name = String(form.get("name") || "");
  const slug = slugifyUserName(name);
  // Always render success message so we don't leak which names have email.
  const flash = { kind: "success" as const, message: tx("forgot.flash.sent", c.var.lang) };
  if (!slug) {
    return c.html(renderForgotPin({
      nameValue: name, flash, currentUser: c.var.currentUser, isSignedIn: c.var.isSignedIn, lang: c.var.lang,
    }));
  }
  const row = await getUserRow(c.env.DB, slug);
  if (row && row.email && row.pin_hash) {
    const token = generateToken();
    const tokenHash = await hashToken(token);
    const ttlMin = 60;
    const expires = new Date(Date.now() + ttlMin * 60_000).toISOString();
    await setRecoveryToken(c.env.DB, slug, tokenHash, expires);
    const link = `${baseUrl(c.req.url)}/login/reset?u=${encodeURIComponent(slug)}&token=${token}`;
    const tpl = pinRecoveryTemplate({ link, user: slug, ttlMinutes: ttlMin });
    try {
      await sendEmail(c.env, { to: row.email, ...tpl });
    } catch (e) {
      console.error("recovery email failed", errMsg(e));
      // Still show generic success — better not to leak info.
    }
  }
  return c.html(renderForgotPin({
    nameValue: name, flash, currentUser: c.var.currentUser, isSignedIn: c.var.isSignedIn, lang: c.var.lang,
  }));
});

app.get("/login/reset", async (c) => {
  const userId = c.req.query("u") || "";
  const token = c.req.query("token") || "";
  if (!userId || !token) return c.html(renderError("Invalid reset link", chrome(c)), 400);
  const row = await getUserRow(c.env.DB, userId);
  if (!row || !row.recovery_token_hash || !row.recovery_expires_at) {
    return c.html(renderError("That reset link is invalid or has expired.", chrome(c)), 400);
  }
  if (Date.parse(row.recovery_expires_at) < Date.now()) {
    await clearRecoveryToken(c.env.DB, userId);
    return c.html(renderError("That reset link has expired.", chrome(c)), 400);
  }
  const ok = await verifyToken(token, row.recovery_token_hash);
  if (!ok) return c.html(renderError("That reset link is invalid or has expired.", chrome(c)), 400);
  return c.html(renderResetPin({
    token, userName: userId,
    currentUser: c.var.currentUser, isSignedIn: c.var.isSignedIn, lang: c.var.lang,
  }));
});

app.post("/login/reset", async (c) => {
  const form = await c.req.formData();
  const token = String(form.get("token") || "");
  const pin = String(form.get("pin") || "");
  const confirm = String(form.get("pin_confirm") || "");
  if (!isValidPin(pin) || pin !== confirm) {
    return c.html(renderError("PIN must be 6 digits and match.", chrome(c)), 400);
  }
  // We don't have user_id in the form, only the token. Search users by
  // token hash. (Token is single-use and rare so this is fine.)
  const tokenHash = await hashToken(token);
  const row = await c.env.DB.prepare(
    "SELECT * FROM users WHERE recovery_token_hash = ?1 LIMIT 1",
  ).bind(tokenHash).first<UserRow>();
  if (!row || !row.recovery_expires_at) {
    return c.html(renderError("That reset link is invalid or has expired.", chrome(c)), 400);
  }
  if (Date.parse(row.recovery_expires_at) < Date.now()) {
    await clearRecoveryToken(c.env.DB, row.user_id);
    return c.html(renderError("That reset link has expired.", chrome(c)), 400);
  }
  const newHash = await hashPin(pin);
  await replaceActivePin(c.env.DB, row.user_id, newHash);
  // A reset signs every existing session out, then signs this browser in.
  await bumpSessionEpoch(c.env.DB, row.user_id);
  if (sessionSecret(c.env)) await startSession(c, row.user_id);
  return c.redirect("/me/security?flash=changed", 303);
});

// ─── helpers used by the security routes ───

function isValidEmail(s: string): boolean {
  return typeof s === "string" && s.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

function baseUrl(reqUrl: string): string {
  const u = new URL(reqUrl);
  return `${u.protocol}//${u.host}`;
}

function securityStateOf(row: UserRow): SecurityState {
  if (row.pending_email && row.pending_expires_at && Date.parse(row.pending_expires_at) > Date.now()) {
    return { kind: "pending", pendingEmail: row.pending_email, expiresAtIso: row.pending_expires_at };
  }
  if (row.pin_hash && row.email) {
    return { kind: "active", email: row.email, pinSetAt: row.pin_set_at };
  }
  if (row.pin_hash) return { kind: "pin_only", pinSetAt: row.pin_set_at };
  return { kind: "none" };
}

function flashFromKey(key: string | undefined, lang: Lang): { kind: "success" | "error"; message: string } | null {
  if (!key) return null;
  const map: Record<string, { kind: "success" | "error"; key: string }> = {
    pending:        { kind: "success", key: "security.flash.pending" },
    activated:      { kind: "success", key: "security.flash.activated" },
    cancelled:      { kind: "success", key: "security.flash.cancelled" },
    disabled:       { kind: "success", key: "security.flash.disabled" },
    changed:        { kind: "success", key: "security.flash.changed" },
    bad_email:      { kind: "error",   key: "security.flash.badEmail" },
    bad_pin:        { kind: "error",   key: "security.flash.badPin" },
    pin_mismatch:   { kind: "error",   key: "security.flash.pinMismatch" },
    wrong_pin:      { kind: "error",   key: "security.flash.wrongPin" },
    email_taken:    { kind: "error",   key: "security.flash.emailTaken" },
    token_invalid:  { kind: "error",   key: "security.flash.tokenInvalid" },
    email_failed:   { kind: "error",   key: "security.flash.emailFailed" },
    now_public:     { kind: "success", key: "security.flash.nowPublic" },
    now_private:    { kind: "success", key: "security.flash.nowPrivate" },
  };
  const entry = map[key];
  if (!entry) return null;
  return { kind: entry.kind, message: tx(entry.key, lang) };
}

app.get("/interactions/view", async (c) => {
  try {
    const pageSize = parsePositiveInt(c.env.PAGE_SIZE, 12);
    const page = Math.max(1, parsePositiveInt(c.req.query("page"), 1));
    const q = (c.req.query("q") ?? "").trim();
    const { rows, count } = await getInteractions(c.env.DB, {
      userId: c.var.currentUser,
      page,
      pageSize,
      query: q,
    });
    const totalPages = Math.max(1, Math.ceil(count / pageSize));
    return c.html(
      renderList({
        interactions: rows,
        page,
        totalPages,
        count,
        query: q,
        hasPrev: page > 1,
        hasNext: page < totalPages,
        ...chrome(c),
      }),
    );
  } catch (err) {
    console.error("list error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// ───────────────────────────── Media (R2) ─────────────────────────────

app.get("/media/*", async (c) => {
  const key = decodeURIComponent(c.req.path.substring("/media/".length));
  if (!key) return c.notFound();

  const obj = await c.env.MEDIA.get(key);
  if (!obj) return c.notFound();

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("ETag", obj.httpEtag);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", guessContentType(key));
  }
  return new Response(obj.body, { headers });
});

// ───────────────────────────── API ─────────────────────────────

app.get("/api/me", (c) =>
  c.json({ user: c.var.currentUser, signedIn: c.var.isSignedIn })
);

app.get("/api/health", async (c) => {
  try {
    const wiki = await wikiStats(c.env.DB, c.var.currentUser);
    return c.json({ status: "ok", wiki, user: c.var.currentUser, signedIn: c.var.isSignedIn });
  } catch (e) {
    return c.json({ status: "ok" });
  }
});

app.get("/api/stats", async (c) => {
  try {
    return c.json(await getStats(c.env.DB, c.var.currentUser));
  } catch (err) {
    return c.json({ error: errMsg(err) }, 500);
  }
});

app.get("/api/interactions/list", async (c) => {
  const pageSize = 10;
  const page = Math.max(1, parsePositiveInt(c.req.query("page"), 1));
  const q = (c.req.query("q") ?? "").trim();
  const { rows, count } = await getInteractions(c.env.DB, {
    userId: c.var.currentUser,
    page,
    pageSize,
    query: q,
  });
  return c.json({
    interactions: rows,
    page,
    totalPages: Math.max(1, Math.ceil(count / pageSize)),
    count,
  });
});

// POST: iOS submits a JSON array of interactions. Field names are unchanged
// from the original Go backend (`id`, `response`, `image`, `date`), plus the
// optional `label`, `museum_qid`, `lang`.
//
// Sign-in is required: captures are filed under the caller's own account,
// never the public showcase.
app.post("/api/interactions/list", async (c) => {
  if (!c.var.isSignedIn) return c.json({ error: "Sign in required" }, 401);
  const userId = c.var.currentUser;

  const declared = parseInt(c.req.header("content-length") || "0", 10);
  if (declared > UPLOAD_MAX_BODY_BYTES) return c.json({ error: "Request too large" }, 413);

  let body: InteractionRequest[];
  try {
    const raw = await c.req.json();
    if (!Array.isArray(raw)) throw new Error("expected JSON array");
    body = raw as InteractionRequest[];
  } catch (err) {
    console.warn("bad request body", errMsg(err));
    return c.json({ error: "Invalid request format" }, 400);
  }
  if (body.length === 0) return c.json({ error: "No interactions provided" }, 400);
  if (body.length > UPLOAD_MAX_ITEMS) {
    return c.json({ error: `At most ${UPLOAD_MAX_ITEMS} interactions per request` }, 413);
  }
  if (!(await rateLimitOk(c.env.DB, `upload:${userId}`, UPLOAD_DAILY_ITEMS, 86400, body.length))) {
    return c.json({ error: "Daily upload limit reached" }, 429);
  }

  let saved = 0;
  const errors: string[] = [];
  const ingestIds: string[] = [];

  await Promise.all(
    body.map(async (req) => {
      try {
        if (!req || typeof req.image !== "string" || !req.image.startsWith("data:image")) {
          throw new Error("invalid base64 image format");
        }
        const { bytes, contentType, ext } = decodeDataUrl(req.image);
        if (!UPLOAD_IMAGE_TYPES.has(contentType.toLowerCase())) {
          throw new Error(`unsupported image type ${contentType}`);
        }
        if (bytes.length > UPLOAD_MAX_IMAGE_BYTES) throw new Error("image too large");

        const id = normalizeId(typeof req.id === "string" ? req.id : "");
        if (!UUID_RE.test(id)) throw new Error("id must be a UUID");
        // Ids are visible in public wiki URLs, so a re-used id must never
        // overwrite a capture that belongs to someone else.
        const existing = await getInteractionById(c.env.DB, id);
        if (existing && existing.user_id !== userId) throw new Error("id already in use");

        const key = `images/${id}.${ext}`;
        await c.env.MEDIA.put(key, bytes, { httpMetadata: { contentType } });

        await saveInteractionRow(c.env.DB, {
          id,
          response: clip(req.response, 20_000),
          image: key,
          date: captureDate(req.date),
          label_text: clip(req.label, 8_000) || null,
          museum_qid: typeof req.museum_qid === "string" && /^Q[1-9][0-9]{0,11}$/.test(req.museum_qid) ? req.museum_qid : null,
          lang: typeof req.lang === "string" && /^[A-Za-z-]{2,12}$/.test(req.lang) ? req.lang : null,
        }, userId);
        saved++;
        ingestIds.push(id);
      } catch (err) {
        const msg = errMsg(err);
        console.error("save interaction failed", msg);
        errors.push(msg);
      }
    }),
  );

  // Fire-and-forget AI ingest. Errors land in interactions.analysis_error.
  if (ingestIds.length && c.env.DEEPSEEK_API_KEY) {
    c.executionCtx.waitUntil(
      ingestBatch(c.env, ingestIds).catch((e) =>
        console.error("background ingest failed", errMsg(e)),
      ),
    );
  }

  if (errors.length) {
    return c.json(
      { message: "Some interactions could not be saved", saved, errors },
      saved > 0 ? 206 : 400,
    );
  }
  return c.json({ message: "All interactions synced successfully!", saved }, 201);
});

// User-scoped delete: only removes captures owned by the signed-in user.
// Accepts either form-encoded `ids[]` (browser form post) or JSON
// `{ ids: string[] }` (iOS / fetch). On form posts, redirects back to
// the originating page so we land where we came from.
app.post("/api/interactions/delete", async (c) => {
  if (!c.var.isSignedIn) {
    return c.json({ error: "Sign in required" }, 401);
  }
  const userId = c.var.currentUser;

  let ids: string[] = [];
  let isJson = false;
  let returnTo: string | null = null;

  const ct = c.req.header("content-type") || "";
  if (ct.includes("application/json")) {
    isJson = true;
    try {
      const body = await c.req.json<{ ids?: unknown }>();
      if (Array.isArray(body.ids)) {
        ids = body.ids.filter((v): v is string => typeof v === "string" && v.length > 0);
      }
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }
  } else {
    const form = await c.req.formData().catch(() => null);
    if (form) {
      ids = form
        .getAll("ids")
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const rt = form.get("return_to");
      if (typeof rt === "string" && rt.startsWith("/")) returnTo = rt;
    }
  }

  if (ids.length === 0) {
    if (isJson) return c.json({ error: "No ids provided" }, 400);
    return c.redirect(returnTo || "/interactions/view", 303);
  }

  let deleted = 0;
  const errors: string[] = [];
  for (const id of ids) {
    try {
      const row = await deleteInteractionCascade(c.env.DB, userId, id);
      if (!row) continue;            // not owned, or already gone — skip silently
      if (row.image) {
        try { await c.env.MEDIA.delete(row.image); }
        catch (e) { console.warn("r2 delete failed", row.image, errMsg(e)); }
      }
      deleted++;
    } catch (e) {
      errors.push(errMsg(e));
    }
  }

  if (isJson) {
    return c.json({ deleted, errors });
  }
  return c.redirect(returnTo || "/interactions/view", 303);
});

// ───────────────────────────── /api/analyze ─────────────────────────────
//
// Multi-provider vision analyse. iOS picks a model id; this dispatches:
//   "@cf/..."     → Cloudflare Workers AI binding (free-tier eligible)
//   "claude-..."  → Anthropic Messages API (ANTHROPIC_API_KEY)
//   "gemini-..."  → Google Generative Language API (GEMINI_API_KEY)
//
// Auth required so we don't proxy random users' inference traffic on the
// owner's CF/Anthropic/Gemini quota.

app.get("/api/analyze/models", (c) => {
  const list = availableModels(c.env);
  return c.json({ models: list, default: defaultModel(c.env)?.id ?? null });
});

/** Split a `data:` URL (or bare base64) into media type + base64, or null if it is not an image we accept. */
function parseImagePayload(raw: string, declaredType?: string): { base64: string; mediaType: string } | null {
  const m = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  const base64 = (m ? m[2] : raw).replace(/\s+/g, "");
  const mediaType = (m ? m[1] : (declaredType ?? "image/jpeg")).toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mediaType)) return null;
  if (!base64 || base64.length > 8_000_000 || !/^[A-Za-z0-9+/]+=*$/.test(base64)) return null;   // ≈ 6 MB of image
  return { base64, mediaType };
}

/** One shared budget for the paid vision models: per account per day, and per address per hour. */
async function analyzeBudgetOk(c: Context<{ Bindings: Bindings; Variables: Variables }>): Promise<boolean> {
  return (await rateLimitOk(c.env.DB, `analyze:u:${c.var.currentUser}`, 400, 86400))
    && (await rateLimitOk(c.env.DB, `analyze:ip:${clientIp(c.req.raw)}`, 120, 3600));
}

// Streaming guide answers (Server-Sent Events).
//   request   {model?, system?, prompt, image?, mediaType?, history?: [{role, content}]}
//   response  data: {"delta":"…"} …  then  data: {"done":true,"model":"…","provider":"…"}
//             a failure after the stream opened arrives as  data: {"error":"…"}
app.post("/api/analyze/stream", async (c) => {
  if (!c.var.isSignedIn) return c.json({ error: "Sign in required" }, 401);
  let body: Record<string, unknown>;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 8000) : "";
  if (!prompt) return c.json({ error: "prompt is required" }, 400);
  const system = typeof body.system === "string" ? body.system.slice(0, 12000) : undefined;

  const requested = typeof body.model === "string" && body.model ? body.model : null;
  const entry = requested ? availableModels(c.env).find((m) => m.id === requested) : defaultModel(c.env);
  if (!entry) return c.json({ error: requested ? "unknown_model" : "no_model_configured" }, requested ? 400 : 503);

  let image: { base64: string; mediaType: string } | null = null;
  if (typeof body.image === "string" && body.image) {
    image = parseImagePayload(body.image, typeof body.mediaType === "string" ? body.mediaType : undefined);
    if (!image) return c.json({ error: "invalid_image" }, 400);
  }

  // Earlier turns: text only, bounded, and starting with the visitor.
  const history: ChatTurn[] = [];
  if (Array.isArray(body.history)) {
    for (const t of body.history.slice(-12)) {
      const role = (t as { role?: unknown })?.role;
      const content = (t as { content?: unknown })?.content;
      if ((role === "user" || role === "assistant") && typeof content === "string" && content.trim()) {
        history.push({ role, content: content.slice(0, 6000) });
      }
    }
    while (history.length && history[0].role !== "user") history.shift();
  }

  if (!(await analyzeBudgetOk(c))) return c.json({ error: "rate_limited" }, 429);

  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, payload: unknown) =>
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const delta of streamAnswer(c.env, {
          model: entry.id, prompt, system, history,
          imageBase64: image?.base64, mediaType: image?.mediaType,
        })) {
          send(controller, { delta });
        }
        send(controller, { done: true, model: entry.id, provider: entry.provider });
      } catch (e) {
        // Provider details (keys, quotas, raw bodies) stay in the log.
        console.error("analyze stream failed", entry.id, errMsg(e));
        send(controller, { error: e instanceof StreamError ? e.code : "upstream" });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
});

app.post("/api/analyze", async (c) => {
  if (!c.var.isSignedIn) {
    return c.json({ error: "Sign in required" }, 401);
  }
  let body: { model?: unknown; prompt?: unknown; image?: unknown; mediaType?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const model = typeof body.model === "string" ? body.model : "";
  const prompt = typeof body.prompt === "string" ? body.prompt : "";
  const imageRaw = typeof body.image === "string" ? body.image : "";
  const mediaType = typeof body.mediaType === "string" ? body.mediaType : undefined;

  if (!model || !prompt || !imageRaw) {
    return c.json({ error: "model, prompt, image are required" }, 400);
  }
  if (!availableModels(c.env).some((x) => x.id === model)) return c.json({ error: "unknown_model" }, 400);
  const parsed = parseImagePayload(imageRaw, mediaType);
  if (!parsed) return c.json({ error: "invalid_image" }, 400);
  if (!(await analyzeBudgetOk(c))) return c.json({ error: "rate_limited" }, 429);
  const imageBase64 = parsed.base64;
  const detectedMediaType = parsed.mediaType;

  try {
    const result = await analyseImage(c.env, {
      model,
      prompt,
      imageBase64,
      mediaType: detectedMediaType,
      maxTokens: 2000,
    });
    return c.json({
      response: result.text,
      model: result.model,
      provider: result.provider,
      latency_ms: result.latencyMs,
    });
  } catch (e) {
    console.error("analyse failed", errMsg(e));
    return c.json({ error: "analysis_failed" }, 502);
  }
});

// ───────────────────────────── Admin ─────────────────────────────

app.get("/admin", async (c) => {
  if (await isAdminAuthed(c.env, c.req.raw)) {
    return c.redirect("/admin/photos", 302);
  }
  return c.html(renderAdminLogin());
});

app.post("/admin/login", async (c) => {
  const adminPassword = c.env.ADMIN_PASSWORD;
  if (!adminPassword) {
    return c.html(
      renderAdminLogin({
        error: "ADMIN_PASSWORD is not configured. Run: wrangler secret put ADMIN_PASSWORD",
      }),
      500,
    );
  }
  if (!(await rateLimitOk(c.env.DB, `admin-login:${clientIp(c.req.raw)}`, 10, 900))) {
    return c.html(renderAdminLogin({ error: "Too many attempts. Try again in 15 minutes." }), 429);
  }
  const form = await c.req.formData().catch(() => null);
  const password = form?.get("password");
  if (typeof password !== "string" || !timingSafeEqual(password, adminPassword)) {
    return c.html(renderAdminLogin({ error: "Incorrect password." }), 401);
  }
  const secret = sessionSecret(c.env);
  const token = await signSession(secret, ADMIN_TTL_SECONDS);
  c.header(
    "Set-Cookie",
    `${ADMIN_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Strict; Path=/admin; Max-Age=${ADMIN_TTL_SECONDS}`,
  );
  return c.redirect("/admin/photos", 302);
});

app.post("/admin/logout", (c) => {
  c.header(
    "Set-Cookie",
    `${ADMIN_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/admin; Max-Age=0`,
  );
  return c.redirect("/admin", 302);
});

app.get("/admin/photos", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.redirect("/admin", 302);
  try {
    const pageSize = parsePositiveInt(c.env.PAGE_SIZE, 12);
    const page = Math.max(1, parsePositiveInt(c.req.query("page"), 1));
    const q = (c.req.query("q") ?? "").trim();
    // Admin is scoped to the default tenant (demo). Cross-user admin
    // would need a user-picker; out of scope for now.
    const { rows, count } = await getInteractions(c.env.DB, {
      userId: defaultUserId(c.env),
      page,
      pageSize,
      query: q,
    });
    const totalPages = Math.max(1, Math.ceil(count / pageSize));
    return c.html(
      renderAdminList({
        interactions: rows,
        page,
        totalPages,
        count,
        query: q,
        hasPrev: page > 1,
        hasNext: page < totalPages,
      }),
    );
  } catch (err) {
    console.error("admin list error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

app.post("/admin/delete", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.redirect("/admin", 302);
  try {
    const form = await c.req.formData();
    const ids = form
      .getAll("ids")
      .filter((v): v is string => typeof v === "string" && v.length > 0);
    const pageRaw = form.get("page");
    const qRaw = form.get("q");
    const requestedPage = Math.max(
      1,
      parsePositiveInt(typeof pageRaw === "string" ? pageRaw : undefined, 1),
    );
    const query = typeof qRaw === "string" ? qRaw.trim() : "";

    for (const id of ids) {
      const row = await getInteractionById(c.env.DB, id);
      if (!row) continue;
      // Best-effort R2 delete; even if it fails we still drop the DB row.
      try {
        if (row.image) await c.env.MEDIA.delete(row.image);
      } catch (e) {
        console.error("r2 delete failed", row.image, errMsg(e));
      }
      // Cascade: removes the exhibit's wiki_pages + wiki_links rows along
      // with the interaction, scoped to its actual owner (not just demo).
      await deleteInteractionCascade(c.env.DB, row.user_id, id);
    }

    // Clamp page to last valid page after deletion so the user lands on a
    // page that still has content (or page 1 if the archive is empty).
    const pageSize = parsePositiveInt(c.env.PAGE_SIZE, 12);
    const { count } = await getInteractions(c.env.DB, {
      userId: defaultUserId(c.env),
      page: 1,
      pageSize: 1,
      query,
    });
    const totalPages = Math.max(1, Math.ceil(count / pageSize));
    const page = Math.min(requestedPage, totalPages);

    const params = new URLSearchParams();
    if (page > 1) params.set("page", String(page));
    if (query) params.set("q", query);
    const qs = params.toString();
    return c.redirect(`/admin/photos${qs ? `?${qs}` : ""}`, 303);
  } catch (err) {
    console.error("admin delete error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// ───────────────────────────── Wiki render ─────────────────────────────

// Privacy gate for everything under /wiki/<user> and /api/wiki/<user>.
// A wiki is readable by its owner, plus everyone when it is the public
// showcase or the owner switched "anyone with the link" on. The AI-backed
// views (ask / quiz / compare) are additionally rate limited so a public
// wiki can't be used to burn the model quota.
const wikiGate = async (c: Context<{ Bindings: Bindings; Variables: Variables }>, next: () => Promise<void>) => {
  const user = c.req.param("user") ?? "";
  const isApi = c.req.path.startsWith("/api/");
  const isOwner = c.var.isSignedIn && c.var.currentUser === user;
  let allowed = isOwner || user === defaultUserId(c.env);
  if (!allowed) {
    const row = await c.env.DB
      .prepare("SELECT is_public FROM users WHERE user_id = ?1")
      .bind(user)
      .first<{ is_public: number | null }>();
    allowed = !!row?.is_public;
  }
  if (!allowed) {
    if (isApi) return c.json({ error: "This wiki is private." }, 403);
    if (!c.var.isSignedIn) {
      return c.redirect(`/login?next=${encodeURIComponent(new URL(c.req.url).pathname)}`, 302);
    }
    return c.html(renderWikiNotFound({ user, path: "", ...chrome(c) }), 404);
  }
  const usesAi = isApi
    || /\/_(quiz|compare)$/.test(c.req.path)
    || (/\/_ask$/.test(c.req.path) && !!c.req.query("q"));
  if (usesAi) {
    const ok = c.var.isSignedIn
      ? await rateLimitOk(c.env.DB, `ai:u:${c.var.currentUser}`, 300, 86400)
      : await rateLimitOk(c.env.DB, `ai:ip:${clientIp(c.req.raw)}`, 20, 3600);
    if (!ok) {
      return isApi
        ? c.json({ error: "Too many questions for now. Try again later." }, 429)
        : c.html(renderError(tx("login.tooMany", c.var.lang), chrome(c)), 429);
    }
  }
  await next();
};
app.use("/wiki/:user", wikiGate);
app.use("/wiki/:user/*", wikiGate);
app.use("/api/wiki/:user/*", wikiGate);

// Wiki compare — register before the catch-all.
app.get("/wiki/:user/_compare", async (c) => {
  const user = c.req.param("user");
  const a = (c.req.query("a") ?? "").trim();
  const b = (c.req.query("b") ?? "").trim();
  let result: Awaited<ReturnType<typeof comparePages>> | null = null;
  let error: string | null = null;
  if (a && b) {
    if (!c.env.DEEPSEEK_API_KEY) error = "AI provider not configured.";
    else {
      try {
        const ai = getAiProvider(c.env);
        result = await comparePages(ai, c.env.DB, { userId: user, pathA: a, pathB: b });
      } catch (err) {
        error = errMsg(err);
      }
    }
  }
  return c.html(renderCompare({ user, pathA: a, pathB: b, result, error, ...chrome(c) }));
});

// Wiki quiz — register before the catch-all.
app.get("/wiki/:user/_quiz", async (c) => {
  const user = c.req.param("user");
  const path = c.req.query("p");
  if (!path) return c.html(renderError("missing ?p=<wiki path>", chrome(c)), 400);
  if (!c.env.DEEPSEEK_API_KEY) return c.html(renderError("AI provider not configured", chrome(c)), 500);
  try {
    const ai = getAiProvider(c.env);
    const quiz = await generateQuiz(ai, c.env.DB, { userId: user, path });
    return c.html(renderQuiz({ user, path, quiz, ...chrome(c) }));
  } catch (err) {
    console.error("quiz error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// Wiki ask — MUST register before the /wiki/:user/* catch-all.
app.get("/wiki/:user/_ask", async (c) => {
  const user = c.req.param("user");
  const question = (c.req.query("q") ?? "").trim();
  const contextPath = c.req.query("about") ?? undefined;
  let answer: Awaited<ReturnType<typeof askWiki>> | null = null;
  let error: string | null = null;
  if (question) {
    if (!c.env.DEEPSEEK_API_KEY) {
      error = "AI provider not configured.";
    } else {
      try {
        const ai = getAiProvider(c.env);
        answer = await askWiki(ai, c.env.DB, { userId: user, question, contextPath });
      } catch (err) {
        console.error("ask error", err);
        error = errMsg(err);
      }
    }
  }
  return c.html(renderWikiAsk({ user, question, contextPath, answer, error, ...chrome(c) }));
});

app.post("/api/wiki/:user/ask", async (c) => {
  const user = c.req.param("user");
  if (!c.env.DEEPSEEK_API_KEY) return c.json({ error: "AI provider not configured" }, 503);
  let body: { question?: string; context_path?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "expected JSON {question, context_path?}" }, 400);
  }
  if (!body.question || typeof body.question !== "string") {
    return c.json({ error: "question required" }, 400);
  }
  try {
    const ai = getAiProvider(c.env);
    const out = await askWiki(ai, c.env.DB, {
      userId: user,
      question: body.question,
      contextPath: body.context_path,
    });
    return c.json({
      answer_md: out.answerMd,
      citations: out.citations,
      shortlisted: out.shortlistedPaths,
    });
  } catch (err) {
    console.error("ask api error", err);
    return c.json({ error: errMsg(err) }, 500);
  }
});

// Wiki search — MUST register before the /wiki/:user/* catch-all.
app.get("/wiki/:user/_search", async (c) => {
  const user = c.req.param("user");
  const q = (c.req.query("q") ?? "").trim();
  let hits: Awaited<ReturnType<typeof searchWiki>> = [];
  if (q) {
    try {
      hits = await searchWiki(c.env.DB, user, q, 30);
    } catch (e) {
      console.error("search error", e);
    }
  }
  return c.html(renderWikiSearch({ user, query: q, hits, ...chrome(c) }));
});

// Convenience: /wiki/:user → index page
app.get("/wiki/:user", async (c) => {
  const user = c.req.param("user");
  return c.redirect(`/wiki/${encodeURIComponent(user)}/index`, 302);
});

app.get("/wiki/:user/*", async (c) => {
  const user = c.req.param("user");
  const rest = c.req.path.replace(/^\/wiki\/[^/]+\//, "").replace(/\/$/, "");
  const path = rest || "index";
  try {
    // Special live-rendered views.
    if (path === "index") {
      const enc = await buildEncyclopedia(c.env.DB, user);
      return c.html(renderEncyclopediaIndex({ user, data: enc, ...chrome(c) }));
    }
    if (path === "log") {
      const built = await buildLogPage(c.env.DB, user);
      return c.html(renderWikiSyntheticPage({ user, path, kind: "log", title: built.title, body: built.body, ...chrome(c) }));
    }
    const page = await getWikiPage(c.env.DB, user, path);
    if (!page) {
      // Merged into another page? Old links and bookmarks keep working.
      const moved = await resolveRedirect(c.env.DB, user, path);
      if (moved) return c.redirect(`/wiki/${encodeURIComponent(user)}/${moved.split("/").map(encodeURIComponent).join("/")}`, 302);
      return c.html(renderWikiNotFound({ user, path, ...chrome(c) }), 404);
    }
    // Verified facts + Wikipedia summary, if the page is linked to Wikidata.
    // Read from our own cache only: a page view never waits on Wikimedia.
    const entity = page.qid ? await getCachedEntity(c.env.DB, page.qid) : null;
    const sameItem = page.qid
      ? ((await c.env.DB
          .prepare("SELECT path, title, kind, frontmatter_json FROM wiki_pages WHERE user_id = ?1 AND qid = ?2 AND path != ?3 ORDER BY kind, title LIMIT 12")
          .bind(user, page.qid, path)
          .all<{ path: string; title: string; kind: string; frontmatter_json: string | null }>()).results ?? [])
      : [];
    // For exhibit pages, look up the captured image so we can render it.
    let imageSrc: string | null = null;
    if (page.kind === "exhibit" || page.kind === "exhibit_unknown") {
      const exhibitId = path.replace(/^exhibits\//, "");
      const row = await getInteractionById(c.env.DB, exhibitId);
      if (row) imageSrc = "/media/" + row.image.split("/").map(encodeURIComponent).join("/");
    }
    // Inbound links + photos + 2-hop co-occurring entities — only useful
    // on entity pages.
    const isEntity = page.kind !== "exhibit" && page.kind !== "exhibit_unknown";
    const [inbound, photos, related] = isEntity
      ? await Promise.all([
          getInboundLinks(c.env.DB, user, path, 30),
          getInboundExhibits(c.env.DB, user, path, 60),
          getCoOccurringEntities(c.env.DB, user, path, 12),
        ])
      : [[], [], []];
    return c.html(renderWikiPage({ user, page, imageSrc, inbound, photos, related, entity, sameItem, ...chrome(c) }));
  } catch (err) {
    console.error("wiki render error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// ───────────────────────────── /me views (timeline, map) ───────────────

app.get("/me/timeline", async (c) => {
  const user = c.var.currentUser;
  try {
    const points = await getTimelinePoints(c.env.DB, user);
    return c.html(renderTimeline({ user, points, ...chrome(c) }));
  } catch (err) {
    console.error("timeline error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

app.get("/me/graph", async (c) => {
  const user = c.var.currentUser;
  try {
    const data = await buildKnowledgeGraph(c.env.DB, user, { maxNodes: 500 });
    return c.html(renderKnowledgeGraph({ user, data, ...chrome(c) }));
  } catch (err) {
    console.error("graph error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

app.get("/me/quests", async (c) => {
  const user = c.var.currentUser;
  try {
    const quests = await evaluateQuests(c.env.DB, user);
    return c.html(renderQuests({ user, quests, ...chrome(c) }));
  } catch (err) {
    console.error("quests error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

app.get("/me/map", async (c) => {
  const user = c.var.currentUser;
  try {
    const points = await getMapPoints(c.env.DB, user);
    return c.html(renderMap({ user, points, ...chrome(c) }));
  } catch (err) {
    console.error("map error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// ───────────────────────────── Admin: ingest ─────────────────────────────

app.post("/admin/ingest/:id", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.redirect("/admin", 302);
  const id = c.req.param("id");
  if (!id) return c.redirect("/admin/photos", 302);
  if (!c.env.DEEPSEEK_API_KEY) {
    return c.html(renderError("DEEPSEEK_API_KEY not configured"), 500);
  }
  try {
    const ownerId = await runSingleIngest(c.env, id);
    return c.redirect(`/wiki/${encodeURIComponent(ownerId)}/exhibits/${encodeURIComponent(id)}`, 302);
  } catch (err) {
    console.error("admin ingest error", err);
    // Make sure the row never gets stuck at 'running' on an unhandled throw.
    try {
      await c.env.DB
        .prepare("UPDATE interactions SET analysis_status = 'failed', analysis_error = ?2, analyzed_at = ?3 WHERE id = ?1 AND analysis_status = 'running'")
        .bind(id, errMsg(err).slice(0, 800), new Date().toISOString())
        .run();
    } catch { /* swallow */ }
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

app.get("/admin/lint/:user", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.redirect("/admin", 302);
  const user = c.req.param("user") || defaultUserId(c.env);
  try {
    const findings = await runLint(c.env.DB, user);
    return c.html(renderLintReport({ user, findings }));
  } catch (err) {
    console.error("lint error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// Drop orphan exhibit wiki rows that were written under the default
// tenant before the runSingleIngest user_id fix — i.e. wiki_pages /
// wiki_links rows at user_id=DEFAULT for paths `exhibits/<id>` whose
// underlying interaction is actually owned by a non-default user.
// Idempotent; safe to run multiple times.
app.post("/admin/cleanup-misowned", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.redirect("/admin", 302);
  try {
    const defaultUser = defaultUserId(c.env);
    const linkRes = await c.env.DB
      .prepare(
        `DELETE FROM wiki_links
          WHERE user_id = ?1
            AND src_path IN (
              SELECT 'exhibits/' || i.id FROM interactions i WHERE i.user_id != ?1
            )`,
      )
      .bind(defaultUser)
      .run();
    const pageRes = await c.env.DB
      .prepare(
        `DELETE FROM wiki_pages
          WHERE user_id = ?1
            AND path IN (
              SELECT 'exhibits/' || i.id FROM interactions i WHERE i.user_id != ?1
            )`,
      )
      .bind(defaultUser)
      .run();
    const linksDel = (linkRes.meta as { changes?: number } | undefined)?.changes ?? 0;
    const pagesDel = (pageRes.meta as { changes?: number } | undefined)?.changes ?? 0;
    return c.html(renderError(`Cleaned up ${pagesDel} orphan exhibit pages and ${linksDel} orphan links from ${defaultUser}.`), 200);
  } catch (err) {
    console.error("cleanup-misowned error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// Reingest exhibits that were ingested under the wrong tenant before the
// runSingleIngest user_id fix landed — i.e. rows owned by a non-demo
// user but whose wiki_pages were written under "demo". Optional
// ?user=<slug> form scopes to one tenant; otherwise hits everyone but
// the default. Marks rows pending so the cron drains them naturally.
app.post("/admin/reingest-misowned", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.redirect("/admin", 302);
  if (!c.env.DEEPSEEK_API_KEY) {
    return c.html(renderError("DEEPSEEK_API_KEY not configured"), 500);
  }
  try {
    const onlyUser = (c.req.query("user") ?? "").trim();
    const defaultUser = defaultUserId(c.env);
    const res = onlyUser
      ? await c.env.DB
          .prepare("UPDATE interactions SET analysis_status = 'pending' WHERE user_id = ?1 AND analysis_status = 'done' RETURNING id")
          .bind(onlyUser)
          .all<{ id: string }>()
      : await c.env.DB
          .prepare("UPDATE interactions SET analysis_status = 'pending' WHERE user_id != ?1 AND analysis_status = 'done' RETURNING id")
          .bind(defaultUser)
          .all<{ id: string }>();
    const n = res.results?.length ?? 0;
    const scope = onlyUser ? `user=${onlyUser}` : `all non-${defaultUser}`;
    return c.html(renderError(`Marked ${n} exhibits pending (${scope}). Cron will drain ~${CRON_BATCH_SIZE}/min; estimated ~${Math.ceil(n / CRON_BATCH_SIZE)} min.`), 200);
  } catch (err) {
    console.error("reingest-misowned error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

app.post("/admin/ingest-all-pending", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.redirect("/admin", 302);
  if (!c.env.DEEPSEEK_API_KEY) {
    return c.html(renderError("DEEPSEEK_API_KEY not configured"), 500);
  }
  try {
    const res = await c.env.DB
      .prepare("SELECT id FROM interactions WHERE analysis_status IN ('pending','failed') ORDER BY date DESC LIMIT 500")
      .all<{ id: string }>();
    const ids = (res.results ?? []).map((r) => r.id);
    if (ids.length === 0) return c.redirect("/admin/photos", 302);
    c.executionCtx.waitUntil(
      ingestBatch(c.env, ids).catch((e) =>
        console.error("backfill ingest failed", errMsg(e)),
      ),
    );
    return c.html(renderError(`Queued ${ids.length} items for AI ingest. Refresh /admin/photos to watch status chips flip from pending → running → done. Estimated ~${Math.ceil(ids.length * 4 / 60)} min.`), 200);
  } catch (err) {
    console.error("ingest-all error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

app.post("/admin/ingest-batch", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.redirect("/admin", 302);
  if (!c.env.DEEPSEEK_API_KEY) {
    return c.html(renderError("DEEPSEEK_API_KEY not configured"), 500);
  }
  try {
    const form = await c.req.formData();
    const ids = form
      .getAll("ids")
      .filter((v): v is string => typeof v === "string" && v.length > 0);
    const pageRaw = form.get("page");
    const qRaw = form.get("q");
    const page = Math.max(1, parsePositiveInt(typeof pageRaw === "string" ? pageRaw : undefined, 1));
    const query = typeof qRaw === "string" ? qRaw.trim() : "";

    if (ids.length === 0) return c.redirect("/admin/photos", 302);

    // Mark all as pending up front, then drain in the background.
    for (const id of ids) {
      await c.env.DB
        .prepare("UPDATE interactions SET analysis_status = 'pending' WHERE id = ?1")
        .bind(id)
        .run();
    }
    c.executionCtx.waitUntil(
      ingestBatch(c.env, ids).catch((e) =>
        console.error("admin batch ingest failed", errMsg(e)),
      ),
    );

    const params = new URLSearchParams();
    if (page > 1) params.set("page", String(page));
    if (query) params.set("q", query);
    const qs = params.toString();
    return c.redirect(`/admin/photos${qs ? `?${qs}` : ""}`, 303);
  } catch (err) {
    console.error("admin batch error", err);
    return c.html(renderError(errMsg(err), chrome(c)), 500);
  }
});

// ───────────────────────────── 404 ─────────────────────────────

app.notFound((c) => {
  if (c.req.path.startsWith("/api/")) return c.json({ error: "not_found" }, 404);
  const ch = chrome(c);
  return c.html(renderError(tx("error.notFound", ch.lang ?? "en"), ch), 404);
});

app.onError((err, c) => {
  // The details go to the log; a visitor gets a plain apology, not a stack.
  console.error("unhandled", err);
  if (c.req.path.startsWith("/api/")) return c.json({ error: "internal_error" }, 500);
  let ch: ReturnType<typeof chrome> | undefined;
  try { ch = chrome(c); } catch { /* failed before the session middleware ran */ }
  return c.html(renderError(tx("error.title", ch?.lang ?? "en"), ch), 500);
});

// ───────────────────────────── Museum packs (offline guide data) ─────────────────────────────
// Public, read-only, built from Wikidata + Wikipedia. The iOS app downloads
// a pack before (or at the start of) a visit so that identifying an object
// from its wall label needs no network.

function packLang(raw: string | undefined): PackLang {
  const v = (raw ?? "").toLowerCase();
  if (v === "zh" || v === "zh-cn" || v.startsWith("zh-hans")) return "zh-CN";
  if (v === "zh-tw" || v === "zh-hk" || v.startsWith("zh-hant")) return "zh-TW";
  return PACK_LANGS.find((l) => l.toLowerCase() === v) ?? (v.startsWith("es") ? "es" : "en");
}

/** Serve a cacheable JSON lookup through the edge cache; `make` runs on a miss. */
async function cachedJson(c: Context<{ Bindings: Bindings; Variables: Variables }>, cacheUrl: string, maxAge: number, make: () => Promise<unknown>): Promise<Response> {
  const key = new Request(cacheUrl, { method: "GET" });
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  if (!(await rateLimitOk(c.env.DB, `packs:${clientIp(c.req.raw)}`, 60, 3600))) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const res = new Response(JSON.stringify(await make()), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}` },
  });
  c.executionCtx.waitUntil(cache.put(key, res.clone()));
  return res;
}

app.get("/api/packs/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const lang = packLang(c.req.query("lang"));
  if (q.length < 2) return c.json({ museums: [] });
  const origin = new URL(c.req.url).origin;
  try {
    return await cachedJson(c, `${origin}/api/packs/search?q=${encodeURIComponent(q.toLowerCase())}&lang=${lang}`, 86400, async () => ({
      museums: await searchMuseums(c.env, q, lang),
    }));
  } catch (err) {
    console.error("pack search error", errMsg(err));
    return c.json({ error: "lookup_failed" }, 502);
  }
});

app.get("/api/packs/nearby", async (c) => {
  const lat = parseFloat(c.req.query("lat") ?? "");
  const lon = parseFloat(c.req.query("lon") ?? "");
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return c.json({ error: "invalid_coordinates" }, 400);
  }
  const radius = Math.min(50, Math.max(0.5, parseFloat(c.req.query("radius_km") ?? "3") || 3));
  const lang = packLang(c.req.query("lang"));
  // ~100 m grid: plenty for "which museum am I in", and the reader's exact
  // position is neither cached nor sent upstream.
  const rlat = Math.round(lat * 1000) / 1000, rlon = Math.round(lon * 1000) / 1000;
  const origin = new URL(c.req.url).origin;
  try {
    return await cachedJson(c, `${origin}/api/packs/nearby?lat=${rlat}&lon=${rlon}&r=${radius}&lang=${lang}`, 86400, async () => ({
      museums: await nearbyMuseums(c.env, rlat, rlon, radius, lang),
    }));
  } catch (err) {
    console.error("pack nearby error", errMsg(err));
    return c.json({ error: "lookup_failed" }, 502);
  }
});

app.get("/api/packs/:qid", async (c) => {
  const qid = c.req.param("qid");
  if (!QID_RE.test(qid)) return c.json({ error: "invalid_qid" }, 400);
  const lang = packLang(c.req.query("lang"));
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=3600" };
  try {
    const stored = await getStoredPack(c.env.MEDIA, qid, lang);
    if (stored) return new Response(stored, { headers });
    // Building costs dozens of upstream requests: keep it rare per visitor.
    if (!(await rateLimitOk(c.env.DB, `packbuild:${clientIp(c.req.raw)}`, 12, 3600))) {
      return c.json({ error: "rate_limited" }, 429);
    }
    const pack = await buildPack(c.env, c.env.DB, qid, lang);
    if (!pack) return c.json({ error: "not_found" }, 404);
    return new Response(await storePack(c.env.MEDIA, pack), { headers });
  } catch (err) {
    console.error("pack build error", qid, errMsg(err));
    return c.json({ error: "build_failed" }, 502);
  }
});

// Link a batch of wiki pages to Wikidata now instead of waiting for cron.
// Returns what was decided for each page so matches can be spot-checked.
app.post("/admin/wikidata/link", async (c) => {
  if (!(await isAdminAuthed(c.env, c.req.raw))) return c.json({ error: "unauthorized" }, 401);
  const n = Math.min(40, Math.max(1, parseInt(c.req.query("n") ?? "10", 10) || 10));
  const user = c.req.query("user") || undefined;
  // ?user=<name>&path=a,b re-checks those pages even if they were checked before.
  const paths = (c.req.query("path") ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  try {
    const results = await linkBatch(c.env, c.env.DB, n, user, paths.length ? paths : undefined);
    return c.json({ checked: results.length, linked: results.filter((r) => r.qid).length, results });
  } catch (err) {
    console.error("wikidata link error", err);
    return c.json({ error: errMsg(err) }, 500);
  }
});

// ───────────────────────────── Cron handler ─────────────────────────────
// Drains a small batch of pending/failed ingests on each tick. Configured
// in wrangler.toml [triggers]. Each tick runs sequentially; the platform
// gives scheduled handlers their own CPU budget separate from request
// handlers, so the long backfill no longer competes with user traffic.

const CRON_BATCH_SIZE = 8;

async function scheduled(_event: ScheduledEvent, env: Bindings, ctx: ExecutionContext): Promise<void> {
  // Wikidata linking runs on every tick, alongside whatever ingest does.
  // Without a contact User-Agent Wikimedia allows 10 requests a minute, so
  // do one page per tick; with one, a handful.
  if ((env.WIKIDATA_LINKING ?? "").toLowerCase() !== "off") {
    const n = parseInt(env.WIKIDATA_BATCH_SIZE ?? "", 10) || (isIdentified(env) ? 4 : 1);
    ctx.waitUntil(
      linkBatch(env, env.DB, Math.min(12, Math.max(1, n)))
        .then((r) => { if (r.length) console.log("cron: wikidata checked", r.length, "linked", r.filter((x) => x.qid).length); })
        .catch((e) => console.error("cron wikidata error", errMsg(e))),
    );
  }
  if (!env.DEEPSEEK_API_KEY) {
    console.log("cron: DEEPSEEK_API_KEY not set, skipping");
    return;
  }
  try {
    // Pick up pending/failed rows first; once those are exhausted, drain
    // rows whose analysis_version is older than the current — these are
    // the ones that need re-ingest for new bilingual / schema-bumped output.
    const CURRENT = 4; // matches ANALYSIS_VERSION in src/ai/prompts.ts
    let res = await env.DB
      .prepare(
        "SELECT id FROM interactions WHERE analysis_status IN ('pending','failed') ORDER BY date DESC LIMIT ?1",
      )
      .bind(CRON_BATCH_SIZE)
      .all<{ id: string }>();
    if (!res.results?.length) {
      res = await env.DB
        .prepare(
          "SELECT id FROM interactions WHERE analysis_status = 'done' AND COALESCE(analysis_version, 0) < ?1 ORDER BY date DESC LIMIT ?2",
        )
        .bind(CURRENT, CRON_BATCH_SIZE)
        .all<{ id: string }>();
    }
    const ids = (res.results ?? []).map((r) => r.id);
    if (ids.length) {
      console.log("cron: draining", ids.length, "exhibits");
      ctx.waitUntil(ingestBatch(env, ids));
      return;
    }
    // Once all exhibits are at v4, switch to draining stale entity pages
    // (concept/place/period/etc) that survived previous re-ingests without
    // being themselves bilingualized — these don't go through the full
    // exhibit ingest, just one focused translation call each. Scan all
    // tenants so every user's pages get drained, not just the default one.
    const stale = await findStaleEntityPages(env.DB, null, CRON_BATCH_SIZE);
    if (!stale.length) {
      console.log("cron: nothing to ingest or translate");
      return;
    }
    console.log("cron: translating", stale.length, "stale entity pages");
    ctx.waitUntil(translateBatch(env, stale));
  } catch (e) {
    console.error("cron error", errMsg(e));
  }
}

async function translateBatch(env: Bindings, pages: WikiPageRow[]): Promise<void> {
  const ai = getAiProvider(env);
  for (const page of pages) {
    try {
      const r = await translateEntityPage(ai, env.DB, page);
      if (!r.ok) console.error("translate failed", page.path, r.error);
    } catch (e) {
      console.error("translate exception", page.path, errMsg(e));
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

export default {
  fetch: app.fetch,
  scheduled,
};

// ───────────────────────────── helpers ─────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function clip(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}

/** When the photo was taken. Trusts the client's timestamp (captures are
 *  often synced hours later, once the visitor is back online) unless it is
 *  missing, unparseable, or in the future. */
function captureDate(raw: unknown): string {
  if (typeof raw === "string" && raw) {
    const t = Date.parse(raw);
    if (Number.isFinite(t) && t <= Date.now() + 5 * 60_000 && t > Date.UTC(2000, 0, 1)) {
      return new Date(t).toISOString();
    }
  }
  return nowISO();
}

function parsePositiveInt(v: string | undefined, fallback: number): number {
  if (!v) return fallback;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  try {
    return String(e);
  } catch {
    return "unknown error";
  }
}

function defaultUserId(env: Bindings): string {
  return env.DEFAULT_USER_ID || "default";
}

// Pull the per-request chrome opts every renderXXX wants so its layout()
// gets the right user / language / signed-in indicator on every page.
function chrome(c: { var: Variables }): { currentUser: string; isSignedIn: boolean; lang: Lang } {
  return { currentUser: c.var.currentUser, isSignedIn: c.var.isSignedIn, lang: c.var.lang };
}

async function runSingleIngest(env: Bindings, id: string): Promise<string> {
  const ai = getAiProvider(env);
  const row = await getInteractionById(env.DB, id);
  if (!row) throw new Error(`interaction not found: ${id}`);
  await ingestExhibit(ai, env.DB, {
    exhibitId: id,
    userId: row.user_id,
    description: row.response ?? "",
    labelText: row.label_text ?? undefined,
    capturedAt: row.date ?? new Date().toISOString(),
    imageHint: row.image ?? undefined,
  });
  return row.user_id;
}

async function ingestBatch(env: Bindings, ids: string[]): Promise<void> {
  // Sequential with small inter-call delay to keep within DeepSeek rate limits.
  for (const id of ids) {
    try {
      await runSingleIngest(env, id);
    } catch (e) {
      console.error("ingest", id, errMsg(e));
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

function userCookie(token: string, maxAge: number): string {
  return `${USER_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

/** Mint a session for `user`: sets the cookie and returns the raw token. */
async function startSession(
  c: { env: Bindings; header: (name: string, value: string) => void },
  user: string,
): Promise<string> {
  const token = await signUserToken(sessionSecret(c.env), user, USER_TTL_SECONDS);
  c.header("Set-Cookie", userCookie(token, USER_TTL_SECONDS));
  return token;
}

/** Only same-site absolute paths; anything else falls back to "/". */
function safeNextPath(raw: string | undefined | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return "/";
  return raw;
}

/** Stage `email` as the account's recovery address and mail the
 *  confirmation link. The current PIN is kept. Returns false when the email
 *  is already bound to another account or the mail could not be sent. */
async function sendRecoveryEmailVerification(
  c: { env: Bindings; req: { url: string } },
  userId: string,
  email: string,
): Promise<boolean> {
  try {
    const taken = await getUserByEmail(c.env.DB, email);
    if (taken && taken.user_id !== userId) return false;
    const row = await getUserRow(c.env.DB, userId);
    if (!row?.pin_hash || !row.pin_salt || !row.pin_iterations) return false;
    const token = generateToken();
    const ttlMin = 30;
    await setPendingPin(c.env.DB, userId, {
      pendingEmail: email,
      pendingPinHash: row.pin_hash,
      pendingPinSalt: row.pin_salt,
      pendingPinIterations: row.pin_iterations,
      pendingTokenHash: await hashToken(token),
      pendingExpiresAt: new Date(Date.now() + ttlMin * 60_000).toISOString(),
    });
    const link = `${baseUrl(c.req.url)}/me/security/verify?u=${encodeURIComponent(userId)}&token=${token}`;
    await sendEmail(c.env, { to: email, ...pinVerifyTemplate({ link, user: userId, ttlMinutes: ttlMin }) });
    return true;
  } catch (e) {
    console.error("recovery email verification failed", errMsg(e));
    return false;
  }
}

function sessionSecret(env: Bindings): string {
  // Prefer a dedicated secret; fall back to the password so the cookie is still
  // signed even if only ADMIN_PASSWORD is configured. Set both via:
  //   wrangler secret put ADMIN_PASSWORD
  //   wrangler secret put ADMIN_SESSION_SECRET
  return env.ADMIN_SESSION_SECRET || env.ADMIN_PASSWORD || "";
}

async function isAdminAuthed(env: Bindings, req: Request): Promise<boolean> {
  const secret = sessionSecret(env);
  if (!secret) return false;
  const token = parseCookie(req.headers.get("cookie"), ADMIN_COOKIE);
  return verifySession(secret, token);
}

function guessContentType(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "heic":
      return "image/heic";
    default:
      return "application/octet-stream";
  }
}
