# Photograph storage and publication

Supabase stores catalogue metadata, palettes, Auth and admin permissions.
New image objects use private R2 staging and a separate published bucket.
Presence in `public.photographs` is publication; there is no separate published
flag. Preserve filenames, `storage_path`, checksums and provider-aware cleanup.
This guide describes code/contracts, not a fresh inventory of deployed objects.

## Upload and publication

The browser uploads JPEG, PNG or WebP to a presigned key in the private
`elliotmairet-staging` bucket. The server validates the staged image, prepares
palette/delivery metadata, copies to published `elliotmairet`, then commits the
catalogue row. Encoded uploads are limited to **512 MiB** and decoded images to
**120 million pixels**. Staging must never be bound to public delivery.

[`app/api/admin/photos/route.ts`](../app/api/admin/photos/route.ts) retains auth,
HTTP responses, cache invalidation and non-blocking automatic-text scheduling.
The phase decoder and prepare/publish orchestration live in
[`publication.ts`](../lib/photographs/publication.ts), using the authenticated
Supabase client and concrete R2 adapters. New metadata is decoded after replay
detection and image inspection, preserving retry identity and EXIF date fallback.
Reservation/copy/commit/cleanup order and separate CIELAB/OKLab payloads are
covered through the actual route by `test:upload`.

### Capture dates and recovery

The dedicated `/admin/photos/upload` workspace shows a local preview, filename,
size and status through preparation, transfer and processing. Capture date comes
from valid EXIF capture/creation metadata, then the `YYYYMMDD-` filename convention,
then browser-local file modification date. Browsers do not expose filesystem
creation time. The form identifies the source and preserves manual edits while
metadata loads.

Active requests lock shared navigation/sign-out; prepared files warn before
leaving, and reload/close uses the native browser warning where supported.
Confirmed success offers return to the gallery or another upload. Failure retains
the selected file/details and permits leaving the workspace. Prepare/transfer
failures can restart; **Retry publication** reuses the original paths and locked
metadata so a lost response does not create another photograph. **Choose another
photo** clears that attempt, not its tracked cleanup obligations.

### Cleanup

Failed/abandoned work remains represented in `private.storage_cleanup_jobs`.
Jobs record the provider: pre-R2 jobs still clean Supabase Storage, while new jobs
target R2. In **Photos → Photo tools**, file maintenance exposes status and paths.
Do not bypass it with untracked object deletion.

Uploads reserve a staged key while publishing. An unfinished reservation remains
visible for roughly two hours; after that waiting period an admin can use
**Remove unused file**. The action checks the database again and refuses objects
belonging to a published photograph. Deletion can also leave pending cleanup if
published-object removal fails. The same job covers originals and any generated
delivery source, including partial failures.

### Media inventory

`/admin/media` adds a searchable file/usage inspector to the existing monochrome
CMS workspace. It lists the configured R2 published and private-staging buckets
and recursively lists the legacy `elliotmairet` Supabase bucket, including
unregistered R2 files as **Needs inspection** and legacy files as inspect-only.
It does not scan repository assets
or external embeds, create new cleanup reservations or publish/withdraw media.
Private staging stays private: the inspector displays metadata and paths, not
public preview URLs or signed capabilities.

**Inspection rollout / default-off deletion:** the server-only
`CMS_MEDIA_DELETE_ENABLED` switch gates only the new Media permanent-removal
action and its controls. Unset, `false`, empty or malformed values keep deletion
disabled; only the exact literal `true` enables it. The inspection rollout must
leave it unset / `false`. This local change does not activate deletion or
configure production; future enablement requires separate approval and live
conditional-delete/absence acceptance.

The Media page always reads and displays its complete authorized inventory,
including search, manifests, file metadata, usage, reservations and separate
Photos/maintenance links. The default-off UI explains **Media is inspection-only**
and omits removal controls even for verified-unused R2 records. Only a server
boolean is passed to the client, never a `NEXT_PUBLIC_*` configuration flag.
The removal action independently reads the switch after admin authorization
and before inventory/cleanup calls; forged enablement fields or a stale enabled
page cannot override the server switch. Disabled requests perform no cleanup
RPC, object deletion or resolution. This is not a global read-only mode:
pre-existing Photos withdrawal and File maintenance actions remain unchanged
and separately available. No database migration or RLS behavior is changed.

