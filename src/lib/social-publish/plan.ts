/**
 * Turns what the person chose in the Schedule sheet into the exact deliveries
 * that will be created: one per account and placement. Pure, so the sheet
 * footer ("Schedule 2 posts + 1 Story · Today 7:30 PM IST") and the server
 * build their numbers from the same function and can never disagree.
 */

import {
  capabilityFor, contentTypeFor, placementOptions,
  type CapabilityFlags, type MediaFacts, type Placement, type Platform, type StoredContentType,
} from './capabilities'
import { checkCopy, normalizeHashtags } from './copy'
import { canFit45, clampY, fittedSize } from './fit'
import { checkWhen, formatWhen, WHEN_PROBLEM_TEXT } from './time'

export interface AccountChoice {
  id: string
  platform: Platform
  label: string
}

export interface MediaChoice extends MediaFacts {
  attachmentId: string
}

export interface TargetChoice {
  accountId: string
  placement: Placement
  /** Different time for this one destination. */
  at?: string | null
  /** Own wording for this one destination; else the shared text. */
  caption?: string | null
  hashtags?: string | null
  /** A separate approved file for a Story, by attachment id. */
  storyAttachmentId?: string | null
}

export interface BatchChoice {
  targets: TargetChoice[]
  at: string | null
  timezone: string
  caption: string
  hashtags: string
  altText?: string | null
  firstComment?: string | null
  shareToFeed?: boolean
  /** The offer's last day (client-local date). Nothing is posted after it. */
  expiresOn?: string | null
  /**
   * "Fit to 4:5": per picture (attachment id), where the 4:5 crop sits, 0 = keep
   * the top … 1 = keep the bottom (lib/social-publish/fit). Applies to feed
   * posts and carousels on every platform, so Instagram and Facebook show the
   * same picture; Stories keep the whole design.
   */
  fit?: Record<string, number> | null
}

export interface PlannedDelivery {
  accountId: string
  platform: Platform
  placement: Placement
  contentType: StoredContentType
  attachmentIds: string[]
  at: string | null
  caption: string | null
  hashtags: string | null
  firstComment: string | null
  altText: string | null
  shareToFeed: boolean
  /** The 4:5 crop of each picture that gets one (attachment id → y); null when none. */
  fit: Record<string, number> | null
  /** No API for this one here: a reminder with the file at the time. */
  manual: boolean
  copyOnly: string[]
}

export interface PlanProblem { accountId?: string; placement?: Placement; message: string }

export interface BatchPlan {
  deliveries: PlannedDelivery[]
  problems: PlanProblem[]
  warnings: string[]
  /** "Schedule 2 posts + 1 Story". */
  actionLabel: string
  /** "Today 7:30 PM IST". */
  whenLabel: string | null
  counts: { posts: number; stories: number; manual: number }
}

