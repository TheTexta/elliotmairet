# Elliot Mairet

Photography portfolio and archive for [Elliot Mairet](https://elliotmairet.com).
The public site combines an uncropped, colour-composed gallery, photograph pages
and browser-side colour matching. Authorized admins upload/manage photographs,
edit site content and review text suggestions through `/admin`.

## Requirements

- Node.js **22+** and npm; use the committed lockfile.
- A reachable Supabase Postgres/Auth backend with the schema in
  [`supabase/migrations`](supabase/migrations). Catalogue requests read the
  configured backend. This repository does not provision one.
- Working image delivery. Admin object operations additionally require separate
  private-staging/published R2 buckets and server-only credentials.

## Local development

```bash
npm ci
cp .env.example .env.local
```

Before starting, edit `.env.local` for the approved target:

- Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
  (legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` is accepted).
- Set `NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL` for that catalogue. Without it,
  photographs use legacy Supabase Storage; verify objects before any cutover.
- Configure `CLOUDFLARE_*` server credentials/buckets only for authorized R2 work.
  Leave OpenAI/worker/cron secrets empty for ordinary browsing development.
- Leave `ELLIOT_PREVIEW_WRITES` off unless publication of versioned 1200px
  JPEGs is separately approved. Cleanup and Media inventory include these
  previews independently of the switch. See the
  [controlled Meat Computer release](docs/preview-release.md). The operator
  tool is separate from the upload switch and has no catalogue-wide mode.

**The example delivery origins and default Supabase URL point to shared services.**
Local admin actions are not isolated. Keep privileged keys out of Git and
`NEXT_PUBLIC_*`; migrations, uploads, deletion and paid generation are not setup
checks. See [configuration and admin provisioning](docs/development.md).

```bash
npm run dev
```

Open <http://localhost:3000>; existing allowlisted admins use `/admin/login`.
For production mode, run `npm run build` then `npm run start`. Verify the
catalogue at request time. A successful build cannot confirm database access.

## Architecture

- Next.js 16.4.6 App Router, React, TypeScript and Tailwind CSS v4; Sharp image
  analysis stays server-side. Public/admin route groups separate their layouts.
- Supabase owns metadata and per-user admin authorization. A catalogue row means
  public availability; filename-based URLs and storage paths remain stable.
  The archive, sitemap and CMS read an ordered catalogue in one SQL statement.
  Apply the [snapshot](supabase/migrations/20261226000000_photograph_catalogue_snapshot.sql),
  [revision](supabase/migrations/20261226000001_photograph_catalogue_revision.sql), and
  [storage guard and detail palette](supabase/migrations/20261227182550_guard_photograph_snapshots.sql)
  migrations in order before enabling the new reader on an authorized target.
  Run `npm run check:catalogue` against the approved primary gateway before rollout.
  This read-only check uses the public role and requires explicit environment variables.
  Admin components share verification within one server render. Actions and
  route handlers still verify access independently.
- R2 uploads reserve private staging, validate/copy, then commit publication;
  recoverable, provider-aware cleanup handles partial failures.
- Public pages, sitemap XML and palette JSON render on request. A fresh
  database revision selects cached catalogue data and masonry plans.
  `PHOTOGRAPH_CATALOGUE_CACHE=off` uses the uncached atomic snapshot.
  See [rollout and rollback](docs/public-gallery.md#catalogue-cache).
  `npm run test:sitemap` checks races and caching in a local production fixture.
  One server-rendered image tree serves both colour-masonry breakpoint plans.
  Only leading thumbnails from the two breakpoint plans load eagerly; the rest
  wait until within 300px of the viewport. The head script checks fresh archive
  visits without a fragment after parsing. Reloads, history traversal and
  fragment links use the shared observer so the browser can restore scroll. Gallery
  thumbnails use 256–5120px responsive candidates, a 640px plain `src` and
  the same single fallback for deferred images without JavaScript.
  Colour-masonry repairs retain 6% gutters and existing colour rules, sampling
  up to 85 anchors per sweep with five nearby swaps within the existing work budget.
  With reduced motion, routing starts immediately. If the route is still
  pending after 40ms, the gallery preloads the latest selection. With regular
  motion, the detail view fades in after the exit and image decode. The fixed
  name link stays visible throughout.
- Photograph pages are image-only. Their search and social titles use the CMS
  photograph title followed by ` | Elliot Mairet`, with a readable filename
  fallback. The homepage title is separately editable; the footer biography
  supplies its description. The biography and title share one read per server
  render. If the saved content is unavailable, the public site
  uses the default biography. An initial read failure keeps the editor closed. If a refresh
  fails, the open editor keeps both draft fields and their saved baseline.
  On recovery, an idle editor with no unsaved changes adopts the latest content.
  See [metadata and editing](docs/public-gallery.md#text-and-metadata).
  Similar-colour results appear in batches of 36 when `IntersectionObserver` is
  available; otherwise all matches are shown. One result grid follows the
  viewport and reserves each known image ratio during resizing. Swatches
  appear once interactive. Every selection revalidates the palette catalogue.
  After validation and matching, the browser can start loading new first-row
  thumbnails near the viewport while the previous results fade out.
  Reduced motion skips the exit and reveal animations. Back and Forward
  refresh the restored page and its colour matches, including earlier entries
  for the same URL and query changes. Fragment changes alone keep the current page.
- Admin uses the vendored shared CMS workspace, local Red Hat fonts,
  ruled section headings, square-edged monochrome controls and System / Light /
  Dark appearance under **Account**, alongside View site and Sign out. The active
  tab labels each main view. A single hover outline glides for 250ms
  above the photos; selected photos retain their marks. The footer links to
  Dexter Young's portfolio. Public
  typography, layout and styles are unchanged.
- Admin copy keeps sign-in, catalogue and editing guidance brief. Media states its
  inspection/deletion policy once; file details, usage, safety checks and removal
  consequences remain available. Shared CMS sources and public copy are unchanged.
- Photograph, site-content and private-draft saves reserve their pending labels
  and guard duplicate submissions, including pending rerenders and the interval
  between response settlement and the pending render's completion. Failed saves retain
  local text; private-draft confirmation survives its version refresh. Inventory,
  progress and removal actions reserve their labels too. Native removal/upload
  labels retain persistent icons and recovery-specific wording; upload progress
  still enters normal page flow. Loading labels identify only the active save or
  progress check; sibling live replacement, paid retry and setting changes retain
  aggregate locks without mislabelling those actions. A saved draft confirmation
  stays visible alongside any unrelated review-task error. Media filters use bound shared fields,
  and simple text-review choices use shared checkboxes without changing alt-text
  ownership or batch approval invalidation.
- Active saves, removals, uploads and batch writes block in-app navigation.
  **Check progress** allows confirmed navigation while another read is pending.
  Replacing or clearing a selected upload clears its optional text. Draft review
  keeps edits when status is unavailable and disables writes until it recovers.
  Recovering an approval clears the previous selection and remembers the recovered
  token in the current browser tab.
- The shared CMS contact sheet preserves uncropped previews, capture-date order and stable lazy
  slots. Explicit selection can include every search match and export a
  spreadsheet-safe metadata preparation CSV; this does not import or save changes.
  A missing-capture-date filter helps organise undated work.
- Optional server-only `CMS_ACCESS_MODE=shadow` compares verified-user membership
  for the constant `elliot` project while legacy admin/RLS remains authoritative.
  Shared cutover is deliberately blocked; see [CMS integration](docs/shared-cms.md).
- The photo editor shows catalogue visibility and actual public uses (archive,
  photograph page, sitemap and palette-based colour matching). Removal reviews
  those consequences and tracked file cleanup; it does not introduce draft states,
  collection memberships or original-image replacement.
- **Media** (`/admin/media`) reconciles editor-owned R2 originals, private staging,
  generated delivery sources and legacy Supabase files. Search and inspect file
  manifests, catalogue usage and tracked cleanup. Permanent removal is R2-only and
  requires explicit confirmation, a complete fresh inventory, verified ownership,
  no catalogue reference or active upload reservation, and the existing
  provider-aware cleanup guard.
  **Media deletion is disabled by default:** keep the server-only
  `CMS_MEDIA_DELETE_ENABLED` unset or `false` for the inspection rollout. The UI
  remains fully inspectable, and direct removal actions also refuse deletion.
  Only exact `true` can enable deletion, requiring separate approval; no
  activation is included in this change. Existing Photos/maintenance actions are separate.
  Media's R2 path binds the review to its account/bucket, conditionally removes
  only reviewed files by ETag and verifies absence before resolving cleanup.
  Legacy Supabase files are inspect-only: Media has no safe version-bound
  deletion/absence verification for that provider. Unknown files also remain
  inspect-only; catalogue withdrawal and queue maintenance
  stay separate. See [Media safety and rollout](docs/photograph-storage.md#media-inventory).
- **Shared library** in Media is off by default. With `DEXTERY_MEDIA_ENABLED=true`
  and an Elliot-scoped server credential, administrators can upload private videos
  and images, resume incomplete transfers, search the library, and preview processed
  files (including HLS video). Public photograph uploads still use the existing
  Photos workflow. See [shared media setup](docs/development.md#shared-media-library).

## Checks and documentation

`npm run check:features` validates the [feature map](verification/features.json),
CMS hashes and browser imports. Update `verification/check.mjs` and
`verification/imports.mjs` together from the infrastructure toolkit.

```bash
npm run doctor        # Read-only local Node/dependency/native-runtime diagnostics
npm run check         # Feature checks + lint + Next route types + TypeScript
npm run lint:fix      # Apply ESLint autofixes
npm test             # Discover and run offline Node tests (also npm run test:unit)
npm run test:coverage # Run the same Node tests with a local coverage report
npm run test:e2e      # Offline colour, CMS, gallery, history and sitemap fixtures
npm run verify        # check + test + test:e2e; same gates as CI
```

[Offline checks](.github/workflows/checks.yml) runs on pushes and pull requests.
Pull requests to `main` require `checks`, `Vercel`, `Repair policy` and
`Repair release`.
A newer PR update cancels the superseded PR run without cancelling push checks.

If a push run is missing, GMK Reviews can dispatch the workflow on `main` with
the full 40-character commit SHA as `revision`. In `Recovery checks`, confirm
that the `Checked out recovery revision` log matches the missed commit. GitHub
associates the dispatch with `main`; use the checkout log to identify the
revision that actually ran the offline checks.

Install both Playwright browsers once with `npx --no-install playwright install chromium webkit`.
The fixtures use synthetic data, block unexpected
requests and do not load environment files. The gallery fixture compares all
273 reserved slots with the former eager policy and enforces fewer than 40
initial thumbnail requests at 390×844, including a no-JavaScript fallback check.
It is not a live-catalogue measurement.
Set `CMS_TEST_SCREENSHOTS` to an external directory to retain CMS workflow
captures and measured idle/pending rectangles at 320, 390, 768 and 1440px.
See the [development guide](docs/development.md#checks-and-rollout-boundary)
for individual suites and isolated database tests.

The standard `build` downloads the public Google font. It is excluded from
`verify` and CI; never run a production-reading build as an offline check.
Operational scripts, live acceptance and deployments require separate approval.

- [Gallery, colour layout, image delivery and metadata](docs/public-gallery.md)
- [Storage, publication, cleanup and delivery cutover](docs/photograph-storage.md)
  (including [repairing a timed-out preview](docs/photograph-storage.md#repair-a-preview-timeout))
- [Admin workflow and release records](docs/admin-usability-plan.md#current-workflow)
- [Text generation, budgets and recovery](docs/photograph-text-generation.md)
- [Palette model](docs/palette-extraction.md) and [guarded backfill](docs/mmcq-backfill.md)
- [UI components](components/ui/README.md), [design system](DESIGN.md) and [product context](PRODUCT.md)
- [Dependency maintenance](docs/dependency-updates.md) and [backend DNS runbook](docs/backend-dns.md)