The admin-only, read-only `admin_media_registry()` snapshot returns **all**
catalogue references and cleanup reservations, including published-path
reservations omitted by the old maintenance listing, with their actual provider.
It is uncached and one JSON snapshot avoids PostgREST's table-row cap. Physical
store listings exhaust continuation tokens/pages; bounds are 10,000 objects per
store, 100 R2 pages, 256 legacy directories and 20,000 registry records. A failed,
malformed or bounded/truncated read disables **all** Media removal and labels the
available records partial. Counts are media records, not necessarily file counts.

Every catalogue reference protects its original, deterministic R2 delivery source,
legacy copies at the same path and same-photograph staging reservations. Catalogue
presence also protects media used by the catalogue-bound automatic-text jobs.
Any related future upload safety window blocks removal. An R2 original is eligible
only with an existing provider-matched cleanup reservation and verified ownership;
canonical upload IDs must match the reservation's photograph ID. Unattached
derivatives and files without ownership/cleanup evidence remain inspect-only.
Missing R2 objects retain their reservation for cleanup resolution only after
verified absence; missing legacy Supabase records remain inspect-only.

**Legacy Supabase files are inspect-only in Media**, including owned files with
expired cleanup reservations, unregistered files and reservations whose objects
are no longer listed. Supabase's established removal path has no version
precondition or absence verification, so it does not meet Media's verified-unused
deletion contract. No removal fingerprint or control is issued for legacy files.
The Media action also rejects them independently of the UI status/fingerprint,
including stale or forged requests, before any cleanup RPC or object operation.
Catalogue usage and links to the established Photos/maintenance workflows remain
available. This does not change their authorization, RLS or cleanup behavior.

Opening a record shows exact paths, store, bytes, modified/version metadata, usage
and cleanup window. When separately enabled, **Permanently remove** opens the existing accessible
confirmation dialog, including the original, previews and delivery-source scope and the
irreversible warning. Cancel dispatches nothing. The server reauthorizes the
admin, rereads inventory/usage and compares a manifest fingerprint (including the
reservation, file versions and an opaque R2 account-endpoint/bucket/store scope);
stale or incomplete evidence refuses removal. An account or bucket switch
invalidates even an empty review with otherwise identical paths and ETags.
It then uses the existing `begin_storage_cleanup_job` guard. The atomic registry
migration conservatively extends that same RPC to
recheck same-photograph catalogue use, deterministic delivery-source references
and related upload windows, keeping its provider-returning contract. The returned
provider must match the newly inspected provider.

**Reviewed R2 removal** is a separate server-only helper, not a manifest/mode
parameter on the callable maintenance action. The Media action still accepts
only the record ID, fingerprint, previous action state and explicit confirmation;
client-supplied manifests (including extra form fields/arguments) cannot set its
paths, provider, ETags or target. Only its fresh server-derived item reaches
cleanup. Failure never falls back to the broader maintenance helper.

The helper constructs a client pinned to the reviewed account endpoint and
bucket instead of reusing a possibly differently configured cached client.
Before any delete it HEAD-checks the whole expected key set: staged original
only, or published original plus its deterministic delivery-source key and
reviewed versioned previews. For JPEGs, an exact path-hash prefix LIST checks
for unexpected versions and tiers before and after deletion. Truncated or
unrecognized listings fail closed. Reviewed
files must still match their exact ETag, byte length and modification time;
keys absent at review must still be absent. Unexpected new/missing/changed files
block removal. Each reviewed present file is checked again immediately before
its `DeleteObject` request, which includes the exact reviewed **IfMatch ETag**.
Only those reviewed keys receive DELETE, previews and delivery source before original.
An empty review issues no DELETE. Before resolving the reservation, all expected
published keys (or the staged key) must return HEAD **404** object-not-found
responses (`NotFound` / `NoSuchKey`); `NoSuchBucket` and unclassified errors are
not accepted.
Access/transport errors, a successful DELETE with an object still present, or
a newly appearing file are not absence evidence.

