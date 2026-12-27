/**
 * Keeps what the database needs to call the app in step with the app.
 *
 * The database wakes the app once a minute (pg_cron: chat reminders, scheduled
 * messages, scheduled social posts). It reads the app's address and the token
 * for /api/cron/* from Vault. Those two used to be pasted in by hand, and the
 * token cannot be copied from the host, which stores it write-only: the live
 * project ended up with the instructions' placeholders in Vault and a minute
 * job that failed on every run for weeks, with nothing on any screen to say so.
 *
 * The app is the one place that knows both values, so it writes them itself,
 * from its own daily run. Only the live site does: a preview build shares the
 * database and would write its own address over the real one.
 *
 * Needs the function from migration 20261227090000_cron_caller_sync.sql.
 * Without it this reports `not_installed` and nothing else changes.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export type CallerSync =
  | { state: 'skipped'; reason: 'not_production' | 'no_token' | 'unusable_token' | 'no_address' }
  /** The database does not have the function yet. */
  | { state: 'not_installed' }
  | { state: 'unchanged' }
  | { state: 'updated'; appUrl: boolean; token: boolean }
  | { state: 'failed'; error: string }

type Env = Record<string, string | undefined>

function httpsOrigin(value: string | undefined): string | null {
  const raw = (value ?? '').trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null
    return url.origin.toLowerCase()
  } catch {
    return null
  }
}

/** The live site's own https origin, from the settings it runs with; null when they give none. */
export function productionOrigin(env: Env): string | null {
  const host = (env.VERCEL_PROJECT_PRODUCTION_URL ?? '').trim()
  return httpsOrigin(env.NEXT_PUBLIC_APP_URL) ?? (host ? httpsOrigin(`https://${host}`) : null)
}

/** What the database function refuses too: said here first so the reason is plain. */
function usableToken(token: string): boolean {
  return token.length >= 16 && !/[\s<>]/.test(token)
}

/**
 * Writes the app's address and cron token where the minute jobs read them,
 * when they differ. Never throws and never returns or logs either value.
 */
export async function syncCronCaller(admin: Pick<SupabaseClient, 'rpc'>, env: Env = process.env): Promise<CallerSync> {
  if (env.VERCEL_ENV !== 'production') return { state: 'skipped', reason: 'not_production' }
  const token = env.CRON_SECRET
  if (!token) return { state: 'skipped', reason: 'no_token' }
  if (!usableToken(token)) return { state: 'skipped', reason: 'unusable_token' }
  const origin = productionOrigin(env)
  if (!origin) return { state: 'skipped', reason: 'no_address' }

  // Whatever comes back is logged by the caller: the token must not be in it.
  const scrub = (text: string) => text.split(token).join('[token]').slice(0, 300)
  try {
    const { data, error } = await admin.rpc('sync_cron_caller', { p_app_url: origin, p_secret: token })
    if (error) {
      // "No such function" means "not installed" only when it is ours that is
      // missing. The same code comes back when something our function calls
      // inside the database is missing, and that is a fault to be seen.
      const ours = error.code === 'PGRST202' || (error.code === '42883' && /sync_cron_caller/.test(error.message || ''))
      if (ours) return { state: 'not_installed' }
      return { state: 'failed', error: scrub(error.message || 'The database refused.') }
    }
    const answer = data as { app_url_changed?: unknown; token_changed?: unknown } | null
    if (!answer || typeof answer.app_url_changed !== 'boolean' || typeof answer.token_changed !== 'boolean') {
      return { state: 'failed', error: 'The database gave an answer that was not understood.' }
    }
    if (!answer.app_url_changed && !answer.token_changed) return { state: 'unchanged' }
    return { state: 'updated', appUrl: answer.app_url_changed, token: answer.token_changed }
  } catch (e) {
    return { state: 'failed', error: scrub(e instanceof Error ? e.message : String(e)) }
  }
}

/** One short phrase for the run log: what happened, never a value. */
export function describeCallerSync(r: CallerSync): string {
  switch (r.state) {
    case 'skipped': return `skipped (${r.reason})`
    case 'not_installed': return 'not installed'
    case 'unchanged': return 'unchanged'
    case 'updated': return `updated (${[r.appUrl && 'address', r.token && 'token'].filter(Boolean).join(' and ')})`
    case 'failed': return `failed: ${r.error}`
  }
}
