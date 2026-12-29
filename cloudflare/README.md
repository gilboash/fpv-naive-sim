# The site on Cloudflare

https://sim.nacofpv.com, running beside the one on the Optiplex
(https://bigfatdummysim.nacofpv.com) since 2026-12-29. No tunnel, no Docker, no machine
at home. The two are deployed separately and keep separate records.

| Part | What it is |
|---|---|
| Pages, sim, radio package | the ordinary build, as static files (`build.mjs` → `../dist-cloudflare`) |
| `src/worker.ts` | session reports, visit and download counts, the video in pieces (Safari needs that) |
| `src/auth.ts`, `src/stats.ts` | the stats page, `tools/admin.py` for the database, behind a password |
| D1 database `fpvsim` | `migrations/`: one row per session, one per visit or download |

## Doing things

Run these in this folder, after `npm install` once. `wrangler login` signs a machine in.

- `npm run deploy` — type-check, build, test here, deploy, test the live site.
  `npm run deploy -- --dry-run` stops before anything leaves this machine.
- `npm run check` — only the tests, in Cloudflare's own runtime with a throwaway database.
- `npm run stats-link` — a link that works once, to choose the stats password. Also the way
  back in after forgetting the password or the page's address, which moves.
- `npx wrangler rollback` — back to the version before. The database is not part of it.
- `npx wrangler d1 export fpvsim --remote --output backup.sql` — a copy of the records.
  Cloudflare itself can go back 7 days (`wrangler d1 time-travel`).

`node` is in `devDependencies` because wrangler needs a newer one than this Mac has.

## Secrets

Set on the Worker, not in the repository, which is public: `VISITOR_SALT`, `SESSION_KEY`,
`STATS_PATH`, `SETUP_TOKEN_HASH`. They cannot be read back. `stats-link` replaces the last
two. Replacing `VISITOR_SALT` makes every earlier visitor count as a new one.

## Limits (free plan)

100,000 Worker requests and 100,000 rows written a day. The pages and the sim are plain
files and count towards neither, so running out stops the statistics, the radio download
and the video until midnight UTC, and never the sim.

## If this becomes the main address

- **Settings are kept per address** (localStorage): radio setup, rates, map. Moving the
  old address onto this Worker keeps them; sending people to the new one does not.
- The old address is a tunnel record in DNS; it has to be deleted before the Worker can
  have it (`routes` in `wrangler.jsonc`).
- The records on the box can be imported: `sessions.jsonl` through `cleanReport`, newest
  per session, and `events.jsonl` as it is. Put the box's `data/.salt` in `VISITOR_SALT`
  first, or its visitors will not match the ones here.
- `canonical`, `og:url`, `robots.txt`, `sitemap.xml` and `llms.txt` name the old address,
  on purpose, so that search engines do not see two copies.
