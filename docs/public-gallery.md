# Public gallery, colour layout and image delivery

This guide describes the implementation in this repository. Dated release
evidence below is historical, not a fresh check of the deployed site.

## Rendering and colour selection

The homepage, `/gallery/[filename]`, `/api/gallery/palettes` and `/sitemap.xml`
render at request time. Filename, ID and individual palette lookups are fresh
and can be shared within a render. The biography and site title use the same
request-local caching rule.

Photograph pages compute colour matches in the browser after validating the palette JSON.
`PhotographColourSelection` owns the selected hex for one photograph, keyed by
photograph ID. The hero reset button and colour gallery share that state directly,
without window events. The image remains a server-rendered child. Fades are cancellable and colour
results reveal in 36-item batches with a 1000px observer threshold.
One grid distributes matches across two columns below 48rem and three above
that breakpoint. Each result reserves its aspect ratio while its image loads.
Swatches stay hidden and disabled until hydration. The palette keeps its height
throughout. CSS handles the swatch scale and opacity. Hover and exit fades
take 100ms, reveals take 300ms and reduced motion skips the colour exit delay.

When you switch colours, the browser waits for validation and matching before
requesting new thumbnails. If the top of the results is within the viewport or
its 300px margin, the browser starts loading new first-row images immediately.
The old grid can fade out while those images load. With reduced motion, the
grid changes immediately after matching. A later selection can interrupt a
switch. A download already in progress may finish, but it cannot replace the
newer results.

Individual photograph pages call `photograph_palette_snapshot(p_photograph_id)`.
This function and `photograph_catalogue_snapshot(include_palettes)` read all
visible OKLab ranks, or CIELAB ranks if there are no OKLab rows. Each call
returns a single JSON value under the caller's permissions. A gateway row
limit cannot split one palette across two database snapshots. The archive
and palette endpoint request colours. The sitemap and CMS omit them.

The server and rollout check validate palette ownership, rank order, hex
values, colour space, and coordinates. Matching supports up to five colours.
An invalid palette fails the read before it can enter the cache. Correct
the source data before rollout.

The homepage uses the same snapshot for its social image and gallery. The
combined cache retains only the fields needed for layout, image delivery,
accessible text and matching. Check the serialized entry against Next's 2 MiB
limit as the catalogue grows.

The public result region has restrained loading, failure and empty feedback.
**Try again** preserves the selected swatch and any usable previous grid; retained
results are explicitly identified as previous results until matching succeeds.
Pending Retry remains focused and `aria-disabled`, with repeated activation
suppressed; photographs and swatches stay usable. The single polite status region
is separate from the busy result grid.

Selecting a colour, including the current one, or resetting the filter checks
the server. A matching `304` lets the browser reuse its validated palette data.
The previous grid stays usable until validation finishes. A changed body must
pass shape checks. Results whose filename or image URL disappeared are removed
even if matching fails. **Try again** requests the full body. A superseded
response cannot replace a later selection. If a refresh removes the selected
colour, the gallery returns to the full palette.

The current analyser uses MMCQ64 with vibrancy/diversity scoring: up to five
supported, distinct sampled colours, separate population weights and selection
scores, and separate CIELAB/OKLab coordinates. Nonempty shorter palettes remain
valid for display and matching. See [`palette-extraction.md`](palette-extraction.md)
for the model, compatibility and historical rollout, and
[`mmcq-backfill.md`](mmcq-backfill.md) for the guarded original-file operator tool.

## Catalogue cache

PostgreSQL advances a private counter in the transaction that changes photographs,
palette analyses or colour rows. Row triggers queue one private marker per
transaction. A deferred trigger updates the counter and removes the marker at
commit, after the ordinary writes and cascades. The public client reads `photograph_catalogue_revision()`
from the primary on each catalogue request. The decimal string keeps the full
counter precision. Next caches the plain and combined projections separately
by format version and revision. The homepage also caches the two masonry
index plans by layout version and revision.

On a miss, `photograph_catalogue_snapshot_at` checks the revision and reads
the ordered rows in one statement. A mismatch retries once with a fresh
revision. A second mismatch uses the uncached atomic snapshot.
Database errors fail the read. A request already in progress can finish with
the previous complete snapshot. A later request cannot reach that old key,
even after a late fill or missed tag expiration.

