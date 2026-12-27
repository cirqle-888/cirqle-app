/**
 * The real Meta adapter: Instagram (feed image, carousel, Reel, Story) and
 * Facebook Pages (photo, multi-photo, Reel, Story), as resumable steps for the
 * dispatcher (lib/social-publish/dispatch).
 *
 * Every request that makes something PUBLIC is sent with retries: 0 and only
 * after `beforeSubmit()` has recorded that we are about to submit. An HTTP
 * timeout on such a request is reported as `unknown`, never retried blindly:
 * the dispatcher reconciles first. Container and upload steps are not public
 * and may be retried.
 *
 * Flows (Graph API, version pinned in lib/integrations/meta/client.ts):
 *  IG  POST /{ig}/media → GET /{container}?fields=status_code → POST /{ig}/media_publish
 *      carousel: children with is_carousel_item, then media_type=CAROUSEL parent
 *      Reel: media_type=REELS (+ share_to_feed, cover_url); Story: media_type=STORIES
 *  FB  photo: POST /{page}/photos {url, message}
 *      multi-photo: POST /{page}/photos {published:false} each, then /{page}/feed attached_media
 *      text or link (Social calendar only): POST /{page}/feed {message, link}
 *      video (Social calendar only): POST /{page}/videos {file_url, description}
 *      Reel: POST /{page}/video_reels upload_phase=start → POST rupload.facebook.com
 *            (header file_url) → POST /{page}/video_reels upload_phase=finish video_state=PUBLISHED
 *      Story: /{page}/photo_stories {photo_id}; /{page}/video_stories start → upload → finish
 */

import { metaGraph, MetaApiError, redactTokens, META_API_VERSION } from '@/lib/integrations/meta/client'
import type { DispatchStage, ProviderIds, PublishAdapter, PublishJob, ReconcileResult, StepResult } from './types'

type Graph = <T = unknown>(path: string, options?: Parameters<typeof metaGraph>[1]) => Promise<T>

export interface MetaAdapterOptions {
  graph?: Graph
  fetchImpl?: typeof fetch
}

const PUBLIC = { retries: 0, timeoutMs: 60_000 } as const
const PREP = { retries: 2, timeoutMs: 60_000 } as const
/** Meta fetches the whole file inside this one request, so it gets longer. */
const PUBLIC_VIDEO = { retries: 0, timeoutMs: 120_000 } as const
const NO_MEDIA: StepResult = { kind: 'failed', error: 'No media to publish.', retryable: false }

function asFailure(err: unknown): StepResult {
  if (err instanceof MetaApiError) {
    return { kind: 'failed', error: redactTokens(err.message), retryable: err.isRateLimit || err.httpStatus >= 500, authError: err.isAuthError }
  }
  return { kind: 'failed', error: redactTokens(err instanceof Error ? err.message : String(err)), retryable: true }
}

/**
 * Meta answering "no" (a 4xx with its error) proves the request was refused.
 * A network error proves nothing, and neither does a 5xx: Meta's own servers
 * failing part-way can leave the post up. Both are reconciled, never resent.
 */
function afterSubmit(err: unknown, ids: ProviderIds): StepResult {
  if (err instanceof MetaApiError && err.httpStatus < 500) return asFailure(err)
  return { kind: 'unknown', error: redactTokens(err instanceof Error ? err.message : String(err)), ids }
}

