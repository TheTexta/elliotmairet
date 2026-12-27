---
name: catalogue-snapshot
description: Check Elliot Mairet catalogue consistency and freshness when changing photograph writers, snapshot SQL, gallery queries, Next.js caching or browser palette revalidation. Use for missing, mixed or reappearing photographs.
---

From the `elliotmairet` root, with the lockfile dependencies installed:

```sh
node .agents/skills/catalogue-snapshot/check.mjs
```

This runs offline with synthetic data and the installed Next cache handler.

1. Require exit 0 and `PASS`. An exception or counterexample fails the check. Exit 2 means the checks ran but [coverage.json](coverage.json) drifted; reconcile the affected assumptions before trusting even a passing trace.
2. Require **consistency**: every successful lookup returns exactly the ordered membership and requested ranks of one SQL statement. Require **freshness**: a lookup starting after `COMMIT` sees that commit or a later state, even if tag expiry is lost. A lookup in progress before the commit may return its earlier complete result.
3. Require counterexamples for the split-read, fixed-key and unchecked-revision controls. For a regression, follow the shortest trace to the source below. Compare IDs and ranks, not only counts. Hold the old response after the statement samples, commit without expiring, fill the new key, release the old response, and read both projections again.
4. Run the isolated database and Next integration checks for affected writers and routes. For the palette endpoint require a fresh `200` after a withdrawal and a bodyless `304` for an unchanged representation, using an actual conditional GET. See [findings.md](findings.md) for the proof, schedules and limits.

## Review coverage

The revised checks use the in-progress work based on `7d487b1d969e3f0068ef1e98f0a3fb1f6902eac7`. The pins identify reviewed source and installed Next internals; the base commit alone does not implement the protocol.

| Step | Inspect |
|---|---|
| Commit | Catalogue snapshot/revision migrations under `supabase/migrations/`, including triggers on `photographs`, `photo_palette_colours` and `photo_oklab_features`. Trace publication, withdrawal, palette replacement, and external backfills to these tables. Confirm atomic revision changes for every public-field write, including edits and competing updates, and no visible change on rollback. |
| Select key and sample | `lib/supabase/public.ts` and `lib/photographs/queries.ts`: uncached `photograph_catalogue_revision`, projection and revision cache key, `photograph_catalogue_snapshot_at`, bounded retry, and direct `photograph_catalogue_snapshot` with caching disabled or after two mismatches. |
| Fill and hit | `node_modules/next/dist/server/web/spec-extension/unstable-cache.js` and `lib/incremental-cache/` in the same `server/` directory. Confirm the revision argument is part of the invocation key and each cached body is one verified projection. |
| Consume | `app/(public)/page.tsx`, `app/api/gallery/palettes/route.ts`, and `lib/photographs/colour-palettes.ts`. Confirm new requests reach the query and settled browser results revalidate with an explicit no-store conditional fetch. |
| Expire | `lib/cache-invalidation.ts` and its callers. Check invalidation still reaches any detail, sitemap or other consumers that rely on it; the catalogue result itself does not depend on expiry. |

After drift, inspect untracked migrations, new call sites, cache handlers and dependency changes as well as the diff against the base. For a protocol change update [model.mjs](model.mjs), the executable checks and the proof together. Keep the three negative controls. Rerun the checker and affected integration checks before updating reviewed SHA-256 pins with `shasum -a 256`. Advance the recorded base only once the verified implementation exists at that commit.
