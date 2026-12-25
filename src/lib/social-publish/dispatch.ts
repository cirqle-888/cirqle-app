/**
 * The scheduled publisher. Runs every minute from the server (see
 * docs/social-publish.md for the trigger) and needs no employee online.
 *
 * Each delivery (one account + placement) moves through stages:
 *   queued → container → submitting → published
 * with `checking` when Meta may have accepted it but we could not confirm.
 * Every provider id is saved the moment it exists, and `submitting` is saved
 * BEFORE the request that makes anything public. So after a crash, a timeout
 * or a duplicate trigger the next run reconciles with Meta instead of posting
 * again. A lease expiring is never taken as proof that Meta failed.
 *
 * Gates rechecked at claim, before any provider call:
 *  - the approval this schedule rests on is still the current approval
 *    (messages.metadata.decision.at === source_approval_at),
 *  - the message and group are not deleted or cancelled,
 *  - the offer has not expired,
 *  - the account still belongs to this client, is connected and enabled,
 *  - the format is still automatic for this destination.
 */

import { approvalStillValid, accountState } from './resolve'
import { capabilityFor, capabilityFlagsFromEnv, type CapabilityFlags, type StoredContentType } from './capabilities'
import { composeCaption } from './copy'
import { localDate, DEFAULT_TIMEZONE } from './time'
import type {
  DeliveryPatch, DeliveryRow, DispatchStore, MediaSigner, PublishAdapter, PublishJob, ProviderIds, SignedMedia, StepResult,
} from './types'

/** Signed media links must outlive Meta's own processing of a long Reel. */
export const MEDIA_URL_SECONDS = 6 * 3600
export const LEASE_SECONDS = 270
export const MAX_ATTEMPTS = 3
export const MAX_CHECKS = 5
/** Instagram allows 100 API posts per account per 24 h; keep headroom. */
export const IG_DAILY_CAP = 90

export interface DispatchDeps {
  store: DispatchStore
  adapter: PublishAdapter
  signer: MediaSigner
  now: () => Date
  owner: string
  flags?: CapabilityFlags
  /** Stop claiming more work after this long (ms), so the run ends in time. */
  budgetMs?: number
  limit?: number
  perAccount?: number
}

export interface DispatchSummary {
  claimed: number
  published: number
  failed: number
  waiting: number
  needsReview: number
  manual: number
  outcomes: { id: string; result: string }[]
}

const retryDelaySeconds = (attempt: number) => [60, 300, 900][Math.min(attempt - 1, 2)]

