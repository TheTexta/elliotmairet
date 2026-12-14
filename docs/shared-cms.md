# Shared CMS integration

## Scope and client boundary

Elliot retains its own `/admin` and tailored photographic tools. The shared,
vendored files under `lib/shared-cms/` supply Workspace navigation, Red Hat Text /
Display fonts, appearance selection, actions, feedback, upload transfer
presentation and the `ImageGallery` and `GalleryFilters` components. These
are pinned copies of the shared 1.4.0 release. Elliot owns the archive URL,
capture ordering, reveal batches, selection and CSV export.

`admin.css` bridges existing shadcn controls to the shared canvas/ink variables.
Explicit Light/Dark and System appearance also cover Radix confirmations outside
the workspace DOM through admin-only selectors. Red Hat fonts are local assets;
no Google font request is introduced for the CMS. The public Montserrat font,
gallery, metadata output, image motion and delivery implementation remain intact.
The browser preference key is shared across CMS workspaces on the same origin;
it is a local appearance preference, not an account setting.

### Infrastructure component presentation

The Infrastructure Figma workspace (`QccgILPVCw0Uofge2n2i3e`, nodes `117:645`,
`133:1005`, `133:1129` and `117:708`) is the shared presentation reference.
The shared masthead owns its full-width rule, ticks, 16px text inset and responsive
32/60px navigation. Host pages use the shared `--cms-gutter` (48px desktop / 20px
mobile / 16px compact). The active tab labels Photos, Upload, Site content and
Tools; their headings remain accessible to screen readers. Sign-in and detail
views have their own visible titles. The archive hover frame glides for 250ms
and fades for 120ms unless reduced motion is enabled.
With measurement and scroll timelines available, the masthead stays fixed on
desktop and scrolls away on mobile until you return to the top or focus its
controls with the keyboard. The footer appears at the end of the page or on
keyboard focus and opens Dexter Young's portfolio in a new tab.
The short **Tools** header label keeps all four links on one mobile navigation row;
it still opens the existing Advanced tools page.

Open **Account** for View site, Appearance and Sign out. The existing guarded
sign-out form remains the account slot; anonymous View site and active-upload
navigation/sign-out restrictions are unchanged. Shared `cms-link` styles the
sign-out text without introducing a second account menu or another auth path.

## Everyday photographic work

- The contact sheet keeps natural proportions, capture-date descending order,
  undated-last order, stable reserved slots and 48-preview reveal batches. No
  full-image requests, palette reads or editor prefetches are added.
- **Capture date missing** is a URL-backed filter and survives safe editor return
  URLs, alongside existing search and missing-text filters.
- **Select photographs** explicitly changes thumbnails into keyboard-operable,
  pressed-state selection buttons. Normal thumbnails remain editor links.
  **Select all matching** includes the whole current search, not only loaded
  previews. Changing search/filter clears selection; finishing selection clears
  it too. Selection is temporary and is not persisted as a collection.
- **Export metadata review sheet** downloads selected IDs, filenames, capture
  dates, title, description, alt text and missing-field prompts as UTF-8 CSV.
  Quotes/newlines are escaped and formula-like cells receive a quote prefix.
  No privileged storage paths are exported. This is preparation only: there is
  no CSV import, bulk persistence or claim that edits were saved. Open each
  selected editor to save through existing optimistic revisions.
- Generated text carries a review reminder; field ownership and protected manual
  edits remain unchanged. Automatic or unknown alt settings keep manual alt
  locked. Existing private-suggestion review, exact batch previews, budget and
  unknown-charge recovery remain in **Advanced tools**.
- A palette with no data is described as unavailable, not falsely pending.
  Real palette colours retain their colour, with square swatches and accessible
  colour labels.