The separate Photos withdrawal/maintenance path also retains its provider and
reservation checks, pins published cleanup to `elliotmairet`, and now snapshots
ETags and verifies absence for originals, resize inputs and scoped preview
versions. For JPEGs both actions also query the escaped v1 owner prefix for
direct catalogue references after the RPC, failing closed on uncertainty.
They reject incomplete lists and malformed ETags, recheck the original's
ETag, revision metadata and modification time, then check removed derivatives
are absent before removing the original. A partial failure leaves the existing
job retryable. No preview is accepted as a standalone original deletion target.
Keep this cleanup contract when disabling the post-commit writer.
See [release gates](preview-release.md) for provider acceptance.

Precondition failures, unsupported conditional deletion, partial/uncertain writes,
target changes and failed absence verification retain the job for a fresh
inspection and explicit confirmation. There is no unconditional-delete fallback,
SDK automatic deletion retry (`maxAttempts: 1`) or cross-provider deletion.
Media never calls the unconditional Supabase removal path or the maintenance
action. Supabase's existing authenticated Photos and maintenance paths and
Storage RLS remain unchanged.
Cloudflare transformation/cache expiry remains the existing delivery policy, not
an immediate global cache purge.

**Limits:** HEAD, conditional DELETE and database resolution are not one atomic
transaction. ETags are opaque preconditions, not cryptographic checksums or
version IDs: an identical-ETag rewrite cannot always be distinguished, and an
external writer could recreate a key after final verification. Initially absent
keys are never sent to DELETE; disappearance between a final HEAD and its
conditional request still follows the provider's conditional-delete semantics.
Supabase's existing removal API has no equivalent ETag precondition here.
Its established Photos/maintenance workflows retain their existing limitations;
they are deliberately not exposed as verified-unused removal through Media.
Offline mocks prove the application's request/guard ordering, not that a live
R2 endpoint honours `IfMatch`. That capability and real-store absence acceptance
need separate approval; an explicit API rejection fails closed.

Use **Catalogue withdrawal → Photos** to review public withdrawal consequences;
Media never treats a published photograph or its rollback copy as unused.
**Cleanup queue → File maintenance** retains the established recovery workflow,
now also requiring an explicit irreversible-removal confirmation. A Media
inspection failure is not permission to bypass the queue's reservation guard.
Maintenance and Photos withdrawal deliberately retain their established
provider-aware, idempotent original/delivery-source cleanup workflows and admin
checks. They are not the version-bound Media path and are never used as its R2
fallback.

**Local implementation only, not a rollout:** migration
`20261212000000_admin_media_registry.sql` adds the read-only registry snapshot and
extends the existing final cleanup guard in one transaction. It has not been
applied by this work. Without it, Media fails closed. Applying it, granting any
missing bucket-list permissions, checking real inventories, removal acceptance
and application deployment require separate target-specific approval. No new
service-role key or public staging access is needed. Existing routes/RPCs remain
compatible if the Media UI is rolled back; no data or old functions are removed.
The conservative guard can remain in place on app rollback.
Offline `test:admin` exercises classification, incomplete/stale evidence,
provider mismatch, pagination, account/bucket drift, conditional-delete races,
absence verification, default-off/forged-switch rejection, full inspection in both
switch states and mocked derivative cleanup. `test:cms-browser` checks the
default-off inspection UI plus explicit synthetic enabled fixtures; its query
opt-in is fixture-only, not an application configuration route. It
uses synthetic records/actions and blocks external requests; no real file
removal, database migration or data-dependent production build is a local gate.

### Diagnosing pending file removal

The historical `admin_storage_cleanup_not_ready` event confirms catalogue removal, **not file-removal failure or permission
to bypass the reservation**. The action requires the readiness RPC to return the
exact expected provider before touching either store. On a blocked result it now
reads the existing admin-only `list_storage_cleanup_jobs` RPC for diagnostics:

- `waiting_period`: a matching tracked job is still deferred. Deletion preserves
  a future upload `not_before` using `greatest`; the signed-upload safety window
  must not be shortened to make cleanup immediate.
- `readiness_rpc_error`: the RPC failed; `code` records its error code.
- `provider_contract_mismatch`: a non-null response is not the expected provider.
  The original `20260831172148` function returned a boolean; the provider-aware
  `20260924000000` migration returns `r2`/`supabase`. A boolean response is
  evidence to verify migration/schema-cache parity, not authorization to delete.
