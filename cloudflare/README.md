# The site on Cloudflare

https://bigfatdummysim.nacofpv.com has run from here since 2026-12-29, and
https://sim.nacofpv.com, where it was tried out, is the same Worker and the same
records. Nothing at home is involved: no tunnel, no Docker, no Optiplex.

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

## The move from the Optiplex, and the way back

- **The main address is a route on top of the tunnel's DNS record** (`wrangler.jsonc`).
  Cloudflare will not make a custom domain of a name that has a record already, and a
  route needs none changed. **The record has to stay.** Deleting the tunnel's entry for
  this name can take it along, and then the address is gone.
- To be rid of the tunnel's entry: delete it and its DNS record, change the route to
  `{ "pattern": "bigfatdummysim.nacofpv.com", "custom_domain": true }`, and deploy
  straight away. The site is down in between.
- To go back: `docker start fpvsim fpvsim-admin` on the Optiplex, take the route out,
  deploy. The box's records end at the move; the stats page's "sessions" and "visits and
  downloads" links give the same two files with everything in them.
- The box's records were imported on the day (1,264 visits and downloads, 238 sessions)
  and the totals compared with `tools/admin.py`: equal. `VISITOR_SALT` is the box's
  `data/.salt`, so visitors from before are recognised.
- Settings are kept per address (localStorage), which is why the address moved here
  rather than the pilots.
