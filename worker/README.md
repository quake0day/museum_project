# MuseIQ — Cloudflare Worker

Edge-rendered rewrite of the MuseIQ museum-interaction backend.
Replaces the Go + Gin + SQLite + local-filesystem stack with:

- **Hono** on Cloudflare Workers — routing, HTML, JSON API
- **D1** — SQLite-compatible store for interaction metadata
- **R2** — object store for image payloads
- **Workers Assets** — zero-cost static serving for CSS/JS/fonts

The upload body is unchanged (`POST /api/interactions/list` with a JSON
array of `{id, response, image (base64 data URL), date}`), but from v1.2
the request must be signed in — see [Accounts](#accounts-and-privacy).

## Prerequisites

- [Bun](https://bun.sh) — used for the migration script (`bun run scripts/migrate.ts`)
- A Cloudflare account with Workers + D1 + R2 enabled
- `wrangler login` once to authenticate

```bash
npm install         # or: bun install
```

## One-time Cloudflare setup

```bash
# 1. Create the D1 database — copy the returned database_id into wrangler.toml
wrangler d1 create museum-db

# 2. Create the R2 bucket (default name matches wrangler.toml)
wrangler r2 bucket create museum-media

# 3. Apply schema to production D1
npm run db:init        # == wrangler d1 execute museum-db --file=migrations/0001_init.sql --remote
```

After step 1 you must paste the `database_id` into `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "museum-db"
database_id = "REPLACE_WITH_D1_ID"   # ← here
```

## Data migration (Django SQLite → D1 + R2)

The repository root contains the legacy data:

- `db.sqlite3::api_interaction` — 222 rows
- `media/images/*.jpeg` — 193 original images (29 rows point at deleted files)

The migration script reads both, normalizes IDs/dates, emits
`migrations/seed.sql`, and uploads each image to R2 via wrangler.

```bash
bun run migrate            # production (default)
bun run migrate --local    # local wrangler simulator
bun run migrate --sql-only # just regenerate seed.sql, skip R2 uploads
bun run migrate --skip-existing  # skip R2 uploads for keys already present
```

Then apply the generated seed:

```bash
npm run db:seed            # wrangler d1 execute ... --file=migrations/seed.sql --remote
```

Environment overrides:

| var | default | meaning |
|-----|---------|---------|
| `SRC_DB` | `../db.sqlite3` | source SQLite file |
| `SRC_MEDIA` | `../media` | source image directory |
| `R2_BUCKET` | `museum-media` | destination R2 bucket |

## Local development

```bash
npm run db:init:local      # apply schema to local D1
bun run migrate --local    # seed local D1 + R2
npm run db:seed:local      # apply seed.sql to local D1
npm run dev                # wrangler dev — http://localhost:8787
```

`public/static/vendor/` and `public/static/fonts/` (d3, Leaflet, OpenCC,
Inter, Fraunces) are copied out of `node_modules` so that pages load no
script, style or font from another host — some of those hosts are not
reachable from mainland China. After changing one of those dependencies:

```bash
npm run vendor
```

Local secrets go in `worker/.dev.vars` (git-ignored), for example
`ADMIN_SESSION_SECRET`, `ADMIN_PASSWORD` and a model key.

## Deploy

```bash
npm run deploy             # wrangler deploy
```

A push to `master` that touches `worker/**` also deploys, through GitHub
Actions. Migrations are **not** applied by either path.

### Upgrading an existing deployment to v1.2

Apply the two new migrations to the remote database **before** the new
worker goes live — the new code reads columns the old schema lacks:

```bash
wrangler d1 execute museum-db --remote --file=migrations/0009_auth_hardening.sql
wrangler d1 execute museum-db --remote --file=migrations/0010_wikidata.sql
npm run deploy
```

What changes for people already using the site:

- Every account needs a 6-digit PIN. An account that never had one is
  asked to create it at its next sign-in; whoever signs in first with that
  name keeps it.
- Sessions issued by older versions stop working; everyone signs in again.
- A wiki is private to its owner unless they make it public under
  *Account security*. The `demo` wiki stays public.
- Uploads need a signed-in session, so an iOS build older than v1.2 can
  no longer upload.
- Once pages are matched to Wikidata, pages of the same kind that turn out
  to be the same thing are merged (see below).

## Accounts and privacy

There are no passwords and no required email: a name plus a 6-digit PIN.

- `POST /api/login` `{name, pin?}` → `{ok, user, token}`. Without a PIN it
  answers `{requiresPin: true}` for an existing account or
  `{needsSetup: true}` for a free name. Five wrong PINs lock the account
  for 15 minutes (`locked`, `retryAfter`).
- `POST /api/signup` `{name, pin, email?}` → `{ok, user, token}`, or
  `name_taken` / `reserved` / `invalid_name` / `invalid_pin`.
- Send the token as `Authorization: Bearer <token>`. Browsers get the same
  token in an HttpOnly cookie. `GET /api/me` tells you who you are.
- Changing or resetting the PIN ends every other session of that account.
- An optional email (sent through Resend, `RESEND_API_KEY`) is used only to
  reset a forgotten PIN.
- Sign-in, sign-up, uploads and the AI endpoints are rate-limited per
  account and per address; the counters live in the `rate_limits` table.

Pages come in English, 简体中文, 繁體中文 and Español. `/en/…`, `/cn/…`,
`/tw/…` and `/es/…` pick a language and remember it; otherwise the
browser's `Accept-Language` decides.

## Wikipedia and Wikidata

AI-written wiki pages are checked against Wikidata by the cron job, a few
per minute. A page that matches an entry with enough confidence gets:

- a **"What Wikipedia says"** card: the Wikipedia introduction in the
  reader's language, key facts (dates, maker, material, collection), other
  names, and a link to the article, with the CC BY-SA notice;
- a stable id (`wiki_pages.qid`). Two pages of the same kind with the same
  id — `styles/baroque` and `styles/baroque-style` — are merged: links are
  rewritten, the old address redirects, and the old text is kept in
  `wiki_redirects.archived_body` so a merge can be undone by hand.

A page with no confident match is left exactly as it was.

Wikimedia allows **10 requests a minute** to a client that does not say
who runs it, and 200 a minute to one that does. Out of the box the worker
identifies itself only as `museum-guide-worker`, and links about one page a
minute. To go faster, set a User-Agent that names a way to reach you, in
the form Wikimedia asks for:

```bash
wrangler secret put WIKIMEDIA_USER_AGENT
# e.g.  MyMuseumGuide/1.2 (https://example.org/contact)
```

`POST /admin/wikidata/link?n=10&user=<name>` (admin session) links a batch
on demand and returns each decision; add `&path=a,b` to re-check particular
pages.

## Offline museum packs

Read-only JSON for the iOS app to download on Wi-Fi before a visit. Built
from Wikidata and Wikipedia on first request, then kept in R2 for 30 days.

| Path | Returns |
|------|---------|
| `GET /api/packs/search?q=&lang=` | museums matching a name |
| `GET /api/packs/nearby?lat=&lon=&lang=&radius_km=` | museums around a point (3 km unless told otherwise, 50 km at most), nearest first |
| `GET /api/packs/<QID>?lang=` | the museum plus up to 300 of its best-known objects: title, other names, maker, date, material, accession number, a short Wikipedia summary, image link |

`lang` is `en`, `zh-CN`, `zh-TW` or `es`. A pack built while Wikipedia is
throttling the worker carries `"partial": true` and is rebuilt after six
hours. Coverage follows Wikidata: large museums have hundreds of objects,
small ones may have none. Images are links to Wikimedia Commons and each
keeps its own license.

## Live answers

`POST /api/analyze/stream` (signed in) takes `{model, prompt, image?,
system?, history?}` and answers as server-sent events:

```
data: {"delta":"The vessel is a "}
data: {"delta":"bronze ding…"}
data: {"done":true,"model":"claude-haiku-4-5","provider":"anthropic"}
```

A failure arrives as `data: {"error":"rate_limited"|"not_configured"|"declined"|"upstream"}`;
details go to the worker log, not to the client. `GET /api/analyze/models`
lists the models and names the default. `POST /api/analyze` is the older
all-at-once form.

## Configuration

Secrets (`wrangler secret put …`): `ADMIN_SESSION_SECRET` (also signs user
sessions — required), `ADMIN_PASSWORD`, and whichever model keys you use:
`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`; `RESEND_API_KEY`
for PIN-reset mail.

Optional variables:

| var | default | meaning |
|-----|---------|---------|
| `WIKIMEDIA_USER_AGENT` | generic | identifies the worker to Wikimedia; see above |
| `WIKIDATA_LINKING` | on | `off` stops the cron job from linking pages |
| `WIKIDATA_BATCH_SIZE` | 1, or 4 with a User-Agent set | pages linked per minute (max 12) |
| `ANALYZE_DEFAULT_MODEL` | first fast model | model the app uses when none is chosen |
| `ANTHROPIC_BASE_URL` | Anthropic | point the SDK at a gateway or a local stand-in |

## Routes

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/` | Home: your museum journal, or the demo for visitors |
| GET | `/login`, `/me/security` | Sign in, create a PIN, privacy |
| GET | `/interactions/view` | Your captures, with search |
| GET | `/wiki/<user>/…` | The wiki: pages, search, ask, quiz, compare |
| GET | `/me/timeline`, `/me/map`, `/me/graph`, `/me/quests` | Other views of the same collection |
| GET | `/media/*` | Images from R2 |
| GET | `/api/health`, `/api/stats`, `/api/me` | Liveness, counts, session |
| POST | `/api/login`, `/api/signup` | Accounts |
| GET | `/api/interactions/list?page=&q=` | Your captures as JSON |
| POST | `/api/interactions/list` | Upload captures (signed in) |
| POST | `/api/analyze/stream`, `/api/analyze` | Explain a photo |
| GET | `/api/packs/…` | Offline museum packs |

## Limits to keep in mind

- **Workers CPU**: 30s on paid, 10ms on free. Batching 10 base64-decoded
  images costs a handful of ms of CPU (most time is R2 I/O, async).
- **D1 writes**: 50k writes/day on free tier, 50M on $5 Workers Paid.
- **R2 storage**: 10GB free, $0.015/GB after.

## Layout

```
worker/
├── src/
│   ├── index.ts        # Hono app: routes, sessions, cron
│   ├── account.ts      # names, PINs, session tokens, rate limits
│   ├── db.ts           # D1 queries (list + stats + save)
│   ├── templates.ts    # Server-rendered HTML
│   ├── i18n.ts         # strings (en, zh-CN, zh-TW) · i18n.es.ts (es)
│   ├── ai/             # model calls: vision.ts, stream.ts, prompts.ts
│   ├── wiki/           # ingest, views, search, quests
│   ├── wikidata/       # client.ts, entity.ts, link.ts, packs.ts
│   └── util.ts         # date / base64 / escape helpers
├── public/
│   ├── static/css/style.css   # Full design system (light + dark)
│   ├── static/js/main.js      # Theme, menus, language, lightbox
│   ├── static/vendor/ · static/fonts/   # copied by `npm run vendor`
│   └── favicon.svg
├── migrations/                # D1 schema, applied by hand in order
├── scripts/
│   ├── migrate.ts             # Django → D1 + R2 migration (Bun)
│   └── vendor.mjs             # copies browser libraries into public/
├── wrangler.toml
└── package.json
```

The original Go code in the repo root (`main.go`, `controllers/`,
`models/`, `templates/`, `static/`) is superseded by this Worker and
can be archived or deleted once the migration is verified.
