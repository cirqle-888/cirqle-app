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

/** Instagram feed and carousel pictures: 4:5 (portrait) to 1.91:1 (wide). Stories have no such rule. */
export const IG_FEED_MIN_RATIO = 4 / 5
export const IG_FEED_MAX_RATIO = 1.91
/**
 * A picture this close to an edge of the range got there by rounding: a 4:5
 * design shrunk to 1279 × 1600, or the usual 1200 × 628 "1.91:1" size, which
 * is a hair wider than 1.91. The copy sent to Meta is fitted to the edge
 * (lib/social-publish/rendition): squeezed by under 1%, nothing cut off.
 */
export const IG_FEED_RATIO_SLACK = 0.01

/** `near`: a hair outside the range; the copy for Meta is fitted into it. */
export type FeedShape = 'ok' | 'near' | 'too_tall' | 'too_wide' | 'unknown'

/** Whether a picture of this size can be an Instagram feed or carousel picture. */
export function feedShape(width?: number | null, height?: number | null): FeedShape {
  if (!width || !height || width <= 0 || height <= 0) return 'unknown'
  const r = width / height
  if (r >= IG_FEED_MIN_RATIO && r <= IG_FEED_MAX_RATIO) return 'ok'
  if (r < IG_FEED_MIN_RATIO) return r >= IG_FEED_MIN_RATIO * (1 - IG_FEED_RATIO_SLACK) ? 'near' : 'too_tall'
  return r <= IG_FEED_MAX_RATIO * (1 + IG_FEED_RATIO_SLACK) ? 'near' : 'too_wide'
}

/** "Fit to 4:5" (lib/social-publish/fit) is not offered when more than this share of the height would be cut. 2:3 is 16.7%. */
export const FIT_MAX_CUT = 0.2

/** The height a 4:5 crop of this picture keeps, or null when no crop is needed or offered. */
export function fitHeight(width?: number | null, height?: number | null): number | null {
  if (!width || !height || feedShape(width, height) !== 'too_tall') return null
  const keep = Math.floor((width * 5) / 4)
  if (keep <= 0 || keep >= height) return null
  return (height - keep) / height <= FIT_MAX_CUT ? keep : null
}

/** True when "Fit to 4:5" can make this picture fit Instagram's feed. */
export function canFit45(width?: number | null, height?: number | null): boolean {
  return fitHeight(width, height) != null
}

export interface PlacementOption {
  placement: Placement
  ok: boolean
  manual: boolean
  reason?: string
  /** Not ok as it is, but "Fit to 4:5" (a crop, lib/social-publish/fit) would make it ok. */
  fit45?: boolean
}

/** Why Instagram would refuse this picture in the feed, in words for the person scheduling. */
export function feedShapeProblem(shape: FeedShape, many = false): string | null {
  if (shape !== 'too_tall' && shape !== 'too_wide') return null
  const which = many ? 'One of these pictures is' : 'This picture is'
  return shape === 'too_tall'
    ? `Instagram takes feed pictures from 4:5 (portrait) to 1.91:1 (wide). ${which} taller than 4:5, so Instagram would refuse it. Post it as a Story, or approve a 4:5 version.`
    : `Instagram takes feed pictures from 4:5 (portrait) to 1.91:1 (wide). ${which} wider than 1.91:1, so Instagram would refuse it. Approve a version cropped to 1.91:1 or squarer.`
}

function worstFeedShape(media: MediaFacts[]): FeedShape {
  const shapes = media.filter(m => m.kind === 'image').map(m => feedShape(m.width, m.height))
  return shapes.find(s => s === 'too_tall') ?? shapes.find(s => s === 'too_wide') ?? 'ok'
}

/**
 * The placements this approved media can take on this platform, each with the
 * reason it cannot when it cannot. Used to render the format chips.
 */
export function placementOptions(
  platform: Platform,
  media: MediaFacts[],
  flags: CapabilityFlags,
): PlacementOption[] {
  const out: PlacementOption[] = []
  const one = media.length === 1 ? media[0] : null
  const allImages = media.length > 0 && media.every(m => m.kind === 'image')
  const hasVideo = media.some(m => m.kind === 'video')

  // Feed post: one picture. On Instagram its shape must be 4:5 to 1.91:1.
  const feedProblem = platform === 'instagram' && one?.kind === 'image' ? feedShapeProblem(feedShape(one.width, one.height)) : null
  out.push(one && one.kind === 'image'
    ? (feedProblem ? { placement: 'feed', ok: false, manual: false, reason: feedProblem, ...(canFit45(one.width, one.height) ? { fit45: true } : {}) } : { placement: 'feed', ok: true, manual: false })
    : { placement: 'feed', ok: false, manual: false, reason: one ? 'A feed post needs a picture. Use Reel for a video.' : 'A feed post is one picture. Pick one, or use Carousel.' })

  // Carousel: 2–10 items. Facebook multi-photo takes pictures only.
  const carouselProblem = platform === 'instagram' ? feedShapeProblem(worstFeedShape(media), true) : null
  if (media.length < 2 || media.length > 10) {
    out.push({ placement: 'carousel', ok: false, manual: false, reason: 'A carousel needs 2 to 10 approved files.' })
  } else if (platform === 'facebook_page' && !allImages) {
    out.push({ placement: 'carousel', ok: false, manual: false, reason: 'Facebook multi-photo posts take pictures only. The video would be left out, so pick pictures only or post the video as a Reel.' })
  } else if (carouselProblem) {
    // Fixable only when every picture that is too tall can be fitted and none is too wide.
    const fixable = media.every(m => m.kind !== 'image' || feedShape(m.width, m.height) !== 'too_wide')
      && media.some(m => m.kind === 'image' && canFit45(m.width, m.height))
      && media.every(m => m.kind !== 'image' || feedShape(m.width, m.height) !== 'too_tall' || canFit45(m.width, m.height))
    out.push({ placement: 'carousel', ok: false, manual: false, reason: carouselProblem, ...(fixable ? { fit45: true } : {}) })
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