`TRUNCATE` can replace a table's storage while a reader waits for a lock.
The snapshot functions reject the result if the storage changed under that
reader. Direct catalogue and detail palette reads retry once in a new
transaction. A second storage change fails the read.

For an authorized rollout:

1. Apply `20261226000000_photograph_catalogue_snapshot.sql`,
   `20261226000001_photograph_catalogue_revision.sql`, and
   `20261227182550_guard_photograph_snapshots.sql` in order. The archive,
   detail pages, sitemap, palette API, and admin photo screens need these functions.
2. Set `NEXT_PUBLIC_SUPABASE_URL` to the approved primary gateway and supply
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` or the legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   in the environment. Run `npm run check:catalogue`. The command reads both
   projections through the public role and compares direct and guarded results.
   It also compares one detail palette with the catalogue. For an empty
   archive it checks that an unknown ID returns an empty palette.
   It accepts `https://api.dextery.dev` or an HTTP fixture on `127.0.0.1`.
   It loads no environment files. Stop on failure. If the catalogue changed
   during the check, repeat it after writes settle.
   Keep the gateway and CDN from caching database reads or overriding route
   cache directives. The check cannot verify that every writer advances the revision.
3. Switch all serving instances together. Retire old prerendered responses.
   Verify the homepage, a known detail URL, sitemap and conditional palette
   request. Check that a later read excludes a withdrawn test photograph.
4. For rollback, set `PHOTOGRAPH_CATALOGUE_CACHE=off` on all instances and
   restart them. This bypasses the shared projections, layout cache and
   palette ETags. Keep all catalogue migrations installed.

Never reuse revision numbers with different data. After a restore, a change of
database or changes to RLS visibility, clear the catalogue and layout caches
or change both cache namespaces before restoring traffic. Use the uncached
mode until then. Already open documents and downloaded files remain on client
devices. Removing the catalogue entry does not revoke image delivery.

## Colour-neighbourhood archive

The homepage arranges the complete archive into recurring colour patches while
retaining uncropped two-column/mobile and three-column/desktop masonry.
[`plan-colour-masonry.ts`](../lib/photographs/plan-colour-masonry.ts) is a pure,
deterministic planner:

- Existing palette weights describe each photograph's colour character. Hex
  values, including legacy CIELAB rows, are converted into one OKLab space; layout
  planning performs no new analysis, original downloads, AI requests or schema writes.
- Similar palettes form connected patches with a target area of **3.5 squared
  column widths**, not a fixed photo count. Portraits consume more area than
  panoramas; an unusually tall photograph can exceed the target without cropping.
  Placement considers the whole patch bounding box.
- Near-monochrome images are distributed by occupied area, favouring muted colour
  contacts and compatible lightness. Neutral runs and recent hue repetition are
  discouraged; near-neutral hues carry less influence than saturated hues.
- [`masonry-geometry.ts`](../lib/photographs/masonry-geometry.ts) is shared by
  planning, scoring, rendering and tests. Gutters are `masonryGap × thumbnail
  width`, not fixed pixels. Missing/invalid aspect ratios reserve a square
  consistently; uploads still require valid dimensions.
- Two repair sweeps try swaps and relocations against the whole catalogue.
  Repairs cannot disconnect existing patches. The score strongly penalises a
  single-column tail beyond the natural height difference allowed for a portrait.
  Each sweep samples at most 85 anchors throughout the full gallery height,
  trying five nearby swaps and up to two relocations per anchor: at most **1,190**
  proposals, within the existing 1,200-proposal budget.
- Stable filename priorities, limited cluster lookahead and column preferences
  reduce sensitivity to input order. Additions/deletions can still rearrange
  photographs; preserving exact upload-to-upload placement would require a
  separately persisted curatorial plan.

Both breakpoint plans render on the server using one image/link tree and CSS
container-relative positions. Lengths share the column-width unit; plans share
palette clustering and lazy pair-cost calculations. Neither hydration nor image
loading replans the archive. Daily/on-demand revalidation refreshes composition.
Empty, all-neutral and missing-palette catalogues stay complete; palette-less
entries can join neutral placement rather than form an appended unorganised tail.