export function createMetaAdapter(opts: MetaAdapterOptions = {}): PublishAdapter {
  const graph: Graph = opts.graph ?? (metaGraph as Graph)
  const fetchImpl = opts.fetchImpl ?? fetch

  async function permalinkOf(id: string, token: string, field: 'permalink' | 'permalink_url'): Promise<string | null> {
    try {
      const r = await graph<Record<string, string>>(id, { token, params: { fields: field }, retries: 1 })
      return r[field] ?? null
    } catch { return null }
  }

  async function rupload(videoId: string, token: string, fileUrl: string): Promise<void> {
    const res = await fetchImpl(`https://rupload.facebook.com/video-upload/${META_API_VERSION}/${videoId}`, {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, file_url: fileUrl },
    })
    const body = await res.json().catch(() => ({})) as { success?: boolean; error?: unknown }
    if (!res.ok || body.success === false) throw new MetaApiError(res.status, body)
  }

  // ── Instagram ──────────────────────────────────────────────────────────────
  async function igStep(job: PublishJob, stage: DispatchStage, ids: ProviderIds, beforeSubmit: () => Promise<boolean>): Promise<StepResult> {
    const ig = job.account.external_id
    const token = job.account.token as string
    const d = job.delivery
    const ct = d.content_type
    if (ct === 'text' || ct === 'link') {
      return { kind: 'failed', error: 'Instagram cannot take a post without a picture or a video.', retryable: false }
    }
    try {
      if (stage === 'queued') {
        if (ct === 'carousel') {
          if (!ids.child_ids) {
            const childIds: string[] = []
            for (const m of job.media) {
              const c = await graph<{ id: string }>(`${ig}/media`, {
                method: 'POST', token, ...PREP,
                body: m.kind === 'video' ? { media_type: 'VIDEO', video_url: m.url, is_carousel_item: true } : { image_url: m.url, is_carousel_item: true },
              })
              childIds.push(c.id)
            }
            return { kind: 'progress', stage: 'queued', ids: { child_ids: childIds.join(',') } }
          }
          for (const id of ids.child_ids.split(',')) {
            const s = await graph<{ status_code?: string }>(id, { token, params: { fields: 'status_code' }, retries: 1 })
            if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') return { kind: 'failed', error: `A carousel item could not be processed (${s.status_code}).`, retryable: false }
            if (s.status_code !== 'FINISHED') return { kind: 'wait', stage: 'queued', ids, retryInSeconds: 30 }
          }
          const parent = await graph<{ id: string }>(`${ig}/media`, {
            method: 'POST', token, ...PREP, body: { media_type: 'CAROUSEL', children: ids.child_ids, caption: job.text },
          })
          return { kind: 'progress', stage: 'container', ids: { container_id: parent.id } }
        }
        const m = job.media[0]
        if (!m) return NO_MEDIA
        let body: Record<string, string | boolean>
        if (ct === 'reel' || ct === 'video') {
          body = { media_type: 'REELS', video_url: m.url, caption: job.text, share_to_feed: d.share_to_feed !== false }
          if (d.cover_url) body.cover_url = d.cover_url
        } else if (ct === 'story_image' || ct === 'story_video') {
          body = m.kind === 'video' ? { media_type: 'STORIES', video_url: m.url } : { media_type: 'STORIES', image_url: m.url }
        } else {
          body = { image_url: m.url, caption: job.text }
          if (d.alt_text) body.alt_text = d.alt_text
        }
        const c = await graph<{ id: string }>(`${ig}/media`, { method: 'POST', token, ...PREP, body })
        return { kind: 'progress', stage: 'container', ids: { container_id: c.id } }
      }

      if (stage === 'container') {
        const cid = ids.container_id as string
        const s = await graph<{ status_code?: string; status?: string }>(cid, { token, params: { fields: 'status_code,status' }, retries: 1 })
        if (s.status_code === 'PUBLISHED') {
          // Published on an earlier run whose result was lost: reconcile, never publish twice.
          const r = await igReconcile(job, ids)
          return r.kind === 'published' ? { kind: 'published', mediaId: r.mediaId, permalink: r.permalink, ids } : { kind: 'unknown', error: 'Container already published', ids }
        }
        if (s.status_code === 'ERROR') return { kind: 'failed', error: `Instagram could not process the media: ${s.status ?? 'error'}`, retryable: false }
        if (s.status_code === 'EXPIRED') return { kind: 'failed', error: 'The prepared media expired before publishing. Retry to prepare it again.', retryable: false }
        if (s.status_code !== 'FINISHED') return { kind: 'wait', stage: 'container', ids, retryInSeconds: ct === 'reel' || ct === 'story_video' ? 45 : 20 }
        if (!(await beforeSubmit())) return { kind: 'failed', error: 'Lost the lease before publishing.', retryable: true }
        let published: { id: string }
        try {
          published = await graph<{ id: string }>(`${ig}/media_publish`, { method: 'POST', token, ...PUBLIC, body: { creation_id: cid } })
        } catch (err) { return afterSubmit(err, ids) }
        const permalink = await permalinkOf(published.id, token, 'permalink')
        return { kind: 'published', mediaId: published.id, permalink, ids: { media_id: published.id } }
      }
      return { kind: 'failed', error: `Unexpected stage ${stage}`, retryable: false }
    } catch (err) { return asFailure(err) }
  }

  async function igReconcile(job: PublishJob, ids: ProviderIds): Promise<ReconcileResult> {
    const token = job.account.token as string
    if (!ids.container_id) return { kind: 'unknown' }
    try {
      const s = await graph<{ status_code?: string }>(ids.container_id, { token, params: { fields: 'status_code' }, retries: 1 })
      if (s.status_code === 'FINISHED' || s.status_code === 'IN_PROGRESS') return { kind: 'not_published' }
      if (s.status_code !== 'PUBLISHED') return { kind: 'unknown' }
      if (ids.media_id) return { kind: 'published', mediaId: ids.media_id, permalink: await permalinkOf(ids.media_id, token, 'permalink') }
      // Find the media this container became: the newest item with our caption.
      const recent = await graph<{ data?: { id: string; caption?: string; permalink?: string }[] }>(`${job.account.external_id}/media`, {
        token, params: { fields: 'id,caption,permalink,timestamp', limit: 10 }, retries: 1,
      })
      const match = (recent.data ?? []).find(x => (x.caption ?? '') === job.text) ?? (job.text === '' ? recent.data?.[0] : undefined)
      return match ? { kind: 'published', mediaId: match.id, permalink: match.permalink ?? null } : { kind: 'published', mediaId: `container:${ids.container_id}`, permalink: null }
    } catch { return { kind: 'unknown' } }
  }

  // ── Facebook Page ──────────────────────────────────────────────────────────
  async function fbStep(job: PublishJob, stage: DispatchStage, ids: ProviderIds, beforeSubmit: () => Promise<boolean>): Promise<StepResult> {
    const page = job.account.external_id
    const token = job.account.token as string
    const ct = job.delivery.content_type
    try {
      // Words alone, or words with a link. Only the Social calendar makes
      // these; they went to the Page's feed before the dispatcher existed
      // and still do.
      if (ct === 'text' || ct === 'link') {
        const link = ct === 'link' ? (job.delivery.link_url ?? '').trim() : ''
        if (ct === 'link' && !link) return { kind: 'failed', error: 'This link post has no link. Add the link and schedule it again.', retryable: false }
        if (ct === 'text' && !job.text.trim()) return { kind: 'failed', error: 'There is nothing to post: this text post is empty.', retryable: false }
        if (!(await beforeSubmit())) return { kind: 'failed', error: 'Lost the lease before publishing.', retryable: true }
        let res: { id: string }
        try {
          res = await graph(`${page}/feed`, { method: 'POST', token, ...PUBLIC, body: { message: job.text, ...(link ? { link } : {}) } })
        } catch (err) { return afterSubmit(err, ids) }
        return { kind: 'published', mediaId: res.id, permalink: await permalinkOf(res.id, token, 'permalink_url'), ids: { media_id: res.id } }
      }

      if (ct === 'image') {
        const m = job.media[0]
        if (!m) return NO_MEDIA
        if (!(await beforeSubmit())) return { kind: 'failed', error: 'Lost the lease before publishing.', retryable: true }
        let res: { id: string; post_id?: string }
        try {
          res = await graph(`${page}/photos`, { method: 'POST', token, ...PUBLIC, body: { url: m.url, message: job.text } })
        } catch (err) { return afterSubmit(err, ids) }
        const id = res.post_id || res.id
        return { kind: 'published', mediaId: id, permalink: await permalinkOf(id, token, 'permalink_url'), ids: { media_id: id } }
      }

      // A Page video from the Social calendar: any shape and length, given to
      // Facebook as a link. Not a Reel (9:16, 3 to 90 seconds), which is what
      // "reel" means below and what chat makes.
      if (ct === 'video') {
        const m = job.media[0]
        if (!m) return NO_MEDIA
        if (!(await beforeSubmit())) return { kind: 'failed', error: 'Lost the lease before publishing.', retryable: true }
        let res: { id: string }
        try {
          res = await graph(`${page}/videos`, { method: 'POST', token, ...PUBLIC_VIDEO, body: { file_url: m.url, description: job.text } })
        } catch (err) { return afterSubmit(err, ids) }
        return { kind: 'published', mediaId: res.id, permalink: await permalinkOf(res.id, token, 'permalink_url'), ids: { media_id: res.id } }
      }

      if (ct === 'carousel' || ct === 'story_image') {
        if (stage === 'queued') {
          const photoIds: string[] = []
          const pics = ct === 'carousel' ? job.media.filter(m => m.kind === 'image') : job.media.slice(0, 1)
          if (ct === 'carousel' && pics.length !== job.media.length) return { kind: 'failed', error: 'Facebook multi-photo posts take pictures only.', retryable: false }
          for (const m of pics) {
            const p = await graph<{ id: string }>(`${page}/photos`, { method: 'POST', token, ...PREP, body: { url: m.url, published: false } })
            photoIds.push(p.id)
          }
          return { kind: 'progress', stage: 'container', ids: { photo_ids: photoIds.join(',') } }
        }
        if (!(await beforeSubmit())) return { kind: 'failed', error: 'Lost the lease before publishing.', retryable: true }
        const photoIds = (ids.photo_ids ?? '').split(',').filter(Boolean)
        let res: { id?: string; post_id?: string }
        try {
          res = ct === 'carousel'
            ? await graph(`${page}/feed`, { method: 'POST', token, ...PUBLIC, body: { message: job.text, attached_media: photoIds.map(id => ({ media_fbid: id })) } })
            : await graph(`${page}/photo_stories`, { method: 'POST', token, ...PUBLIC, body: { photo_id: photoIds[0] } })
        } catch (err) { return afterSubmit(err, ids) }
        const id = (res.post_id || res.id) as string
        return { kind: 'published', mediaId: id, permalink: ct === 'carousel' ? await permalinkOf(id, token, 'permalink_url') : null, ids: { media_id: id } }
      }

      if (ct === 'reel' || ct === 'story_video') {
        const edge = ct === 'story_video' ? 'video_stories' : 'video_reels'
        if (stage === 'queued') {
          const m = job.media[0]
          if (!m) return NO_MEDIA
          const start = await graph<{ video_id: string }>(`${page}/${edge}`, { method: 'POST', token, ...PREP, body: { upload_phase: 'start' } })
          await rupload(start.video_id, token, m.url)
          return { kind: 'progress', stage: 'container', ids: { video_id: start.video_id } }
        }
        if (!(await beforeSubmit())) return { kind: 'failed', error: 'Lost the lease before publishing.', retryable: true }
        let res: { success?: boolean; post_id?: string }
        try {
          res = await graph(`${page}/${edge}`, {
            method: 'POST', token, ...PUBLIC,
            body: edge === 'video_reels'
              ? { upload_phase: 'finish', video_id: ids.video_id, video_state: 'PUBLISHED', description: job.text }
              : { upload_phase: 'finish', video_id: ids.video_id },
          })
        } catch (err) { return afterSubmit(err, ids) }
        if (res.success === false) return { kind: 'failed', error: 'Facebook refused the video.', retryable: false }
        const id = res.post_id || (ids.video_id as string)
        return { kind: 'published', mediaId: id, permalink: edge === 'video_reels' ? await permalinkOf(ids.video_id as string, token, 'permalink_url') : null, ids: { media_id: id } }
      }
      return { kind: 'failed', error: `Facebook Pages cannot take "${ct}" here.`, retryable: false }
    } catch (err) { return asFailure(err) }
  }

  async function fbReconcile(job: PublishJob, ids: ProviderIds): Promise<ReconcileResult> {
    const token = job.account.token as string
    try {
      if (ids.media_id) return { kind: 'published', mediaId: ids.media_id }
      if (ids.video_id) {
        const v = await graph<{ status?: { video_status?: string; publishing_phase?: { status?: string } }; permalink_url?: string }>(ids.video_id, {
          token, params: { fields: 'status,permalink_url' }, retries: 1,
        })
        const phase = v.status?.publishing_phase?.status
        if (phase === 'complete' || v.status?.video_status === 'ready') return { kind: 'published', mediaId: ids.video_id, permalink: v.permalink_url ?? null }
        if (phase === 'not_started') return { kind: 'not_published' }
        return { kind: 'unknown' }
      }
      // A photo or multi-photo post: look for it among the newest Page posts.
      const recent = await graph<{ data?: { id: string; message?: string; permalink_url?: string }[] }>(`${job.account.external_id}/published_posts`, {
        token, params: { fields: 'id,message,permalink_url,created_time', limit: 10 }, retries: 1,
      })
      const match = job.text ? (recent.data ?? []).find(p => (p.message ?? '') === job.text) : undefined
      return match ? { kind: 'published', mediaId: match.id, permalink: match.permalink_url ?? null } : { kind: 'unknown' }
    } catch { return { kind: 'unknown' } }
  }

  return {
    async step(job, stage, ids, beforeSubmit) {
      if (!job.account.token) return { kind: 'failed', error: 'No usable access token. Reconnect the Meta account.', retryable: false, authError: true }
      return job.account.platform === 'instagram' ? igStep(job, stage, ids, beforeSubmit) : fbStep(job, stage, ids, beforeSubmit)
    },
    async reconcile(job, ids) {
      if (!job.account.token) return { kind: 'unknown' }
      return job.account.platform === 'instagram' ? igReconcile(job, ids) : fbReconcile(job, ids)
    },
    async firstComment(job, mediaId) {
      if (job.account.platform !== 'instagram' || !job.delivery.first_comment?.trim() || !job.account.token) return false
      try {
        await graph(`${mediaId}/comments`, { method: 'POST', token: job.account.token, ...PUBLIC, body: { message: job.delivery.first_comment.trim() } })
        return true
      } catch { return false }
    },
  }
}
