# Meat Computer: controlled preview release

On 2026-12-14 UTC, all five pinned previews were published and verified:
DSCF7058, DSCF6413, DSCF7103, DSCF7123, and DSCF7137. The release reused the
DSCF7058 canary and created one versioned JPEG for each of the other four
existing catalogue rows. Do not replay uploads for these rows.

The release Worker serves stored previews for the five pinned original
revisions at width 1200 and request quality 82. Other requests, changed source
revisions, and missing previews use live delivery. Verification confirmed
stored JPEGs with matching HEAD responses, AVIF and WebP negotiation,
format-specific 304 responses, and unchanged originals.

The release evidence, account-specific manifest, Worker patch, and rollback
versions are in the private infrastructure repository at
`docs/releases/elliot-meat-computer/`.

## App release scope

The app release was based on `8c49fc46f8865fa279cd9845bab37729a4d11772`
and included:

- `.env.example`, `lib/r2/{image-variants,previews,variant-keys,server}.ts`,
  `lib/photographs/publication.ts`, `lib/media/inventory.ts`, admin `actions.ts`
  and `media/media-library.tsx` under `app/(admin)/admin`.
- Preview and image-variant tests, `lib/media/r2.test.mjs`, admin actions and
  photo route tests, **only** the additional mock import for `@/lib/r2/variant-keys`
  in `lib/site-content/queries.test.mjs`.
- `scripts/{audit-image-previews,prepare-image-variants,meat-computer-previews,test-meat-computer}.mjs`
  and the relevant storage documentation.

The approved private-staging exception to gate 1 passed on 2026-12-14 at
01:14 UTC. Only the shared account was available. A random disposable key in
`elliotmairet-staging` had no prior object, public domain or Worker binding.
Both initial and successor versions rejected duplicate PUT, stale PUT and
stale DELETE with 412; both retained exact bytes. Matching DELETE returned
204; a fresh HEAD returned 404 and LIST was empty. No catalogue object was
used for this test. Authenticated route and withdrawal tests used isolated
fixtures, with no live admin writes or automatic text jobs.

The release kept `ELLIOT_PREVIEW_WRITES=false` and
`CMS_MEDIA_DELETE_ENABLED=false`. Keep normal provider-aware withdrawal and
File maintenance available.
The upload opt-in is independent and remains deferred. When approved, it
generates only a JPEG after authenticated catalogue commit. Replay uses current
published bytes, not a staging URL. Preview errors log `admin_r2_preview_pending`
without failing the committed upload. Missing work is detected from current
catalogue and inventory, not an automatic queue. The upload route can schedule
automatic text: do not use it as a maintenance tool.

The normal writer checks the original revision before and after a conditional
PUT; damaged existing objects require an observed ETag. All writes include
Content-MD5 and are read back for source association, no-cache, SHA-256,
MIME, dimensions and decode. A distinct source hash selects a new v1 key.
Keep earlier versions for reviewed cleanup. The app compensates a confirmed
withdrawal or replacement only against its observed PUT ETag. Do not allow
simultaneous replacement, withdrawal and manual reconciliation: identical
ETag rewrites and late commits cannot be ruled out across services.

The stored JPEG recipe uses oriented source dimensions, no enlargement, a
floored height, and progressive quality 86 with 4:4:4 chroma sampling. Quality
82 is the Worker request parameter. Object keys are
`__image-variants/v1/<sha256(storage_path)>/<sourcesha256>/1200.jpg`.
Use a new namespace for incompatible recipes. For a local-only audit run
`node --experimental-strip-types scripts/audit-image-previews.mjs SNAPSHOT.json`.
Supply `photographs` (storage_path, image_width, image_height, optional full
original file and sha256) and complete `variants` (key, file, metadata,
contentType, optional contentEncoding). Never treat inventory alone as source
verification. Keep local files private.

## Gates before any additional publication

1. In an approved **isolated nonproduction account** use an unbound bucket and
   disposable fixtures. Verify create-only PUT, stale conditional overwrite
   rejection and, specifically, DELETE with a deliberately wrong `If-Match`:
   require 412 and verify unchanged bytes, then correct-ETag DELETE and confirm
   HEAD 404 and empty prefix. Repeat with a successor version. Stop on silent
   deletion, unsupported headers or ambiguous outcome. The [R2 conditional
   operations list](https://developers.cloudflare.com/r2/api/s3/conditional-operations/)
   does not document conditional DELETE. Do not substitute a blind DELETE.
2. Verify the authenticated reservation, commit, replay and withdrawal paths
   in isolation with automatic text disabled. Verify access to HEAD/GET/LIST
   and narrowly scoped writes. Confirm the active app is cleanup-aware, both
   switches are off, and Media groups previews under their originals. Confirm
   the active app and Worker versions before every change.
3. Rehearse locally from this repo with the infrastructure release directory
   as `$RELEASE`, prepared `cloudflare-assets` as `$ASSETS`, and five checksum-
   verified full originals (named `20261017-DSCFnnnn.jpg`) as `$ORIGINALS`:

   ```sh
   node --experimental-strip-types scripts/test-meat-computer.mjs "$ASSETS" "$ORIGINALS"
   ```

   This uses a local AWS request handler and mocked Worker transforms; no
   credentials. It exercises a lost first acknowledgement, ordered creates,
   checksums, decoded pixels, old-source bypass, 429/524, rollback and
   conditional withdrawal with the writer disabled.
4. Get separate approval for any further Worker rollout. Freeze edits to
   affected records and drain in-flight jobs during promotion. Verify stored
   JPEGs, AVIF and WebP negotiation, live delivery on misses, and other tenants.

## Verify the published previews

Run from a trusted server-side checkout with the verified account, published
bucket, production Supabase URL and public read key. Protect the local journal
`build/meat-computer.jsonl`. The script verifies a SHA-256-pinned manifest and
scans just five exact rows, full originals and their v1 prefixes. Set
`$RELEASE` to the infrastructure release directory. The check is remote
read-only and generates the comparison images in memory:

```sh
node --experimental-strip-types --env-file=.env.local scripts/meat-computer-previews.mjs "$RELEASE/preview-pins.json" --check
```

The December 14 rollout ran one authorized create-only PUT per additional
preview in order **6413 → 7103 → 7123 → 7137**, with read-back and public
verification before the next write. Final `--check` confirmed five valid
versions. The release is complete. Use `--check` for verification and review
any missing, changed, or corrupt preview separately. The runner has no repair
or delete mode.

## Recovery

Stop the runner and leave new-upload writes off. Confirm the active Worker
version before using the release record to select a rollback. The recorded
rollback for December 14 was the DSCF7058-only Worker version. Preserve R2
bytes and the cleanup-aware app. An app rollback predating preview ownership
requires suspending withdrawal and File maintenance for affected paths until
safe cleanup is restored. Old v1 objects can remain public through the legacy
root, even when the Worker ignores them.
Removal is separate; only withdraw the original when withdrawal itself is
authorized. On partial removal preserve the existing reservation, inspect
current versions, then use guarded File maintenance, never a direct key delete.
