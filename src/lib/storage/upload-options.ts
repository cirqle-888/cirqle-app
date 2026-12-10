/**
 * For a file stored under a path that is never written twice (a random id or a
 * timestamp in the name): browsers and Supabase's CDN may keep it for a year.
 * Without this Supabase serves it with a one-hour lifetime, and the same logo
 * or reference picture is downloaded from Supabase again every hour by
 * everyone who looks at it. Never use it for a path that gets overwritten.
 */
export const KEEP_FOREVER = { cacheControl: '31536000' } as const