- `reservation_unavailable`: the RPC returned null without a confirmed delay.
  Missing jobs, protected catalogue paths or concurrent state changes require
  inspection; the generic result does not identify which one occurred.

Null readiness now emits informational `admin_storage_cleanup_pending`, not an
error. Provider mismatch emits `admin_storage_cleanup_provider_mismatch`;
readiness-RPC errors emit `admin_storage_cleanup_check_failed`. Logs include
the photograph ID, expected/recognized returned provider, returned type,
`notBefore` when available and bounded diagnostic/error codes. Cleanup logs
never include raw storage paths or error messages. The admin message explicitly says
no file removal was attempted and asks for a status refresh before a retry.
An unavailable diagnostic read never undoes the confirmed archive removal.

The coordinating operator reported aggregate production evidence on 2026-12-12:
126 tracked jobs, of which 125 upload jobs reference active catalogue paths and
one R2 delete job has no active path. Its `not_before` was later than the original
Vercel event and has since passed. That is consistent with a benign deferred
readiness result at the event time; it is not evidence of a storage failure or
authorization to retry. Active-path upload reservations remain protected.

Other causes above are code-supported possibilities, **not additional live
findings**. No live inspection by this change, destructive retries, RPC/schema changes or object
operations are part of this investigation. With separate approval, an operator
can compare the event's fields with **Photo tools → File maintenance** and the
deployed migration contract. Never force a different provider or reset a safety
window. `test:admin` covers each blocked response and both valid providers using
synthetic adapters.

## Delivery cutover

These are operator tools, not installation steps. Obtain approval for the exact
target and write operation; inspect configuration and preserve rollback objects.
The scripts load `.env.local` and contact configured services even in dry-run mode.

Inspect the catalogue without writing:

```bash
npm run storage:migrate:r2
```

Only with separate copy authorization:

```bash
npm run storage:migrate:r2 -- --copy
```

The copy retains each `storage_path`, reads R2 objects back and verifies SHA-256.
It is resumable; verified source-SHA metadata allows later runs without a Supabase
source. It also reconciles published objects to the one-hour revalidating cache
policy without changing bytes. It does not delete/modify the Supabase source.

Only after every object is verified and the delivery endpoint is ready, set
`NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL` and obtain approval to redeploy. Leaving
that value unset uses legacy Supabase Storage delivery; it is a viable fallback
only if the relevant originals still exist there. Do not assume new R2 uploads
have Supabase copies.

The shared image Worker maps `/elliotmairet/` to the published bucket without
changing keys and supports Cloudflare Image Transformations. Legacy
`images.dextery.dev/uploads/...` URLs are compatibility contracts. Original media
delivery uses `https://media.dextery.dev/elliotmairet/` with the same keys.
The Worker is external to this repository. Earlier notes referenced
`bur1alrites/cloudflare-assets/`; verify the current owning repository and
deployment procedure before changing shared infrastructure, rather than treating
that historical path as a publish instruction.

## Oversized originals

Photographs above Cloudflare's input limits retain full originals and canonical
paths. Publication creates a WebP of at most **5120px** under `__image-sources/`;
metadata connects it to its original. The shared Worker verifies source-checksum
agreement before using it for transformations. Original URLs still serve original
bytes.

For existing oversized photographs, inspect first:

```bash
npm run storage:prepare:images
```

With separate write approval:

```bash
npm run storage:prepare:images -- --copy
```

Reruns verify delivery copies and preserve original bytes/existing metadata while
adding source-checksum/delivery-pointer metadata. Cleanup and publication
reservations cover both objects. See `test:images` for source/configuration tests;
offline fixtures are not live Worker or upload acceptance.

### Repair a preview timeout

If a resized image repeatedly times out despite its original being within the
input limits, target the exact catalogue `storage_path` instead of running a
backfill. Dry-run first:

```bash
npm run storage:prepare:images -- --force-path '20260417-IMG_0236.jpg'
```

Add `--copy` only with approval for that specific path. The repair generates the
same bounded WebP, requires it to be smaller than an in-limits original, and
verifies its checksum before pointing the original at it. After publishing,
verify that the previously failing thumbnail and detail sizes return decodable
images and that the original still matches its pre-repair checksum.
