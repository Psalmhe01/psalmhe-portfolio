# Cloudinary to Cloudflare R2

During rollout, the site can read existing Cloudinary photos and new R2 photos in the same client gallery. The R2 private bucket stores the original file, a 400 px-wide WebP thumbnail, and a 1,600 px-wide WebP preview. Smaller images retain their width. Photos can be up to 50 MB and 64 megapixels, with three uploads in progress at a time. The browser sends originals directly to R2. Vercel runs image processing and authorization, and Firestore keeps the gallery metadata and encrypted share.

## Account setup

1. Create a [Cloudflare account](https://dash.cloudflare.com/sign-up) and [enable R2](https://developers.cloudflare.com/r2/get-started/). Create Standard buckets named `psalmhe-portfolio` and `psalmhe-client-galleries`. Keep public access disabled on the client bucket. The portfolio bucket can also stay private if the site serves it through Vercel. If using a custom domain, connect it only to the portfolio bucket. An `r2.dev` URL is suitable for temporary testing. [Cloudflare public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/)
2. Create an R2 S3 API credential with Object Read & Write scoped to both buckets. Add `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_PUBLIC_BUCKET` and `R2_PRIVATE_BUCKET` to Vercel server variables. The migration runner also needs these settings locally. Use the ignored `.env.r2` file or inject them through a secret manager. [Cloudflare R2 S3 credentials](https://developers.cloudflare.com/r2/get-started/s3/)
3. Set `FIREBASE_PROJECT_ID=psalmhe-gallery` and `FIREBASE_SERVICE_ACCOUNT_JSON` in Vercel. Use a service account with Firestore data access, such as Cloud Datastore User. For the local runner, use Application Default Credentials or an authorized service account through `GOOGLE_APPLICATION_CREDENTIALS` or `FIREBASE_SERVICE_ACCOUNT_JSON`. The Firebase CLI login by itself is separate from Application Default Credentials. [Firebase Admin setup](https://firebase.google.com/docs/admin/setup) · [Firestore IAM roles](https://cloud.google.com/firestore/docs/security/iam)
4. Set CORS on the client bucket so the site's exact origins can upload originals and read signed downloads in the browser. Replace or add origins for the Vercel deployment, any production alias, and local testing. If a custom domain is used for the public bucket, allow `GET` from the same origins to read the portfolio manifests. [Cloudflare R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/)

```json
[
  {
    "AllowedOrigins": ["https://psalmhe-portfolio.vercel.app"],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["Content-Type", "If-None-Match"],
    "MaxAgeSeconds": 3600
  }
]
```

Set a one-day R2 lifecycle expiry for the private bucket's `pending/` prefix. Published media is stored under `photos/`. Run the cleanup command periodically to retry queued deletions and clear expired uploads and unfinished processing output.

## Dry run, copy, and verify

Use Node.js 22.16 or later. These commands use the same ignored migration journal across reruns. Use separate journals for staging and production.

```sh
npm ci
npm run build
npm run test:security

# The public inventory works without either account's credentials.
node scripts/migrate-media.mjs inventory --scope public

# Count public and private references. Inventory makes no writes.
node --env-file=.env.r2 scripts/migrate-media.mjs inventory
node --env-file=.env.r2 scripts/migrate-media.mjs copy --apply
node --env-file=.env.r2 scripts/migrate-media.mjs verify
```

The script copies homepage and site imagery plus the ordered photos in the existing public collections into the portfolio bucket. It copies Firestore-referenced client photos into the private bucket. It verifies original and derivative bytes against SHA-256 hashes, then checks the content types and attachment headers. The journal allows retry after a partial run. Leave the original Cloudinary assets and settings available throughout verification.

After a partial private copy, run `node --env-file=.env.r2 scripts/migrate-media.mjs copy --scope private --apply --pending-only` to retry the remaining photos. Run verification for the entire private scope before cutover.

## Preview and cut over

1. Deploy a Vercel preview with `VITE_R2_UPLOADS=true`. To use same-origin public delivery, set `VITE_R2_PUBLIC_MEDIA=true`. To use a public R2 domain, set `VITE_R2_PUBLIC_BASE_URL=https://your-media-domain` instead. Run the public verify command with that variable populated to check the public host.
2. In a test gallery, upload a photograph above 10 MB. Verify the grid, lightbox, individual original download and a selected ZIP. Use an incognito session to check the gallery password and verify that the original, preview and thumbnail cannot be fetched from R2 without signed URLs.
3. Deploy the compatible frontend and media function to production before changing Firestore references. Confirm the public collection order, site images, client links and browser CORS from the production origin.
4. Run `node --env-file=.env.r2 scripts/migrate-media.mjs cutover --scope private --apply`. Each gallery and its encrypted share update in the same transaction. Gallery slugs, passwords and photo IDs are preserved. Reopen representative existing galleries and verify that their selected ZIPs contain originals.
5. Revoke the Cloudinary unsigned upload preset and retire old Cloudinary delivery only after verification and the agreed rollback period. The code retains the compatibility path for that period.

If a gallery changed while the migration was running, rerun inventory, copy, verify and cutover. The script skips already migrated photos. Single downloads are streamed directly by R2. The existing ZIP workflow builds the archive in the browser, so clients with very large galleries can download smaller selections.

## Rollback and cleanup

```sh
node --env-file=.env.r2 scripts/migrate-media.mjs rollback --scope private --apply
node --env-file=.env.r2 scripts/migrate-media.mjs cleanup --scope private --apply
```

Rollback restores migrated references from Firestore backups. It preserves newly uploaded R2 photos and changes to gallery design. Keep the R2-capable deployment and server settings available while those galleries still contain R2 uploads. Disable `VITE_R2_PUBLIC_MEDIA` and clear `VITE_R2_PUBLIC_BASE_URL` to serve the public portfolio from Cloudinary again. The migration commands leave the source Cloudinary files intact.