export async function runDispatch(deps: DispatchDeps): Promise<DispatchSummary> {
  const started = deps.now().getTime()
  const summary: DispatchSummary = { claimed: 0, published: 0, failed: 0, waiting: 0, needsReview: 0, manual: 0, outcomes: [] }
  let error: string | null = null
  try {
    const claimed = await deps.store.claimDue({
      now: deps.now(), limit: deps.limit ?? 20, owner: deps.owner,
      leaseSeconds: LEASE_SECONDS, perAccount: deps.perAccount ?? 2,
    })
    summary.claimed = claimed.length
    for (const d of claimed) {
      if (deps.budgetMs && deps.now().getTime() - started > deps.budgetMs) {
        // Hand it straight back: the next minute picks it up.
        await deps.store.update(d.id, deps.owner, { lease_owner: null, lease_until: deps.now().toISOString() })
        continue
      }
      let result: string
      try {
        result = await processDelivery(deps, d)
      } catch (err) {
        // Unexpected local error: keep the lease (it expires) so the next run reconciles.
        result = `error:${err instanceof Error ? err.message : String(err)}`
      }
      summary.outcomes.push({ id: d.id, result })
      if (result === 'published') summary.published++
      else if (result === 'failed') summary.failed++
      else if (result === 'needs_review') summary.needsReview++
      else if (result === 'manual') summary.manual++
      else summary.waiting++
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  await deps.store.heartbeat({
    ranAt: deps.now().toISOString(), ok: !error, claimed: summary.claimed,
    published: summary.published, failed: summary.failed, waiting: summary.waiting,
    backlogAgeS: null, error,
  }).catch(() => undefined)
  if (error) throw new Error(error)
  return summary
}

/** Process one claimed delivery. Returns what happened, for the summary. */
export async function processDelivery(deps: DispatchDeps, d: DeliveryRow): Promise<string> {
  const { store, adapter, owner } = deps
  const now = deps.now()
  const flags = deps.flags ?? capabilityFlagsFromEnv()
  const release = (patch: DeliveryPatch) => store.update(d.id, owner, { lease_owner: null, lease_until: null, ...patch })
  const stage = d.dispatch_stage ?? 'queued'
  const pastSubmit = stage === 'submitting' || stage === 'checking'

  // 1. Is it still meant to go out? Only before anything was submitted:
  //    once Meta may have it, the honest answer comes from reconciling.
  if (!pastSubmit) {
    if (d.source_message_id) {
      const src = await store.sourceState(d)
      if (src.groupCancelled) { await release({ status: 'cancelled', dispatch_stage: null }); return 'cancelled' }
      if (src.messageDeleted || !approvalStillValid(src.decision, d.source_approval_at)) {
        await release({ status: 'needs_review', needs_review_reason: 'approval_changed', dispatch_stage: null,
          publish_error: 'The approval on this design changed. Review the design and confirm again.' })
        await store.notify(d, 'needs_review', 'Approval changed before the scheduled time')
        return 'needs_review'
      }
    }
    if (d.expires_on && localDate(now, d.timezone || DEFAULT_TIMEZONE) > d.expires_on) {
      await release({ status: 'needs_review', needs_review_reason: 'expired', dispatch_stage: null,
        publish_error: 'The offer in this design has ended, so it was not posted.' })
      await store.notify(d, 'needs_review', 'Offer ended before posting')
      return 'needs_review'
    }
  }

  // 2. The account, rechecked now.
  const account = d.account_id ? await store.account(d.account_id) : null
  if (!account) {
    await release({ status: 'failed', publish_error: 'The account is no longer connected to Cirqle.' })
    await store.notify(d, 'failed', 'Account missing')
    return 'failed'
  }
  const state = accountState(account, d.client_id)
  if (state !== 'ready' && !pastSubmit) {
    const msg = state === 'reconnect' ? 'Reconnect this account to publish.'
      : state === 'disabled' ? 'Publishing is switched off for this account.'
        : 'This account does not belong to this client.'
    await release({ status: 'failed', publish_error: msg })
    await store.notify(d, 'failed', msg)
    return 'failed'
  }

  // 3. Still an automatic format here?
  const ct = (d.content_type === 'video' ? 'reel' : d.content_type) as StoredContentType
  const cap = ['image', 'carousel', 'reel', 'story_image', 'story_video'].includes(ct) ? capabilityFor(account.platform, ct, flags) : null
  if (cap && !cap.auto && !pastSubmit) {
    await release({ status: 'manual_required', dispatch_stage: null, publish_error: null })
    await store.notify(d, 'manual', cap.reason ?? 'Manual posting required')
    return 'manual'
  }

  // 4. Fair use of the account's daily publishing quota.
  if (account.platform === 'instagram' && stage === 'queued' && (await store.publishedLast24h(account.id, now)) >= IG_DAILY_CAP) {
    await release({ status: d.status === 'publishing' ? 'publishing' : 'scheduled', lease_until: now.toISOString(),
      next_attempt_at: new Date(now.getTime() + 30 * 60000).toISOString(),
      publish_error: 'Instagram’s daily publishing limit for this account is reached. Waiting.' })
    return 'waiting'
  }

  // 5. Media: private files signed only now, valid through Meta's processing.
  const media: SignedMedia[] = []
  if (d.media_refs?.length) {
    for (const ref of d.media_refs) {
      const url = await deps.signer.sign(ref, MEDIA_URL_SECONDS)
      if (!url) {
        await release({ status: 'failed', publish_error: 'An approved file is no longer available. Pick another approved file or remove this destination.' })
        await store.notify(d, 'failed', 'File unavailable')
        return 'failed'
      }
      media.push({ url, kind: ref.kind, mime: ref.mime })
    }
  } else {
    for (const m of d.media ?? []) media.push({ url: m.url, kind: m.type, mime: m.mime })
  }

  const job: PublishJob = {
    delivery: d, account, media,
    text: cap && !cap.publishes.caption ? '' : composeCaption(d.caption, d.hashtags),
  }
  let ids: ProviderIds = { ...(d.provider_ids ?? {}) }

  if (stage === 'queued') {
    if (!(await store.update(d.id, owner, { dispatch_started_at: now.toISOString(), status: 'publishing' }))) return 'lost_lease'
  }

  // 6. Past submission: ask Meta what happened before doing anything else.
  let current = stage
  if (pastSubmit) {
    const r = await adapter.reconcile(job, ids).catch(() => ({ kind: 'unknown' as const }))
    if (r.kind === 'published') return finishPublished(deps, d, job, { kind: 'published', mediaId: r.mediaId, permalink: r.permalink, ids })
    if (r.kind === 'unknown') return checkingLater(deps, d, ids)
    // Definitely not out: resume from the container if one exists.
    current = ids.container_id || ids.video_id || ids.photo_ids ? 'container' : 'queued'
  }

  // 7. Do the work, saving every provider id as soon as it exists.
  let submitted = false
  const beforeSubmit = async () => {
    const ok = await store.update(d.id, owner, { dispatch_stage: 'submitting', provider_ids: ids })
    if (ok) submitted = true
    return ok
  }
  for (let i = 0; i < 8; i++) {
    let r: StepResult
    try {
      r = await adapter.step(job, current, ids, beforeSubmit)
    } catch (err) {
      r = { kind: 'unknown', error: err instanceof Error ? err.message : String(err), ids }
    }
    if (r.kind === 'progress') {
      ids = { ...ids, ...r.ids }
      current = r.stage
      if (!(await saveWithRetry(() => store.update(d.id, owner, { dispatch_stage: current, provider_ids: ids })))) return 'lost_lease'
      continue
    }
    if (r.kind === 'wait') {
      ids = { ...ids, ...r.ids }
      await store.update(d.id, owner, {
        status: 'publishing', dispatch_stage: r.stage, provider_ids: ids,
        lease_owner: null, lease_until: now.toISOString(),
        next_attempt_at: new Date(now.getTime() + r.retryInSeconds * 1000).toISOString(),
      })
      return 'processing'
    }
    if (r.kind === 'published') return finishPublished(deps, d, job, { ...r, ids: { ...ids, ...r.ids } })
    if (r.kind === 'unknown') {
      ids = { ...ids, ...r.ids }
      // Only unknown if we had reached submission; before that it is a plain retry.
      if (submitted || current === 'submitting') return checkingLater(deps, d, ids, r.error)
      return failOrRetry(deps, d, { kind: 'failed', error: r.error, retryable: true }, ids)
    }
    return failOrRetry(deps, d, r, ids)
  }
  return checkingLater(deps, d, ids)
}

async function saveWithRetry(fn: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    try { if (await fn()) return true; return false } catch { /* retry */ }
  }
  return false
}

async function finishPublished(deps: DispatchDeps, d: DeliveryRow, job: PublishJob, r: { mediaId: string; permalink?: string | null; ids: ProviderIds }): Promise<string> {
  const now = deps.now().toISOString()
  // Recorded first, still holding the lease. If this write fails the row stays
  // at `submitting`; the next run reconciles with Meta, finds the post and
  // records it. It never posts again.
  const patch: DeliveryPatch = {
    status: 'published', dispatch_stage: 'published', provider_ids: { ...r.ids, media_id: r.mediaId },
    external_media_id: r.mediaId, permalink: r.permalink ?? null, published_at: now, provider_confirmed_at: now,
    publish_error: null, next_attempt_at: null,
  }
  if (!(await saveWithRetry(() => deps.store.update(d.id, deps.owner, patch)))) return 'checking'
  // A failed first comment never republishes the media; it is only noted.
  let commentStatus: string | null = null
  if (d.first_comment?.trim() && job.text !== '') {
    commentStatus = (await deps.adapter.firstComment(job, r.mediaId).catch(() => false)) ? 'posted' : 'failed'
  }
  await deps.store.update(d.id, deps.owner, { comment_status: commentStatus, lease_owner: null, lease_until: null }).catch(() => false)
  await deps.store.notify(d, 'published', r.permalink ?? '').catch(() => undefined)
  return 'published'
}

async function checkingLater(deps: DispatchDeps, d: DeliveryRow, ids: ProviderIds, error?: string): Promise<string> {
  const now = deps.now()
  const checks = (d.check_attempts ?? 0) + 1
  if (checks > MAX_CHECKS) {
    await deps.store.update(d.id, deps.owner, {
      status: 'needs_review', dispatch_stage: 'checking', provider_ids: ids, check_attempts: checks,
      needs_review_reason: 'unconfirmed', lease_owner: null, lease_until: null,
      publish_error: 'Meta did not confirm whether this was posted. Check the account before retrying: it may already be live.',
    })
    await deps.store.notify(d, 'needs_review', 'Publication not confirmed')
    return 'needs_review'
  }
  await deps.store.update(d.id, deps.owner, {
    status: 'publishing', dispatch_stage: 'checking', provider_ids: ids, check_attempts: checks,
    lease_owner: null, lease_until: now.toISOString(),
    next_attempt_at: new Date(now.getTime() + 60_000 * checks).toISOString(),
    publish_error: error ? `Checking publication: ${error}` : 'Checking publication',
  })
  if (checks === 1) await deps.store.notify(d, 'checking', 'Checking publication').catch(() => undefined)
  return 'checking'
}

async function failOrRetry(deps: DispatchDeps, d: DeliveryRow, r: { error: string; retryable: boolean; authError?: boolean }, ids: ProviderIds): Promise<string> {
  const now = deps.now()
  const attempts = (d.publish_attempts ?? 0) + 1
  const giveUp = !r.retryable || r.authError || attempts >= MAX_ATTEMPTS
  if (r.authError && d.account_id) await deps.store.markAccountNeedsReauth(d.account_id, r.error).catch(() => undefined)
  await deps.store.update(d.id, deps.owner, {
    status: giveUp ? 'failed' : 'scheduled',
    // A container that never got published is safe to reuse on retry.
    dispatch_stage: giveUp ? null : (ids.container_id || ids.video_id ? 'container' : 'queued'),
    provider_ids: ids, publish_attempts: attempts, publish_error: r.error.slice(0, 500),
    lease_owner: null, lease_until: null,
    next_attempt_at: giveUp ? null : new Date(now.getTime() + retryDelaySeconds(attempts) * 1000).toISOString(),
  })
  if (giveUp) await deps.store.notify(d, 'failed', r.error).catch(() => undefined)
  return giveUp ? 'failed' : 'retry'
}
