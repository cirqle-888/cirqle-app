/**
 * Where heavy files live: chat attachments over 10 MB, and the files of design
 * previews.
 *
 * Small files stay in Supabase storage, which the free plan caps at 1 GB for
 * the whole app. Anything bigger goes to Cloudflare R2, whose free tier is
 * 10 GB and charges nothing for downloads. R2 is optional: with no keys set
 * the app behaves exactly as it did before, refusing a chat file over 10 MB
 * and keeping design previews in Supabase storage.
 *
 * Server only — these keys must never reach a browser.
 */

import 'server-only'

export interface R2Config {
  endpoint: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

/** The settings, or null when R2 has not been set up. */
export function r2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID
  const accessKeyId = process.env.R2_ACCESS_KEY_ID
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY
  const bucket = process.env.R2_BUCKET
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null
  return {
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    bucket, accessKeyId, secretAccessKey,
  }
}

export function r2Ready(): boolean {
  return r2Config() !== null
}
