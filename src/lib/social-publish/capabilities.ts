/**
 * What Cirqle can publish automatically, per destination and format.
 *
 * ONE table, read by both the Schedule sheet (to show only valid choices and
 * explain a disabled one) and the server (to refuse anything else, at save
 * AND again at dispatch). Client-safe: no secrets, no I/O.
 *
 * Pinned to the Graph API version in lib/integrations/meta/client.ts
 * (META_API_VERSION, default v26.0). Evidence per row is in `basis`:
 *   docs               — the official flow is documented and implemented here.
 *   needs_test_account — implemented to the documented flow but NOT yet run
 *                        against a real account. Off unless the owner turns it
 *                        on after a controlled test (see docs/social-publish.md).
 *
 * Requirements per row (Meta, verified Aug 2026 for the existing validator;
 * Facebook Reels/Stories flows re-checked Dec 2026 from Meta's guides):
 *  - Instagram: professional (business or creator) account linked to a Page,
 *    permission instagram_content_publish. Feed image JPEG ≤8 MB, 4:5–1.91:1.
 *    Carousel 2–10 items. Reels MP4/MOV 3 s–15 min. Stories image or ≤60 s
 *    video; the API publishes the media only: no stickers, links, music or
 *    text overlays, and no caption is shown on a Story.
 *  - Facebook Page: pages_manage_posts (+ pages_read_engagement). Photo and
 *    multi-photo posts via /photos + attached_media. Reels via
 *    /{page}/video_reels start → rupload (file_url) → finish(video_state=
 *    PUBLISHED), 3–90 s, 9:16. Page Stories via /{page}/photo_stories and
 *    /{page}/video_stories (start → upload → finish).
 */

export type Platform = 'instagram' | 'facebook_page'
export type Placement = 'feed' | 'carousel' | 'reel' | 'story'
export type MediaKind = 'image' | 'video'

/** The social_posts.content_type a placement + media kind is stored as. */
export type StoredContentType = 'image' | 'carousel' | 'reel' | 'story_image' | 'story_video'

export function contentTypeFor(placement: Placement, kind: MediaKind): StoredContentType {
  if (placement === 'carousel') return 'carousel'
  if (placement === 'reel') return 'reel'
  if (placement === 'story') return kind === 'video' ? 'story_video' : 'story_image'
  return 'image'
}

export function placementOf(contentType: string): Placement {
  if (contentType === 'carousel') return 'carousel'
  if (contentType === 'reel' || contentType === 'video') return 'reel'
  if (contentType.startsWith('story')) return 'story'
  return 'feed'
}

export interface CapabilityFlags {
  /** Facebook Page Stories through the API. Off until verified on a test Page. */
  facebookPageStories: boolean
}

export function capabilityFlagsFromEnv(env: Record<string, string | undefined> = process.env): CapabilityFlags {
  return { facebookPageStories: env.META_FB_PAGE_STORIES === '1' }
}

export interface Capability {
  /** Cirqle can publish this itself at the chosen time. */
  auto: boolean
  /** Shown beside a choice that is not automatic. */
  reason?: string
  basis: 'docs' | 'needs_test_account'
  /** Text fields the API really publishes for this format. Others are copy-only. */
  publishes: { caption: boolean; firstComment: boolean; altText: boolean }
}

const NONE = { caption: false, firstComment: false, altText: false }

export function capabilityFor(platform: Platform, contentType: StoredContentType, flags: CapabilityFlags): Capability {
  if (platform === 'instagram') {
    switch (contentType) {
      case 'image': return { auto: true, basis: 'docs', publishes: { caption: true, firstComment: true, altText: true } }
      case 'carousel': return { auto: true, basis: 'docs', publishes: { caption: true, firstComment: true, altText: false } }
      case 'reel': return { auto: true, basis: 'docs', publishes: { caption: true, firstComment: true, altText: false } }
      case 'story_image':
      case 'story_video':
        return { auto: true, basis: 'docs', publishes: NONE,
          reason: 'Stories go out as the approved file only. Stickers, links, music and overlay text are not available through the API.' }
    }
  }
  switch (contentType) {
    case 'image': return { auto: true, basis: 'docs', publishes: { caption: true, firstComment: false, altText: false } }
    case 'carousel': return { auto: true, basis: 'docs', publishes: { caption: true, firstComment: false, altText: false } }
    case 'reel': return { auto: true, basis: 'docs', publishes: { caption: true, firstComment: false, altText: false } }
    case 'story_image':
    case 'story_video':
      return flags.facebookPageStories
        ? { auto: true, basis: 'needs_test_account', publishes: NONE }
        : { auto: false, basis: 'needs_test_account', publishes: NONE,
            reason: 'Facebook Page Stories are not switched on for automatic posting yet. Cirqle will remind you at the time with the file ready: manual posting required.' }
  }
}

