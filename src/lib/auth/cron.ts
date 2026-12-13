import { safeEqual } from '@/lib/auth/safe-equal'

/**
 * True when the request carries `Authorization: Bearer <CRON_SECRET>`.
 *
 * Fails closed: an unset CRON_SECRET authorises nobody (safeEqual is false for
 * an empty side, and the check below makes that explicit). Compared in
 * constant time so response timing does not leak the secret.
 */
export function isCronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  return safeEqual(req.headers.get('authorization'), `Bearer ${secret}`)
}
