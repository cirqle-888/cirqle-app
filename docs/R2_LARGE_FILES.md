# Heavy files (Cloudflare R2)

Two things are kept in Cloudflare R2 once it is set up:

- **Chat attachments over 10 MB.** Up to 10 MB they go to Supabase storage, as
  they always have. Above that, up to **200 MB**, they go to R2 instead.
  Everything else about sending, downloading and forwarding a file is unchanged.
- **Design previews.** The unpacked files of every new version (up to 80 MB
  each) go to R2. See [Design previews](#design-previews) below.

R2 is optional. With none of the settings below in place the app behaves exactly
as it did before: it refuses a chat file over 10 MB, with the same message, and
keeps design previews in Supabase storage.

## Why R2

Supabase's free plan allows 1 GB for the whole app and 50 MB per file, and that
1 GB is shared with avatars, social references, app releases and everything
else. R2's free tier is 10 GB and charges nothing for downloads, which is the
cost that usually bites when a team sends video.

## Settings

Four values, set wherever the app's environment variables live (Vercel →
Project → Settings → Environment Variables), for Production, Preview and
Development alike:

| Name | Where it comes from |
|---|---|
| `R2_ACCOUNT_ID` | The part before `.r2.cloudflarestorage.com` in the bucket's S3 endpoint |
| `R2_BUCKET` | The bucket's name, e.g. `cirqle-chat-files` |
| `R2_ACCESS_KEY_ID` | From an R2 API token with **Object Read & Write** on that bucket |
| `R2_SECRET_ACCESS_KEY` | Shown once, when that token is created |

All four must be set; any one missing and the app treats R2 as not set up.

## The bucket also needs CORS

A browser uploads straight to R2, so the bucket must allow it. In the
Cloudflare dashboard: **R2 → the bucket → Settings → CORS policy**, and allow
the app's own addresses to `PUT`:

```json
[
  {
    "AllowedOrigins": ["https://<the app's domain>"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["content-type"],
    "ExposeHeaders": ["etag"],
    "MaxAgeSeconds": 3600
  }
]
```

Without this, sending a heavy file fails in the browser with a network error
while everything else keeps working.

## How it fits together

- `src/lib/chat/attachment-store.ts` — which store a file of a given size goes
  to, and the `r2:` mark that records the answer on the attachment row. No
  database change was needed: the mark sits in front of the existing path.
- `src/lib/r2/sign.ts` — signed links (S3 SigV4). Written out rather than
  pulled from the AWS SDK, and checked in `sign.test.ts` against signatures
  that Amazon's own botocore produced for the same inputs.
- `src/lib/r2/objects.ts` — the upload link, the download link, and the size
  R2 actually holds.
- `src/lib/chat/upload-attachment.ts` — the browser's side: it asks the server
  where to send the file, sends it there, and reports progress.

Keys never reach the browser. It only ever gets a link that works for one
object and expires — two hours to finish an upload, an hour to download.

## Design previews

A design preview is a zip of a finished website or app that a client opens
through a link (`/preview/<token>`). One version can unpack to 80 MB, and every
version is kept, so a handful of them would fill Supabase's 1 GB.

- **What goes where.** The zip a browser uploads still waits in Supabase
  storage (the private `design-previews` bucket) and is removed as soon as it
  is unpacked, so the browser needs nothing from R2 and the CORS policy above
  does not matter here. The unpacked files are written to R2 by the server,
  under `design-previews/<preview id>/v<n>-<random>/` in the same bucket as the
  chat files (whose keys start with a conversation's id, so the two never meet).
- **How a version is found again.** Its row in `design_preview_versions` says
  where it is, in `storage_prefix`: `<preview id>/v<n>` for Supabase storage,
  `r2:design-previews/<preview id>/v<n>-<random>` for R2. No database change was
  needed. Versions uploaded before R2 was set up stay in Supabase storage and
  keep working.
- **How it is served.** Exactly as before: every file goes through
  `/preview/<token>/site/…`, which checks the link and adds the sandbox
  headers. A browser is never given an R2 address for a design.
- **If R2 will not take a file,** the upload falls back to Supabase storage,
  the version's row records that, and a warning is logged
  (`design previews: the file store refused a version`). The upload does not fail.
- **Only where the keys are.** A server without the R2 settings (a Vercel
  preview deployment, if the keys are set for Production only) cannot show a
  version that is kept in R2, and stores what is uploaded there in Supabase.

Code: `src/lib/design-previews/rules.ts` (the two places a version can be),
`src/lib/design-previews/storage.ts` (reading and writing either), and the
server's own R2 requests at the end of `src/lib/r2/objects.ts`.

To move an existing version to R2, upload the same zip again as a new version.

## What is not covered

- Nothing deletes a file from R2 yet. Deleting a message hides it; the stored
  file stays. The same was already true of Supabase attachments.
- Nothing deletes a design preview's files from R2 either: there is no "delete
  preview" yet, and old versions are kept on purpose. An upload that fails
  removes the files it had written.
- A failed upload leaves nothing behind in the database, but a part-uploaded
  object can remain in the bucket. A lifecycle rule in Cloudflare that removes
  incomplete uploads after a day is worth setting if this ever adds up.
