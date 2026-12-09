/**
 * Instagram Business Discovery — public numbers of ANOTHER Instagram
 * professional account (followers, post count, its recent posts' likes and
 * comments), read through one of Cirqle's own connected Instagram accounts.
 *
 * Used for brand benchmarks. Personal accounts are not readable this way:
 * Meta answers with an error, which the caller stores on the benchmark row.
 * Stories and reel views are not part of Business Discovery.
 */

import { metaGraph } from './client'
import { summarizeMedia, type DiscoveryMedia, type MediaSummary } from '@/lib/brands/growth'

export interface DiscoveryReading extends MediaSummary {
  username: string
  followers: number | null
  mediaCount: number | null
}

/**
 * Read one account. `viaIgUserId` is the Instagram user id of a connected
 * account and `token` its token (resolveAccountToken). `username` must already
 * be normalised (normalizeIgUsername): it is placed inside the field
 * expression, so nothing but [a-z0-9._] may reach this function.
 */
export async function discoverInstagramAccount(
  viaIgUserId: string,
  token: string,
  username: string,
  now: Date = new Date(),
): Promise<DiscoveryReading> {
  if (!/^[a-z0-9._]{1,30}$/.test(username)) throw new Error('Not an Instagram username.')
  const fields = `business_discovery.username(${username}){username,followers_count,media_count,`
    + 'media.limit(40){timestamp,media_type,media_product_type,like_count,comments_count}}'
  const res = await metaGraph<{ business_discovery?: {
    username?: string
    followers_count?: number
    media_count?: number
    media?: { data?: DiscoveryMedia[] }
  } }>(viaIgUserId, { token, params: { fields }, retries: 2 })
  const bd = res.business_discovery
  if (!bd) throw new Error('Instagram returned nothing for this account.')
  const summary = summarizeMedia(bd.media?.data ?? [], now)
  return {
    username: bd.username ?? username,
    followers: typeof bd.followers_count === 'number' ? bd.followers_count : null,
    mediaCount: typeof bd.media_count === 'number' ? bd.media_count : null,
    ...summary,
  }
}
