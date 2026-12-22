/**
 * The phone app's sign-in: `Authorization: Bearer <access token>`.
 *
 * Only for the phone app's own routes, and only with its header. The header
 * makes it impossible for another website to send one (a custom header needs a
 * CORS preflight, which those routes never answer). The token is verified
 * exactly as a browser's is (getClaims); this only says where to find it.
 */
export const NATIVE_API_PREFIX = '/api/native/'

export function nativeBearer(headers: Pick<Headers, 'get'>, pathname: string | null | undefined): string | null {
  if (!pathname?.startsWith(NATIVE_API_PREFIX) || headers.get('x-cirqle-native') !== '1') return null
  // The shape of a JWT and nothing else, so a stray value cannot travel on.
  return /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(headers.get('authorization') ?? '')?.[1] ?? null
}
