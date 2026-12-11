-- 0009_auth_hardening.sql
-- Closes the "type any name and you are that person" hole.
--
--   * users.session_epoch — unix seconds. Session tokens issued before this
--     moment are rejected, so setting/changing/resetting a PIN signs every
--     other device out.
--   * users.is_public     — 1 = anyone may read /wiki/<user>; 0 = owner only.
--     Only the showcase tenant starts public.
--   * users.display_name  — the name as typed (user_id is the slug).
--   * interactions.*      — optional capture metadata sent by the iOS app.
--   * rate_limits         — fixed-window counters (sign-up, login, uploads,
--     vision calls).
--
-- Forward-only. SQLite has no ADD COLUMN IF NOT EXISTS, so run exactly once.

ALTER TABLE users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN is_public     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN display_name  TEXT;

INSERT OR IGNORE INTO users (user_id) VALUES ('demo');
UPDATE users SET is_public = 1 WHERE user_id = 'demo';

ALTER TABLE interactions ADD COLUMN label_text TEXT;
ALTER TABLE interactions ADD COLUMN museum_qid TEXT;
ALTER TABLE interactions ADD COLUMN lang       TEXT;

CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,   -- unix seconds, start of the current window
  count        INTEGER NOT NULL
);
