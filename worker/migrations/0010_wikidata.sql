-- v1.2: ground the wiki in Wikidata / Wikipedia.
--
--   wiki_pages.qid            Wikidata item the page is about (NULL = none found yet)
--   wiki_pages.qid_checked_at when the linker last looked (NULL = not yet tried)
--   wikidata_entities         shared cache of normalised entity facts + Wikipedia
--                             summaries, keyed by QID (one row serves every user)
--   wiki_redirects            where a merged duplicate page now lives. The old
--                             body is kept so a merge can be undone by hand.

ALTER TABLE wiki_pages ADD COLUMN qid TEXT;
ALTER TABLE wiki_pages ADD COLUMN qid_checked_at TEXT;
CREATE INDEX IF NOT EXISTS idx_wiki_qid ON wiki_pages(user_id, qid);
CREATE INDEX IF NOT EXISTS idx_wiki_qid_todo ON wiki_pages(qid_checked_at, kind);

CREATE TABLE IF NOT EXISTS wikidata_entities (
  qid        TEXT PRIMARY KEY,
  data_json  TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wiki_redirects (
  user_id       TEXT NOT NULL,
  from_path     TEXT NOT NULL,
  to_path       TEXT NOT NULL,
  reason        TEXT,
  archived_body TEXT,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (user_id, from_path)
);
