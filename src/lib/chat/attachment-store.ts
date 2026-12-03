/**
 * Which store a chat attachment belongs in, and how its address is written.
 *
 * A file of 10 MB or less goes to Supabase storage, as every attachment did
 * before. A bigger one goes to Cloudflare R2, and its stored address carries
 * an "r2:" mark so later reads know where to look. Everything after the mark
 * is the same shape as a Supabase path, starting with the conversation's id,
 * so the check that a file belongs to the chat it claims still holds.
 */

/** The most a file may be before it has to go to R2. Mirrors the bucket's own limit. */
export const SUPABASE_MAX_BYTES = 10 * 1024 * 1024
/** The most any one file may be, in R2. Beyond this a browser upload rarely survives. */
export const R2_MAX_BYTES = 200 * 1024 * 1024

const R2_MARK = 'r2:'

export type AttachmentStore = 'supabase' | 'r2'

export function isR2Path(storagePath: string): boolean {
  return storagePath.startsWith(R2_MARK)
}

/** The address to store for a file kept in R2. */
export function markR2(key: string): string {
  return `${R2_MARK}${key}`
}

/** The key within the R2 bucket, for an address that carries the mark. */
export function r2Key(storagePath: string): string {
  return isR2Path(storagePath) ? storagePath.slice(R2_MARK.length) : storagePath
}

/** The path within whichever store holds it — the mark removed. */
export function storeKey(storagePath: string): string {
  return r2Key(storagePath)
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

/**
 * Where a file of this size goes, or why it cannot be sent. `r2Available` is
 * false until R2 has been set up, and then the old 10 MB ceiling still applies.
 */
export function chooseStore(sizeBytes: number, r2Available: boolean):
  { ok: true; store: AttachmentStore } | { ok: false; error: string } {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return { ok: false, error: 'That file could not be read.' }
  if (sizeBytes === 0) return { ok: false, error: 'That file is empty.' }
  if (sizeBytes <= SUPABASE_MAX_BYTES) return { ok: true, store: 'supabase' }
  if (!r2Available) return { ok: false, error: `File is larger than ${megabytes(SUPABASE_MAX_BYTES)}.` }
  if (sizeBytes <= R2_MAX_BYTES) return { ok: true, store: 'r2' }
  return { ok: false, error: `File is larger than ${megabytes(R2_MAX_BYTES)}.` }
}
