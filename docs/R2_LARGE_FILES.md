# Heavy chat files (Cloudflare R2)

Chat attachments up to **10 MB** go to Supabase storage, as they always have.
Above that, up to **200 MB**, they go to Cloudflare R2 instead. Everything else
about sending, downloading and forwarding a file is unchanged.

R2 is optional. With none of the settings below in place the app behaves exactly
as it did before and refuses anything over 10 MB, with the same message.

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

## What is not covered

- Nothing deletes a file from R2 yet. Deleting a message hides it; the stored
  file stays. The same was already true of Supabase attachments.
- A failed upload leaves nothing behind in the database, but a part-uploaded
  object can remain in the bucket. A lifecycle rule in Cloudflare that removes
  incomplete uploads after a day is worth setting if this ever adds up.
