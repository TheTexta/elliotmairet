# Development and configuration

## Runtime and services

Use Node.js 22 or later and npm with the committed `package-lock.json`:

```bash
npm ci
cp .env.example .env.local
```

Edit `.env.local` before starting the application. This repository does not
provision an isolated Supabase/R2 environment. Its example image/media origins
point to shared services, and omitting the Supabase URL defaults to
`https://api.dextery.dev`. Local admin actions can therefore mutate a real
catalogue; use an explicitly approved target.

The application uses Next.js App Router, React, TypeScript, Tailwind CSS v4,
Motion, Supabase Postgres/Auth and Cloudflare R2. Sharp, `exif-reader` and `exifr`
handle image analysis and capture dates. Exact versions and commands are in
[`package.json`](../package.json); dependency refresh evidence and compatibility
exceptions are in [`dependency-updates.md`](dependency-updates.md).

## Environment

| Variables | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase API origin; set explicitly for the intended environment. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Required public client key. Legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` is also accepted. |
| `PHOTOGRAPH_CATALOGUE_CACHE` | Server-only. Defaults to revision-based caching. Set `off` to bypass the revision and read the atomic snapshot directly. See [rollout requirements](public-gallery.md#catalogue-cache). |
| `CMS_ACCESS_MODE` | Server-only: unset / `legacy` preserves existing access; optional `shadow` compares shared `elliot` membership after verified Auth, without changing legacy decisions. Shared cutover is blocked pending Elliot-specific RLS/RPC review. See [CMS integration](shared-cms.md). |
| `CMS_MEDIA_DELETE_ENABLED` | Server-only, default off. Keep unset / `false` for Media inspection rollout. Only exact `true` enables the new guarded Media deletion action/UI, requiring separate approval. Inspection and existing Photos/maintenance actions are unaffected. See [Media inventory](photograph-storage.md#media-inventory). |
| `DEXTERY_MEDIA_ENABLED` | Server-only, default off. Exact `true` enables the shared library in Media and its authenticated proxy. |
| `DEXTERY_MEDIA_ORIGIN`, `DEXTERY_MEDIA_TOKEN` | Server-only, canonical HTTPS media API origin and bearer scoped to project `elliot`. Required when enabling the shared library. |
| `NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL` | HTTPS published-image base, including the project prefix, e.g. `https://images.dextery.dev/elliotmairet`. |
| `NEXT_PUBLIC_CLOUDFLARE_R2_MEDIA_URL` | Example/compatibility media base; present in the template but not currently read by application code. |
| `CLOUDFLARE_S3_API_ENDPOINT` | Server-only R2 HTTPS origin, without a path, query or embedded credentials. |
| `CLOUDFLARE_ACCESS_ID`, `CLOUDFLARE_SECRET_KEY` | Server-only R2 credentials for upload/publication and object maintenance. |
| `CLOUDFLARE_R2_BUCKET` | Published bucket; the example is `elliotmairet`. |
| `CLOUDFLARE_R2_STAGING_BUCKET` | Separate private staging bucket; the example is `elliotmairet-staging`. |

Public catalogue requests need the Supabase public configuration and
working image delivery, not R2 write credentials. Admin object operations require
the complete R2 server configuration. The two buckets must be different; never
expose staging through public delivery.

