import { API_BASE, PROJECT_REF } from './config'
import { supabase } from './supabase'
import type { Result } from './types'

/**
 * Talks to the Cirqle server (src/app/api/native/v1 in the web project).
 *
 * The server recognises a person by the session cookie a browser sends. The
 * app sends the same cookie, built from its own session, with NO refresh
 * token in it: the server must never renew the app's session, or the app's
 * own copy would stop working and the person would be signed out.
 */
const CHUNK = 3180
const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function sessionCookie(accessToken: string, expiresAt: number, userId: string): string {
  const name = `sb-${PROJECT_REF}-auth-token`
  const value = 'base64-' + b64url(JSON.stringify({
    access_token: accessToken, refresh_token: 'held-by-the-app', token_type: 'bearer',
    expires_at: expiresAt, expires_in: Math.max(0, expiresAt - Math.floor(Date.now() / 1000)),
    user: { id: userId },
  }))
  if (value.length <= CHUNK) return `${name}=${value}`
  const parts: string[] = []
  for (let i = 0; i * CHUNK < value.length; i++) parts.push(`${name}.${i}=${value.slice(i * CHUNK, (i + 1) * CHUNK)}`)
  return parts.join('; ')
}

async function freshSession(force = false) {
  let { data: { session } } = await supabase.auth.getSession()
  const soon = Math.floor(Date.now() / 1000) + 150 // the server refuses a token in its last 90 s
  if (session && (force || (session.expires_at ?? 0) < soon)) {
    const renewed = await supabase.auth.refreshSession()
    session = renewed.data.session ?? null
  }
  return session
}

export class Offline extends Error {}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, retried = false): Promise<Result<T>> {
  const session = await freshSession(retried).catch(() => null)
  if (!session) return { ok: false, error: 'Signed out.' }
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/native/v1/${path}`, {
      method,
      credentials: 'omit',
      headers: {
        'x-cirqle-native': '1',
        accept: 'application/json',
        cookie: sessionCookie(session.access_token, session.expires_at ?? 0, session.user.id),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (e) {
    throw new Offline(e instanceof Error ? e.message : 'No connection')
  }
  const type = res.headers.get('content-type') ?? ''
  // Signed out on the server shows as 401, or as the login page instead of JSON.
  if (res.status === 401 || !type.includes('json')) {
    if (!retried) return call<T>(method, path, body, true)
    return { ok: false, error: res.status >= 500 ? 'The server had a problem.' : 'Signed out.' }
  }
  if (res.status >= 500) throw new Offline(`Server ${res.status}`)
  return await res.json() as Result<T>
}

export const api = {
  get: <T,>(path: string) => call<T>('GET', path),
  post: <T,>(path: string, body: unknown) => call<T>('POST', path, body),
}