`masonryGap` is the single spacing control; this source sets it to **0.06** (6%
of thumbnail width). The historical release record below described 7% gutters.
The responsive `--gallery-gap` sets
the fixed name navigation's top/left offsets; cap-height trimming avoids extra
font-leading space where supported. `--gallery-frame-inset` is shared with
`ContentFrame`. Below `sm` (40rem), side padding equals the photo gap, and the
archive starts two gaps plus `1cap` from the top: one gap above the name and one
below. The calculation includes both outer gaps without a circular dependency.
The mobile footer also uses the gap for side/vertical padding, contact/biography
spacing and developer-credit margin without stacked inner padding; larger-screen
spacing retains its separate rules.

This layout affects only the homepage: stored `sort_order`, admin capture-date
ordering and photograph URLs do not change. Replacing `ColourPhotoGallery` with
the original `PhotoGallery` restores catalogue-order rendering. The separate
palette-model change affects matching, but preserves compatible palette JSON fields.

**Known limitation:** the single link tree follows desktop spatial order.
The independently composed mobile plan can move keyboard focus between visual
rows. Connectivity/area budgets are enforced, but perfectly complementary colour
boundaries are not guaranteed.

## Image delivery

Public photographs use responsive markup from Next.js `getImageProps`, with the
same pure custom loader used by admin `next/image` components. Only leading images
from both breakpoint plans load eagerly/high-priority (at most four). Other archive
thumbnails and colour matches hold their `src`/`srcset` until they are within
**300px** of the viewport. On a colour switch, detached
`Image` objects request the first row early using the same `sizes`, `srcset`
and fallback URL as the grid. Native lazy loading alone requested
54/273 images in the local Chromium fixture, so it did not meet the request budget.
On fresh visits without a URL fragment, the head script checks archive
thumbnail positions once when the document becomes `interactive`. WebKit
can still report the top of the page at that point on a deep reload. Reloads,
history traversal and fragment links leave discovery to the shared observer.
Even at the top of the archive, a reload needs the client bundle for deferred
thumbnails.
The script sets `srcset` before `src` for nearby images, so
they can load before React hydrates. It skips colour results. The client
ref leaves those sources in place and observes the remaining thumbnails
for scrolling, resizing and client navigation. Both checks use rendered
positions because the desktop and mobile layouts can differ. Browsers without
IntersectionObserver receive remaining sources on mount. Each deferred thumbnail also
has a single 640px, quality-74 `noscript` image with the same alt, dimensions,
classes and loading behaviour, avoiding a second responsive candidate list.
Leading and observed gallery images use that same 640px URL for plain `src`
so clients that ignore `srcset` avoid the default 5120px request. Responsive
clients still select from `srcset` using the original `sizes` expression.
A scripted browser still needs the client bundle for later thumbnails.

Gallery thumbnails omit the 64/96/128px icon candidates. Keep the 256–2048px
range **and** the 2560/3200/3840/5120px candidates: wide, high-density displays
can select above 2048px. This is local to `GalleryItem`; full photographs and
their click preloads share the original responsive settings. Do not trim global
Next image widths to change the archive.
The offline `test:gallery-browser` fixture enforces fewer than 40 initial requests
for 273 fictional photographs at 390×844 and compares its geometry against the
old eager policy, including the no-JavaScript layout. This is not a fresh
production measurement.
Detail sizing accounts for available width and the 80vh frame. Quality is
74 for thumbnails and 82 for full photographs.

The public layout preconnects to the configured image origin. An inline head
script implements the 300ms image fade using native load events, including cached
images and client navigation, without waiting for hydration. Hover palettes
stay hidden until the thumbnail loads, then share its figure's fade. Reduced-motion
visitors bypass the fade; photographs remain visible without JavaScript.
Links defer route data requests until navigation. On Back and Forward, the
router refreshes the restored destination, including earlier entries for
the same URL and changes to the query string. A colour grid that stays
mounted during restoration also revalidates its matches.
Fragment-only changes leave the page in place. Returning from the browser's
back-forward cache also revalidates the colour results. A restored document
may show its previous contents while the fresh request is in flight.