Without the public R2 image base, photograph URLs use Supabase Storage's
`elliotmairet` bucket. Do not switch delivery merely by editing an environment
variable: use the [storage verification gates](photograph-storage.md#delivery-cutover).
The image loader also retains production-specific legacy Supabase URL handling;
a different backend/image origin needs verification against
[`next.config.ts`](../next.config.ts) and
[`lib/photographs/image-loader.ts`](../lib/photographs/image-loader.ts).

Leave `OPENAI_API_KEY`, `PHOTOGRAPH_TEXT_WORKER_SECRET` and `CRON_SECRET` empty
for ordinary browsing development. They configure paid automatic-text work, not
basic startup. An OpenAI key alone does not configure the worker. See
[automatic-text configuration](photograph-text-generation.md#automatic-configuration-and-deployment)
before enabling it or diagnosing queued local edits.

Keep all privileged credentials server-side and out of Git, logs and
`NEXT_PUBLIC_*`. Normal admin operations use authenticated users and RLS, not a
service-role key. Configure the corresponding Vercel environment explicitly and
redeploy after rotating a public client key.

### Shared media library

The shared library appears in `/admin/media` above the existing storage
inventory. Enable it only against a shared media service configured for
`elliot` and its `/assets` contract. Each request to
`/api/admin/dextery-media/assets` and its subpaths verifies the existing Elliot
administrator session. Mutations require the same browser origin. The proxy
returns private, uncached responses and does not expose publishing or withdrawal.

Uploads go directly to the storage service in signed parts. To recover a paused
or interrupted upload after reload, find the incomplete record, choose **Resume**,
then reselect the same original. Processing runs on the shared media service.
Video preview uses native HLS where available and loads `hls.js` on demand
elsewhere. Preview links expire; refresh the open preview to request a new one.
Signed links are not persisted by this app.

The media service processes private images independently of the public photograph
catalogue. Existing photo releases still use `/admin/photos/upload`, including its
EXIF, palette, cache invalidation and provider-aware cleanup workflow. Vendored
SDK files in `lib/dextery-media` come from infrastructure's `video/client`; update
the three files together.

`npm run test:cms-browser` tests the library with local responses and simulated
storage. For decoded HLS playback in the same suite, set `CMS_TEST_HLS_FIXTURE`
to a local directory containing `master.m3u8` and its files.

## Schema and admin access

The target database must already have the schema in
[`supabase/migrations`](../supabase/migrations). Catalogue reads happen when
requests arrive. An unreachable or unmigrated catalogue can fail a request
even after a successful build. A frontend install
does not create or migrate that database.

For a new backend, have an authorized operator review/apply the migration chain
before running the app. Existing production migrations are immutable history:
do not replay, reset or alter a shared database as routine setup. See the
[text rollout guide](photograph-text-generation.md#migration-compatibility-and-rollout)
for additive-migration ordering and worker enablement gates.

Admin authorization uses Supabase Auth and `private.admin_users`. After explicit
authorization to provision an account, create its Auth user and allowlist it in
the target database:

```sql
insert into private.admin_users (user_id)
select id from auth.users where email = 'admin@example.com';
```

An Auth login alone is not an admin grant. Preserve server-side checks, RLS,
publication reservations and provider-aware cleanup.

## Run locally

```bash
npm run dev
```

Open <http://localhost:3000>; authorized administrators sign in at
`/admin/login`. For a production-mode local server, run `npm run build` followed
by `npm run start`; check the configured catalogue before browsing.

## Checks and rollout boundary

After installing dependencies, these application suites use offline fixtures:

```bash
npm run doctor
npm run check
npm test
npm run test:e2e
# Or all application gates:
npm run verify
```

`doctor` reads only local package/lockfile data, checks Node 22+, installed
dependency versions and Sharp's native runtime, and checks for Chromium and WebKit.
It never loads environment files, installs packages, contacts services
or checks production health. A missing browser is a warning there; browser suites
fail if it cannot launch.

`check` runs `check:features`, lint, `next typegen` and `tsc --noEmit --incremental false`.
Lint treats warnings as failures and includes type-aware checks for dropped
promises, promises in synchronous contexts and awaiting non-promises. Use
`npm run lint:fix` for ESLint's autofixes.

`npm test` runs `npm run test:unit`. Add offline Node tests as `*.test.mjs` in
`app`, `components`, `lib` or `scripts`; discovery runs each file once, including
layout and backfill, even when several focused aliases can run the same file.
Tests that need a database or another separately provisioned fixture stay outside
that naming convention. `npm run test:coverage` runs the same suite and prints
Node's native coverage for instrumented modules, excluding `*.test.mjs` files.
It has no CI threshold and does not report browser execution or code loaded
through anonymous VM fixtures.

`test:e2e` runs the colour, CMS and gallery fixtures, then the production-mode
history and sitemap tests against local data. `verify` combines `check`, `test`
and `test:e2e`. CI installs Chromium and WebKit before `test:e2e`. Install them
locally with `npx --no-install playwright install chromium webkit`.
The [live catalogue check](public-gallery.md#catalogue-cache) runs separately.

Run the SQL concurrency suite only in an empty, disposable PostgreSQL cluster
with `dblink` available, assertions enabled, and one private Unix socket
directory. The suite creates roles and tables and runs the snapshot and revision
tests before blocking readers behind concurrent palette replacements.

```bash
psql -X -v ON_ERROR_STOP=1 -f supabase/tests/photograph-catalogue-concurrency.sql
```

Individual suites:

```bash
npm run test:upload
npm run test:palette
npm run test:similarity
npm run test:images
npm run test:admin
npm run test:cms-browser
npm run test:gallery-freshness
npm run test:sitemap
npm run test:text
npm run test:layout
npm run test:palette:backfill
```

`npm run typecheck` is also available separately. [`checks.yml`](../.github/workflows/checks.yml)
runs on pushes and pull requests with Node 22 and no production credentials.

For the isolated colour-recovery browser checks:

```bash
npx --no-install playwright install chromium # Once, after npm ci
npm run test:colour-browser
```

The repository pins Playwright as a dev-only dependency. The finite runner starts
an ephemeral loopback fixture, waits at most 30 seconds for its mounted assertions,
fails on browser errors/unexpected runtime requests and closes browser/server in
`finally`. Only the fixture's HTML/JS/CSS paths are permitted; all other browser
network traffic is blocked. No Next server, environment files or production
requests are used. Actual selection/hero/gallery effects, palette decoder/cache
and matching code run against fictional data. Links and thumbnail images are adapters;
the fixture compiles public Tailwind utilities, with a system-font substitute for
the production Montserrat download. It checks normal/reduced motion, native
keyboard Retry/focus, touch selection, responsive columns and 200% text sizing.
Real photograph delivery, font metrics and screen-reader speech need separate checks.
For optional fixture screenshots,
set `COLOUR_TEST_SCREENSHOTS` to a local output directory.
`node scripts/test-colour-selection-browser.mjs` still serves the same fixture for
interactive inspection; stop it after use.

`test:gallery-browser` server-renders the actual gallery/image components and
compiles actual public CSS with 273 fictional photographs and differing
breakpoint orders. It reproduces the eager 273-request baseline, enforces
**<40 initial requests at 390×844**, checks all visible images load, compares every
slot before/after loading and against the eager layout, and exercises scroll/focus
access to deferred photographs and the disabled-JavaScript fallback. It also
checks 1440px layout. All image responses
are intercepted synthetic SVGs; unexpected/external requests are blocked.
The standalone fixture supplies Next's image generator with the actual
`next.config.ts` image options instead of bundler-injected options, a loopback
image-URL adapter and the real shared loading observer. Ref attachment/source
deferral is also unit-tested. It does not exercise App Router hydration,
real catalogue composition, delivery latency,
production font metrics or another browser engine.

`test:upload` exercises the actual POST route/session gate with synthetic DB/R2
adapters and real Sharp metadata: access denial, MIME/content mismatches,
reservations, signing/copy/commit failures and idempotent publication replay.
It is not live R2/RLS acceptance; palette analysis, delivery-source generation,
RPC internals and background AI execution have separate coverage.

`test:text:db` creates its own disposable, network-isolated Docker Postgres
fixture; see [its safeguards](photograph-text-generation.md#verification).
`test:palette:backfill:db` requires an explicitly isolated Docker endpoint; see
[`mmcq-backfill.md`](mmcq-backfill.md#offline-checks). Never point fixture SQL at
an existing database.

CI and `verify` omit `build` because it downloads a public Google font.
The real build remains a separate deployment gate. Green offline checks do not prove database reachability,
live permissions, successful deployment or authenticated upload acceptance.
Verify a visible Actions run after an authorized push. Deliberately testing a
failing remote assertion belongs on a separately approved disposable branch;
adding the workflow locally is not evidence that this remote check was exercised.
Production uploads, deletions, migrations, paid requests and deployments require
their own approval.

### Local verification checkpoint — 2026-12-12

The expanded aggregate initially exposed two existing assertions in
[`plan-colour-masonry.test.mjs`](../lib/photographs/plan-colour-masonry.test.mjs):
the mixed-ratio finish had a 2.74-column-width imbalance, and the three-column
monochrome fixture counted 11/22 muted contacts by row index.

The owner-approved follow-up keeps 6% gutters, colour scoring, connected-patch
rules and the 2.6-column-width finish limit. Each of the two repair sweeps now
samples up to 85 anchors with five nearby swaps and up to two relocations:
**1,190 proposals maximum**, within the existing 1,200-proposal budget. Mixed-ratio
finish spreads are **2.26 / 1.22** column widths for two/three columns, with zero
disconnected patches and the unchanged 3.5 patch-area limit.

The monochrome assertion now measures actual shared contact length from
`masonryGeometry`, matching the planner's scoring rather than row indexes.
Muted photographs account for **62.7% / 52.8%** of B&W–colour boundary length;
the strict-majority assertion remains. No layout check was skipped or excluded.

`npm run verify` passed: lint, route-type generation, TypeScript, **374 offline
tests** (including layout **25/25**, zero failures/skips), and all three Chromium
browser fixtures. The gallery fixture requested 18/273 images at 390×844
(12 visible) and 17/273 at 1440×844 (10 visible), with unchanged geometry and a
passing no-script fallback. No production build, installs, production operations
or commits were performed. These local fixtures do not establish production
performance or real-catalogue visual acceptance.