Catalogue presence still means public availability. Upload completion publishes;
there is no new draft/hidden state. Editing text updates public metadata, not
originals or URLs. Deletion consequences and provider-aware tracked cleanup,
upload reservations/replay/checksums, filtering/scroll/focus restoration and
unfinished-work navigation guards remain in force. Selection adds no bulk delete.

## Access comparison: no shared cutover yet

`CMS_ACCESS_MODE` is server-only:

| Value | Effect |
| --- | --- |
| unset / `legacy` | Verified Auth user plus existing `is_admin` RPC; no shared lookup. |
| `shadow` | After `auth.getUser()` verifies the user and the legacy RPC returns without error (including denial), call `projectAccess("elliot", "shadow", legacy, lookup)` using the same authenticated user's `cms_has_access({ p_project: "elliot" })` RPC. Legacy decision remains authoritative. |
| `shared` / other values | Fail closed with a cutover-not-enabled error. Login signs out on failed authorization. |

Shadow comparisons log only `CMS membership`, `elliot`, and `mismatch` or
`unavailable`, never user IDs, tokens, raw RPC errors or credentials. An absent
shared RPC cannot grant access or displace a verified legacy grant in shadow
mode. Anonymous requests never call membership RPCs. Login uses the same verified
session gate as privileged pages/actions.

**Why shared mode is blocked:** Elliot's RLS, database functions and publication /
cleanup authorization still depend on `private.admin_users`. Granting app access
from shared membership alone would not safely migrate those database boundaries.
This integration adds no SQL and does not provision users or memberships. A
separately reviewed Elliot-specific additive migration must assess every policy,
RPC, grant, cleanup and upload path, test project/role isolation, preserve rollout
compatibility and define rollback before shared enforcement is enabled. Shared
Auth identity must never grant another site's administration implicitly.

The optional `dextery-infrastructure/operations/adapters/elliot.cutover.proposed.sql`
would change the implementation of `is_admin()` in **both** supported modes.
It has not been installed. A later database switch requires its own compensating
rollback with current membership parity; changing the app mode cannot restore
the prior RLS authority. Service-role backfill privileges are separate.

## Offline verification

```sh
npm run lint
npx --no-install next typegen
npx --no-install tsc --noEmit --incremental false
npm run test:admin
npm run test:upload
npm run test:text
npm run test:images
npm run test:cms-browser
```

The finite browser fixture builds the actual shared/admin React components,
Radix controls and CSS with local Red Hat fonts, synthetic records and mocked
Next adapters, privileged actions, image content and date extraction. The actual
upload controller runs with an in-memory transport. Only loopback fixture
resources/fonts are permitted; other requests are blocked before dispatch.
Browser/server cleanup runs in `finally`. No `.env` file is loaded. Optional
`CMS_TEST_SCREENSHOTS` writes screenshots to an explicitly chosen local directory.

The fixture covers Account disclosure before appearance/sign-out access,
320/768/1440px, selection/export/filter reset, dirty-navigation
denial and failed-save retention, dark portalled confirmations, upload locks,
login errors, System appearance and 320px/200% text. These are component-level
checks, not real sign-in, RLS, persistence, upload or WCAG certification.

A local `npm run build -- --webpack` passed with the Supabase URL pointed at
an empty loopback catalogue. The normal build reads the configured Supabase
catalogue. No real environment, shared membership RPC,
database migration, paid generation, object operation, staging, commit, push or
deployment is implied by passing these checks.

### Local evidence — 2026-12-12

Lint, Next route type generation and TypeScript pass. Admin/access **97**, upload
**52**, text **97** and image/cache **32** tests pass. The mounted browser fixture
passes at all three widths plus 200% text and System theme changes, with zero
browser errors and zero external/unexpected requests. Keyboard selection,
Cancel-first modal focus and focus return are included. Screenshots were reviewed
from the approved temporary fixture directory, not published as site assets.
The one source-detector run reported only the vendored **CMS Text** / **CMS
Display** font aliases; their Red Hat mapping is documented in `DESIGN.md`.