export interface MediaFacts {
  kind: MediaKind
  width?: number | null
  height?: number | null
  durationS?: number | null
}

/**
 * The placements this approved media can take on this platform, each with the
 * reason it cannot when it cannot. Used to render the format chips.
 */
export function placementOptions(
  platform: Platform,
  media: MediaFacts[],
  flags: CapabilityFlags,
): { placement: Placement; ok: boolean; manual: boolean; reason?: string }[] {
  const out: { placement: Placement; ok: boolean; manual: boolean; reason?: string }[] = []
  const one = media.length === 1 ? media[0] : null
  const allImages = media.length > 0 && media.every(m => m.kind === 'image')
  const hasVideo = media.some(m => m.kind === 'video')

  // Feed post: one picture.
  out.push(one && one.kind === 'image'
    ? { placement: 'feed', ok: true, manual: false }
    : { placement: 'feed', ok: false, manual: false, reason: one ? 'A feed post needs a picture. Use Reel for a video.' : 'A feed post is one picture. Pick one, or use Carousel.' })

  // Carousel: 2–10 items. Facebook multi-photo takes pictures only.
  if (media.length < 2 || media.length > 10) {
    out.push({ placement: 'carousel', ok: false, manual: false, reason: 'A carousel needs 2 to 10 approved files.' })
  } else if (platform === 'facebook_page' && !allImages) {
    out.push({ placement: 'carousel', ok: false, manual: false, reason: 'Facebook multi-photo posts take pictures only. The video would be left out, so pick pictures only or post the video as a Reel.' })
  } else {
    out.push({ placement: 'carousel', ok: true, manual: false })
  }

  // Reel: one video.
  if (!one || one.kind !== 'video') {
    out.push({ placement: 'reel', ok: false, manual: false, reason: hasVideo ? 'A Reel is one video.' : 'A Reel needs a video.' })
  } else if (platform === 'facebook_page' && one.durationS != null && (one.durationS < 3 || one.durationS > 90)) {
    out.push({ placement: 'reel', ok: false, manual: false, reason: 'Facebook Reels must be 3 to 90 seconds.' })
  } else if (platform === 'facebook_page' && one.width && one.height && Math.abs(one.width / one.height - 9 / 16) > 0.05) {
    out.push({ placement: 'reel', ok: false, manual: false, reason: 'Facebook Reels must be 9:16 portrait.' })
  } else if (platform === 'instagram' && one.durationS != null && (one.durationS < 3 || one.durationS > 900)) {
    out.push({ placement: 'reel', ok: false, manual: false, reason: 'Instagram Reels must be 3 seconds to 15 minutes.' })
  } else {
    out.push({ placement: 'reel', ok: true, manual: false })
  }

  // Story: one picture or one video up to 60 s.
  if (!one) {
    out.push({ placement: 'story', ok: false, manual: false, reason: 'A Story is one file.' })
  } else if (one.kind === 'video' && one.durationS != null && one.durationS > 60) {
    out.push({ placement: 'story', ok: false, manual: false, reason: 'Story videos must be 60 seconds or less.' })
  } else {
    const cap = capabilityFor(platform, contentTypeFor('story', one.kind), flags)
    out.push({ placement: 'story', ok: true, manual: !cap.auto, reason: cap.reason })
  }
  return out
}

/** The format to pre-select for approved media, honouring a plan's content type. */
export function suggestedPlacement(media: MediaFacts[], plannedType?: string | null): Placement {
  const planned = (plannedType ?? '').toLowerCase()
  if (media.length >= 2) return 'carousel'
  const one = media[0]
  if (!one) return 'feed'
  if (planned === 'story') return 'story'
  if (one.kind === 'video') return 'reel'
  if (planned === 'carousel' && media.length >= 2) return 'carousel'
  return 'feed'
}