export function planBatch(input: {
  choice: BatchChoice
  accounts: AccountChoice[]
  media: MediaChoice[]
  flags: CapabilityFlags
  now: Date
  mode: 'schedule' | 'publish_now' | 'draft'
  expiresOn?: string | null
}): BatchPlan {
  const { choice, accounts, media, flags, now, mode } = input
  const byId = new Map(accounts.map(a => [a.id, a]))
  const mediaById = new Map(media.map(m => [m.attachmentId, m]))
  const problems: PlanProblem[] = []
  const warnings: string[] = []
  const deliveries: PlannedDelivery[] = []
  const seen = new Set<string>()

  if (choice.targets.length === 0) problems.push({ message: 'Pick at least one account.' })

  for (const t of choice.targets) {
    const account = byId.get(t.accountId)
    if (!account) { problems.push({ accountId: t.accountId, message: 'That account is not one of this client’s connected accounts.' }); continue }
    const key = `${t.accountId}:${t.placement}`
    if (seen.has(key)) continue
    seen.add(key)

    // The files this delivery uses: a separate approved Story file when given.
    let files = media
    if (t.placement === 'story' && t.storyAttachmentId) {
      const s = mediaById.get(t.storyAttachmentId)
      if (!s) { problems.push({ accountId: t.accountId, placement: t.placement, message: 'The Story file is not one of the approved files.' }); continue }
      files = [s]
    } else if (t.placement !== 'carousel') {
      files = media.slice(0, 1)
    }
    // Fit to 4:5: the planner sees the cropped size, as Meta will.
    let fit: Record<string, number> | null = null
    if ((t.placement === 'feed' || t.placement === 'carousel') && choice.fit) {
      files = files.map(f => {
        const y = choice.fit![f.attachmentId]
        if (f.kind !== 'image' || y == null || !canFit45(f.width, f.height)) return f
        fit = { ...(fit ?? {}), [f.attachmentId]: clampY(y) }
        return { ...f, ...fittedSize(f.width, f.height, true) }
      })
    }
    const opt = placementOptions(account.platform, files, flags).find(o => o.placement === t.placement)
    if (!opt || !opt.ok) {
      problems.push({ accountId: t.accountId, placement: t.placement, message: `${account.label}: ${opt?.reason ?? 'This format is not available.'}` })
      continue
    }
    const kind = files[0]?.kind ?? 'image'
    const contentType = contentTypeFor(t.placement, kind)
    const cap = capabilityFor(account.platform, contentType, flags)
    const caption = (t.caption ?? choice.caption ?? '').trim()
    const hashtags = normalizeHashtags(t.hashtags ?? choice.hashtags)
    if (cap.publishes.caption) {
      const check = checkCopy(account.platform, caption, hashtags)
      for (const e of check.errors) problems.push({ accountId: t.accountId, placement: t.placement, message: `${account.label}: ${e}` })
      for (const w of check.warnings) warnings.push(`${account.label}: ${w}`)
    }
    const copyOnly: string[] = []
    if (!cap.publishes.caption && caption) copyOnly.push('caption')
    if (!cap.publishes.firstComment && choice.firstComment?.trim()) copyOnly.push('first comment')
    if (!cap.publishes.altText && choice.altText?.trim()) copyOnly.push('alt text')

    const at = mode === 'publish_now' ? now.toISOString() : (t.at || choice.at)
    if (mode === 'schedule') {
      if (!at) problems.push({ message: 'Pick a time.' })
      else {
        const p = checkWhen(at, now, { tz: choice.timezone, expiresOn: input.expiresOn })
        if (p) problems.push({ accountId: t.accountId, placement: t.placement, message: WHEN_PROBLEM_TEXT[p] })
      }
    }

    deliveries.push({
      accountId: account.id, platform: account.platform, placement: t.placement, contentType,
      attachmentIds: files.map(f => f.attachmentId),
      at: mode === 'draft' ? (at ?? null) : at,
      caption: cap.publishes.caption ? caption || null : caption || null,
      hashtags: cap.publishes.caption ? hashtags || null : null,
      firstComment: cap.publishes.firstComment ? choice.firstComment?.trim() || null : null,
      altText: cap.publishes.altText ? choice.altText?.trim() || null : null,
      shareToFeed: choice.shareToFeed !== false,
      fit,
      manual: !cap.auto,
      copyOnly,
    })
  }

  const posts = deliveries.filter(d => d.placement !== 'story' && !d.manual).length
  const stories = deliveries.filter(d => d.placement === 'story' && !d.manual).length
  const manual = deliveries.filter(d => d.manual).length
  const parts: string[] = []
  if (posts) parts.push(`${posts} ${posts === 1 ? 'post' : 'posts'}`)
  if (stories) parts.push(`${stories} ${stories === 1 ? 'Story' : 'Stories'}`)
  if (manual) parts.push(`${manual} manual`)
  const verb = mode === 'publish_now' ? 'Publish' : mode === 'draft' ? 'Save' : 'Schedule'
  const times = [...new Set(deliveries.map(d => d.at).filter(Boolean) as string[])]
  const whenLabel = mode === 'publish_now' ? 'now' : times.length === 1 ? formatWhen(new Date(times[0]), choice.timezone, now) : times.length > 1 ? `${times.length} times` : null
  return {
    deliveries, problems, warnings,
    actionLabel: parts.length ? `${verb} ${parts.join(' + ')}` : verb,
    whenLabel,
    counts: { posts, stories, manual },
  }
}
