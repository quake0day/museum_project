// account.ts
// Account rules shared by the HTML login form and the JSON API (iOS).
//
// Every account has a 6-digit PIN. A name with no PIN yet — brand new, or a
// legacy "name only" account — must be claimed by choosing one before a
// session is issued. Reserved names (the public showcase tenant, route
// words) can never be signed in to.

import { hashPin, verifyPin, isValidPin } from "./auth";
import { getUserRow, recordFailedAttempt, resetFailedAttempts } from "./db";

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_SECONDS = 15 * 60;

const RESERVED_NAMES = new Set([
  "default", "demo", "admin", "api", "me", "wiki", "login", "logout",
  "static", "media", "about", "interactions", "cn", "tw", "en", "es",
  "index", "null", "undefined", "museiq",
]);

export function isReservedName(slug: string, defaultUser: string): boolean {
  return slug === defaultUser || RESERVED_NAMES.has(slug);
}

export type LoginResult =
  | { kind: "ok" }
  | { kind: "needs_setup" }                       // no account, or no PIN yet
  | { kind: "needs_pin"; lockedFor: number }      // has a PIN, none supplied
  | { kind: "locked"; lockedFor: number }
  | { kind: "wrong_pin"; lockedFor: number };     // lockedFor > 0 when this attempt tripped the lock

/** Check a name (+ optional PIN) against the stored account. Records failed
 *  attempts and lockouts; never issues a session itself. */
export async function attemptLogin(
  db: D1Database,
  slug: string,
  pin: string,
): Promise<LoginResult> {
  const row = await getUserRow(db, slug);
  const hasPin = !!(row?.pin_hash && row.pin_salt && row.pin_iterations);
  if (!row || !hasPin) return { kind: "needs_setup" };

  const lockedUntil = row.locked_until ? Date.parse(row.locked_until) : 0;
  const lockedFor = lockedUntil > Date.now() ? Math.ceil((lockedUntil - Date.now()) / 1000) : 0;

  if (!pin) return { kind: "needs_pin", lockedFor };
  if (lockedFor > 0) return { kind: "locked", lockedFor };

  const ok = await verifyPin(pin, {
    hash: row.pin_hash!, salt: row.pin_salt!, iterations: row.pin_iterations!,
  });
  if (!ok) {
    // A lock that has already run out starts a fresh count.
    const priorFails = lockedUntil && lockedUntil <= Date.now() ? 0 : (row.failed_attempts ?? 0);
    if (priorFails === 0 && (row.failed_attempts ?? 0) > 0) await resetFailedAttempts(db, slug);
    const lockNow = priorFails + 1 >= MAX_FAILED_ATTEMPTS;
    const lockIso = lockNow ? new Date(Date.now() + LOCKOUT_SECONDS * 1000).toISOString() : null;
    await recordFailedAttempt(db, slug, lockIso);
    return { kind: "wrong_pin", lockedFor: lockNow ? LOCKOUT_SECONDS : 0 };
  }
  await resetFailedAttempts(db, slug);
  return { kind: "ok" };
}

export type ClaimResult = { kind: "ok" } | { kind: "taken" } | { kind: "bad_pin" };

/** Create an account, or claim a legacy one that never had a PIN, by setting
 *  its first PIN. Atomic: of two racing claims only one wins. Also bumps
 *  session_epoch so any session minted for the name before now dies. */
export async function claimAccount(
  db: D1Database,
  slug: string,
  pin: string,
  displayName: string | null,
): Promise<ClaimResult> {
  if (!isValidPin(pin)) return { kind: "bad_pin" };
  const h = await hashPin(pin);
  const nowSec = Math.floor(Date.now() / 1000);
  await db.prepare("INSERT OR IGNORE INTO users (user_id) VALUES (?1)").bind(slug).run();
  const res = await db.prepare(
    `UPDATE users
        SET pin_hash = ?2, pin_salt = ?3, pin_iterations = ?4,
            pin_set_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            session_epoch = ?5,
            display_name = COALESCE(display_name, ?6),
            failed_attempts = 0, locked_until = NULL,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE user_id = ?1 AND pin_hash IS NULL`,
  ).bind(slug, h.hash, h.salt, h.iterations, nowSec, displayName).run();
  const changed = (res.meta as { changes?: number } | undefined)?.changes ?? 0;
  return changed === 1 ? { kind: "ok" } : { kind: "taken" };
}

/** Invalidate every session issued before now (call after a PIN change). */
export async function bumpSessionEpoch(db: D1Database, slug: string): Promise<void> {
  await db.prepare(
    "UPDATE users SET session_epoch = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = ?1",
  ).bind(slug, Math.floor(Date.now() / 1000)).run();
}

// ─── fixed-window rate limiting ───
//
// One row per key. Returns true while the caller is within `limit` hits per
// `windowSec`. `cost` lets a batch upload count once per item.

export async function rateLimitOk(
  db: D1Database,
  key: string,
  limit: number,
  windowSec: number,
  cost = 1,
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % windowSec);
  const row = await db.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start
                      THEN rate_limits.count + excluded.count
                      ELSE excluded.count END,
         window_start = excluded.window_start
     RETURNING count`,
  ).bind(key, windowStart, cost).first<{ count: number }>();
  return (row?.count ?? cost) <= limit;
}

export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}
