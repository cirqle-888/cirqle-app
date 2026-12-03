/**
 * Reading the app's room to grow.
 *
 * The figures a status page needs are plain arithmetic — how much of a plan's
 * allowance is gone, and whether that is worth worrying about — kept here so
 * they can be checked without a browser or a database.
 */

/**
 * What each plan allows. These are Supabase's and Cloudflare's free-tier
 * figures as of December 2026; change them here if a plan changes.
 */
export const SUPABASE_FREE_STORAGE_BYTES = 1024 ** 3        // 1 GB across all buckets
export const SUPABASE_FREE_DATABASE_BYTES = 500 * 1024 ** 2 // 500 MB
export const R2_FREE_STORAGE_BYTES = 10 * 1024 ** 3         // 10 GB

/** How close to the edge something is. */
export type Pressure = 'fine' | 'watch' | 'tight'

/** Three-quarters full is worth watching; nine-tenths needs doing something about. */
export function pressureOf(used: number, allowed: number): Pressure {
  if (allowed <= 0) return 'fine'
  const share = used / allowed
  if (share >= 0.9) return 'tight'
  if (share >= 0.75) return 'watch'
  return 'fine'
}

/** The share of an allowance used, 0 to 1, never past the end of the bar. */
export function shareOf(used: number, allowed: number): number {
  if (allowed <= 0 || used <= 0) return 0
  return Math.min(1, used / allowed)
}

/**
 * Bytes as a person would say them: "62.4 MB", "1.2 GB". Kept to three
 * significant figures, so a number stays short enough to scan down a column.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—'
  if (bytes < 0) return '—'
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const power = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** power
  const decimals = power === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(decimals)} ${units[power]}`
}

/** A count as a person would say it: "5,539". */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return Math.max(0, Math.round(value)).toLocaleString('en-IN')
}

/** "11% of 500 MB" — the line under a bar. */
export function usageLabel(used: number, allowed: number): string {
  const percent = allowed > 0 ? Math.round((used / allowed) * 100) : 0
  return `${percent}% of ${formatBytes(allowed)}`
}