The shared layout keeps the fixed name link visible and usable outside the
fading content, including while the full photograph loads and on return.
Archive and similar-photo links preload the same responsive source as the
detail page. With regular motion, activation starts the preload and a
100ms fade to white. The page stays
white below the name until the displayed image decodes, then fades in over 300ms.
The image skips its separate load fade during this transition. A failed image
still reveals the page so navigation remains available. The return to the
archive uses the route view transition.

Reduced motion bypasses both fades and starts routing immediately. If the
route is still pending after 40ms, a detached image starts the preload.
A second selection within that interval replaces the first before it downloads.
After the request starts, clearing both image sources cancels the transfer
in Chromium. WebKit can still finish it. When the route commits, the detail
image can reuse an in-flight request.

An already open archive can contain a link to a photograph withdrawn since
the page loaded. In either motion setting, activating that link can request
the previously supplied image URL. The server still checks the current
catalogue and returns the not-found view for a withdrawn photograph.
`node scripts/test-gallery-freshness-browser.mjs` checks that distinction.

Social previews share the 1200px quality-82 hero candidate. The five reviewed
Meat Computer originals have versioned JPEG previews on this URL. See the
[release procedure](preview-release.md) and [oversized-original handling](photograph-storage.md#oversized-originals).

## Text and metadata

Public photograph pages are image-only. For both existing and newly uploaded
photographs, the HTML, Open Graph and Twitter titles use
`<photographDisplayTitle> | Elliot Mairet` once. The `ImageObject` name uses
the same trimmed CMS title without the suffix. Blank or missing titles fall
back to a readable filename without its extension, then the photograph year.
The site uses the capture year first. If the date is missing, it accepts a
year from 1800 to 2099 or a valid `YYYYMMDD` date at the start of the
filename, followed by a space, hyphen, underscore or period. Without a
year, the fallback label is "Photograph".

The exact filename determines the canonical path. Next.js 16.4.6 passes the
encoded segment to the page and the original filename to `generateMetadata`.
Only the page decodes the segment. For example, `blue%20sky.jpg` and
`blue sky.jpg` have separate pages. The image sitemap and
`ImageObject.contentUrl` reference the original, not the social rendition.

In **Admin → Photos**, write a distinct title without the photographer suffix,
a factual description and a visual alternative. Confirm identities and places
before naming them. Review new uploads for missing text and repeated titles.
With automatic alt enabled, **even a title-only edit** with a nonempty description
can queue paid generation and replace the current alt. Save title and description
together and review the result. The previous alt may remain public while pending.
The description supplies page and social descriptions and the default structured
caption. Custom and hidden modes affect caption metadata only; no visible
caption is rendered.

Stored alt text and titles also supply gallery/colour-match image descriptions;
palette JSON includes an optional `alt` field. Text editing, protected manual
fields and automatic generation are documented in
[`photograph-text-generation.md`](photograph-text-generation.md).

`site_content.footer_text` is the single source for the visible homepage
biography, meta description, Open Graph/Twitter descriptions and WebSite
structured data. Metadata collapses whitespace without truncating/changing the
wording; the visible footer preserves line breaks. A blank footer produces a
blank description. If content cannot load, the default biography supplies both
visible and metadata text. Site title remains separately editable under
**Admin → Site content**; there is no separate search-description field.

The legacy `seo_description` column remains untouched for rollback, but the app
neither reads nor writes it, including submissions from older forms. No migration
or manual copy is required. The layout, homepage metadata, and structured
data share one read per server render. After a save, the next request reads
the new biography and title. An earlier request can finish with the old
text without affecting later requests.

Server-rendered `data-nosnippet` excludes the homepage photo-grid descriptions,
contact links and developer credit from Google snippets. The biography remains
eligible; descriptive alt text, photo links and individual pages are unchanged.
Edit **Footer text** for both the biography and homepage description; contact and
credit markup are separate. After an approved deployment/footer edit, verify HTML
and use Search Console URL Inspection to request homepage indexing if authorized.
Google can rewrite snippets, and recrawl timing/exact wording are not guaranteed.

Public pages allow large image previews, and structured-data serialization
escapes HTML delimiters. The sitemap keeps each photograph's own `updated_at`.
Its homepage `lastmod` is the latest valid timestamp across the public catalogue
and the `site_content` singleton. Removing the newest photograph can move this
maximum backwards; neither build time nor capture dates represent edits.

Photograph saves, applied automatic text, publication and withdrawal expire
catalogue tags and explicitly revalidate `/sitemap.xml`. Site content saves
also revalidate that path. Each XML request checks the
catalogue revision and reads the site timestamp directly. Next sets `max-age=0,
must-revalidate` on this dynamic metadata route. `npm run test:sitemap` exercises
the production routes against a loopback database fixture.

## Embedded portfolio navigation

When embedded in the project browser at `dextery.dev`, public links report
destinations to the parent portfolio for top-level navigation. Standalone and
admin navigation are unchanged. The bridge accepts the configured local
portfolio-development origins as well. Preserve its parent-origin/referrer
validation in
[`preview-navigation-bridge.tsx`](../app/%28public%29/preview-navigation-bridge.tsx).

## Verification

Run `npm run test:colour-browser` and `npm run test:colour-browser -- --webkit`
to check hydration, keyboard navigation, reduced motion and pending thumbnail
geometry in both engines.
Run `npm run test:gallery-browser` and `npm run test:gallery-browser -- --webkit`
to check thumbnail requests before hydration and after a deep reload.
Run `node scripts/test-gallery-freshness-browser.mjs` with Chromium and WebKit
installed for production-mode checks of rapid selections, history and conditional requests.

In an empty disposable PostgreSQL cluster, run
`psql -X -f supabase/tests/photograph-catalogue-revision.sql`. It includes the
snapshot fixture, creates roles and tables, and checks grants, RLS, ordering
beyond 1,000 rows, revision changes, cascades and rollback. Never run it against
a site database.

Run `node .agents/skills/catalogue-snapshot/check.mjs` for the bounded model,
real query projections and cache controls. Run `npm run test:sitemap` for
production HTTP races, lost invalidation, conditional GET and cache-off reads.

Compare production builds with the same catalogue and fresh data caches. Record
the uncompressed homepage response bytes, last gallery link offset and initial
image requests before scrolling. At 273 photographs the local target is under
1,800,000 bytes. Recheck as the catalogue grows. Compare all homepage links and
sitemap image entries with the canonical and original in each photo's initial
HTML. Verify social metadata, hero and thumbnail alt, colour matches, caption
policy and `max-image-preview:large`. Check both 390×844 at 3× and 1440×900 at
2× after fonts and images settle, plus the 640px and 768px boundaries.

With a production build running locally, `node scripts/test-photo-transition-browser.mjs [port]`
(default 3000) holds back detail images in Chromium to check the archive and
similar-photo transitions on mobile and desktop.

Use `test:layout`, `test:similarity`, `test:palette`, `test:images`, lint and a
catalogue-connected build for changes to these boundaries. The isolated
`node scripts/test-colour-selection-browser.mjs` fixture serves mounted React
with synthetic catalogue/matching adapters on loopback. Open its printed URL
for scheduling, reset and navigation assertions; it uses no Next server,
environment files or production requests.

Historical release validation on **2026-11-05** used the actual backfilled
**271-photo** catalogue: both plans retained every photo once, with 37 patches
and zero disconnected blobs. Build, lint, layout **24/24**, palette **20/20**,
similarity **15/15**, upload **45/45**, images **32/32** and backfill safeguards
**8/8** passed. Local production-browser checks at 390px and 1440px confirmed
two/three columns, 7% gutters, one photo tree, no overlaps/horizontal overflow
and reserved geometry through the archive bottom. These are correctness checks
for that dataset/runtime, not general performance measurements or a current
catalogue count. The owner approved commit/push to `main` through the existing
Vercel integration; that historical approval is not permission for future releases.
The layout release preserved upload limits/analyser/cache epoch and performed
no database or media writes.
