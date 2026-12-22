import { API_BASE } from './config'
import { supabase } from './supabase'
import type { Result } from './types'

/**
 * Talks to the Cirqle server (src/app/api/native/v1 in the web project) as the
 * signed-in person, with their access token. Renewing it is the app's own job.
 *
 * Three different things can go wrong, and they must not be mixed up:
 *  - Offline    no connection, a busy or broken server, a sign-in that could
 *               not be renewed right now. Everything waits and is tried again.
 *  - SignedOut  the sign-in itself was refused. The person signs in again.
 *  - ok: false  the server understood and said no.
 */
export class Offline extends Error {}
export class SignedOut extends Error {}

/** A request that hangs would hold up everything behind it. */
const TIMEOUT_MS = 20_000
/** Renew a token this close to its end, so it does not run out on the way. */
const RENEW_BEFORE_S = 60

async function accessToken(renew: boolean): Promise<string> {
  let { data: { session }, error } = await supabase.auth.getSession()
  if (session && (renew || (session.expires_at ?? 0) < Date.now() / 1000 + RENEW_BEFORE_S)) {
    ({ data: { session }, error } = await supabase.auth.refreshSession())
  }
  if (session) return session.access_token
  // With no connection an expired session cannot be renewed. That is not being signed out.
  const refused = !error || error.name === 'AuthSessionMissingError'
    || (error.name === 'AuthApiError' && (error.status ?? 0) >= 400 && (error.status ?? 0) < 500 && error.status !== 429)
  throw refused ? new SignedOut() : new Offline(error?.message)
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, retried = false): Promise<Result<T>> {
  let token: string
  try { token = await accessToken(retried) }
  catch (e) { throw e instanceof SignedOut || e instanceof Offline ? e : new Offline(String(e)) }

  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(`${API_BASE}/api/native/v1/${path}`, {
      method,
      credentials: 'omit',
      signal: stop.signal,
      headers: {
        'x-cirqle-native': '1',
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (res.status === 401) {
      if (retried) throw new SignedOut()
    } else if (res.status === 429 || res.status >= 500 || !(res.headers.get('content-type') ?? '').includes('json')) {
      // Not our server's answer (a hotel Wi-Fi page), or it is having trouble: later.
      throw new Offline(`Server ${res.status}`)
    } else {
      return await res.json() as Result<T>
    }
  } catch (e) {
    throw e instanceof SignedOut || e instanceof Offline ? e : new Offline(e instanceof Error ? e.message : 'No connection')
  } finally { clearTimeout(timer) }
  return call<T>(method, path, body, true)
}

export const api = {
  get: <T,>(path: string) => call<T>('GET', path),
  post: <T,>(path: string, body: unknown) => call<T>('POST', path, body),
}
