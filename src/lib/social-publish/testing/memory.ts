/**
 * In-memory stand-ins for tests: the publish repository, the dispatch store,
 * a media signer, and a fake Meta Graph that behaves like the real one
 * (containers that take time, ids, errors) and records every call.
 * Synthetic data only. Never imported by app code.
 */

import { MetaApiError } from '@/lib/integrations/meta/client'
import { IG_FEED_MAX_RATIO, IG_FEED_MIN_RATIO } from '../capabilities'
import { groupIsDone } from '../group-state'
import { preparePicture, type PictureFiles } from '../rendition'
import type { AccountRow } from '../resolve'
import type {
  DeliveryInsert, DeliveryView, GroupRow, MessageContext, PublishRepo,
} from '../service'
import type { DeliveryPatch, DeliveryRow, DispatchAccount, DispatchStore, Heartbeat, MediaSigner } from '../types'

export class FakeClock {
  t: number
  constructor(iso: string) { this.t = Date.parse(iso) }
  now = () => new Date(this.t)
  advance(ms: number) { this.t += ms }
  set(iso: string) { this.t = Date.parse(iso) }
}

type Row = DeliveryRow & DeliveryView & Record<string, unknown>

export class MemoryDb {
  messages = new Map<string, { id: string; conversation_id: string; sender_id: string | null; metadata: Record<string, unknown>; deleted_at: string | null }>()
  contexts = new Map<string, Omit<MessageContext, 'message'>>()
  members = new Set<string>()           // `${conversationId}:${employeeId}`
  clients = new Map<string, { name: string; country: string | null }>()
  /** Cirqle's own brands: id → name. */
  brands = new Map<string, string>()
  /** clients.own_brand_id: in-house client id → the brand it stands for. */
  ownBrandOf = new Map<string, string>()
  accounts = new Map<string, AccountRow & { external_id: string; token: string | null }>()
  presets = new Map<string, Record<string, unknown>>()
  slotsBy = new Map<string, { weekday: number; time: string }[]>()
  groups = new Map<string, GroupRow>()
  posts = new Map<string, Row>()
  heartbeats: Heartbeat[] = []
  notices: { id: string; outcome: string; detail: string }[] = []
  /** The account's media list, as the Feed grid reads it. */
  mediaList: { postId: string; accountId: string | null; contentType: string; mediaId: string; permalink: string | null; text: string }[] = []
  /** The next writes to the media list fail, as when the database is briefly away. */
  failMediaList = 0
  failNextUpdate = 0
  private seq = 0
  id(prefix: string) { return `${prefix}-${++this.seq}` }

  /** Mimics the DB trigger on messages: a changed decision stops old pending rows. */
  setDecision(messageId: string, decision: Record<string, unknown> | null) {
    const m = this.messages.get(messageId)!
    const meta = { ...m.metadata }
    if (decision) meta.decision = decision
    else delete meta.decision
    m.metadata = meta
    for (const p of this.posts.values()) {
      if (p.source_message_id !== messageId) continue
      if (!['draft', 'awaiting_approval', 'approved', 'scheduled', 'manual_required'].includes(p.status)) continue
      const same = decision && decision.status === 'approved' && p.source_approval_at && Date.parse(String(decision.at)) === Date.parse(p.source_approval_at)
      if (!same) { p.status = 'needs_review'; p.needs_review_reason = 'approval_changed' }
    }
    for (const g of this.groups.values()) {
      if (g.message_id !== messageId || !['draft', 'awaiting_approval', 'scheduled'].includes(g.status)) continue
      const same = decision && decision.status === 'approved' && g.approval_at && Date.parse(String(decision.at)) === Date.parse(g.approval_at)
      if (!same) g.status = 'needs_review'
    }
  }
}

export function memoryRepo(db: MemoryDb, clock: FakeClock): PublishRepo {
  const view = (p: Row): DeliveryView => ({
    id: p.id, group_id: p.group_id, account_id: p.account_id, content_type: p.content_type, status: p.status,
    scheduled_at: p.scheduled_at, published_at: (p.published_at as string) ?? null, permalink: (p.permalink as string) ?? null,
    publish_error: (p.publish_error as string) ?? null, dispatch_stage: p.dispatch_stage, needs_review_reason: (p.needs_review_reason as string) ?? null,
  })
  return {
    async messageContext(id) {
      const m = db.messages.get(id)
      const c = db.contexts.get(id)
      return m && c ? { message: m, ...c } : null
    },
    async isMember(c, e) { return db.members.has(`${c}:${e}`) },
    async clientName(id) { return db.clients.get(id) ?? null },
    async accountsForClient(id) { return [...db.accounts.values()].filter(a => a.client_id === id) },
    async accountsForBrand(id) { return [...db.accounts.values()].filter(a => a.owner_type === 'cirqle' && a.brand_id === id) },
    async ownBrandOfClient(id) { return db.ownBrandOf.get(id) ?? null },
    async inHouseClientOfBrand(id) { return [...db.ownBrandOf.entries()].find(([, b]) => b === id)?.[0] ?? null },
    async brandName(id) { return db.brands.get(id) ?? null },
    async preset(id) { return (db.presets.get(id) as never) ?? null },
    async slots(id) { return db.slotsBy.get(id) ?? [] },
    async groupsForMessage(id) { return [...db.groups.values()].filter(g => g.message_id === id) },
    async groupByCommand(k) { return [...db.groups.values()].find(g => g.command_key === k) ?? null },
    async group(id) { return db.groups.get(id) ?? null },
    async deliveries(ids) { return [...db.posts.values()].filter(p => p.group_id && ids.includes(p.group_id)).map(view) },
    async insertGroup(g) {
      // The partial unique index: one open intent per message + approval.
      const clash = [...db.groups.values()].find(x => x.message_id === g.message_id && x.approval_at === g.approval_at
        && ['draft', 'awaiting_approval', 'scheduled'].includes(x.status) && !x.repost_of && !g.repost_of)
      if (clash) throw new Error('duplicate key value violates unique constraint "social_publish_groups_open_uq"')
      const row = { ...g, id: db.id('grp'), updated_at: clock.now().toISOString() } as GroupRow
      db.groups.set(row.id, row)
      return row
    },
    async updateGroup(id, expected, patch) {
      const g = db.groups.get(id)
      if (!g || g.updated_at !== expected) return null
      clock.advance(1)
      Object.assign(g, patch, { updated_at: clock.now().toISOString() })
      return g
    },
    async insertDeliveries(rows: DeliveryInsert[]) {
      const out: { id: string }[] = []
      for (const r of rows) {
        if ([...db.posts.values()].some(p => p.idempotency_key === r.idempotency_key)) throw new Error('duplicate idempotency_key')
        const id = db.id('post')
        db.posts.set(id, {
          ...r, id, publish_attempts: 0, check_attempts: 0, lease_owner: null, lease_until: null, version: 0,
          external_media_id: null, provider_ids: null, deleted_at: null, published_at: null, permalink: null,
          publish_error: null, next_attempt_at: null, needs_review_reason: null,
        } as unknown as Row)
        out.push({ id })
      }
      return out
    },
    async cancelPending(groupId) {
      const stuck: string[] = []
      for (const p of db.posts.values()) {
        if (p.group_id !== groupId) continue
        if (['draft', 'awaiting_approval', 'scheduled', 'needs_review', 'manual_required', 'failed'].includes(p.status)) p.status = 'cancelled'
        else if (p.status === 'publishing') stuck.push(p.id)
      }
      return stuck
    },
    async updateDelivery(id, expect, patch) {
      const p = db.posts.get(id)
      if (!p || !expect.includes(p.status)) return false
      Object.assign(p, patch)
      return true
    },
    async delivery(id) {
      const p = db.posts.get(id)
      return p ? { ...view(p), client_id: p.client_id, source_message_id: p.source_message_id } : null
    },
  }
}

export function memoryDispatchStore(db: MemoryDb): DispatchStore {
  return {
    async claimDue({ now, limit, owner, leaseSeconds, perAccount }) {
      const t = now.getTime()
      const due = [...db.posts.values()].filter(p => !p.deleted_at && p.account_id
        && (!p.next_attempt_at || Date.parse(String(p.next_attempt_at)) <= t)
        && ((p.status === 'scheduled' && p.scheduled_at && Date.parse(p.scheduled_at) <= t && !p.external_media_id)
          || (p.status === 'publishing' && p.lease_until && Date.parse(p.lease_until) < t)))
        .sort((a, b) => Date.parse(a.scheduled_at ?? '') - Date.parse(b.scheduled_at ?? ''))
      const perAcc = new Map<string, number>()
      const picked: Row[] = []
      for (const p of due) {
        const n = perAcc.get(p.account_id as string) ?? 0
        if (n >= perAccount) continue
        perAcc.set(p.account_id as string, n + 1)
        picked.push(p)
        if (picked.length >= limit) break
      }
      for (const p of picked) {
        p.status = 'publishing'
        p.dispatch_stage = p.dispatch_stage ?? 'queued'
        p.lease_owner = owner
        p.lease_until = new Date(t + leaseSeconds * 1000).toISOString()
        p.version += 1
      }
      return picked.map(p => ({ ...p }))
    },
    async sourceState(d) {
      const m = db.messages.get(d.source_message_id as string)
      const g = d.group_id ? db.groups.get(d.group_id) : null
      return { decision: (m?.metadata.decision as never) ?? null, messageDeleted: !m || !!m.deleted_at, groupCancelled: g?.status === 'cancelled' }
    },
    async account(id) {
      const a = db.accounts.get(id)
      return a ? ({ ...a } as DispatchAccount) : null
    },
    async update(id, owner, patch: DeliveryPatch) {
      if (db.failNextUpdate > 0) { db.failNextUpdate--; throw new Error('database write failed') }
      const p = db.posts.get(id)
      if (!p || p.lease_owner !== owner) return false
      Object.assign(p, patch)
      return true
    },
    async publishedLast24h(accountId, now) {
      return [...db.posts.values()].filter(p => p.account_id === accountId && p.status === 'published'
        && p.published_at && now.getTime() - Date.parse(String(p.published_at)) < 86400000).length
    },
    async markAccountNeedsReauth(id) { const a = db.accounts.get(id); if (a) a.status = 'needs_reauth' },
    async heartbeat(h) { db.heartbeats.push(h) },
    async notify(d, outcome, detail) {
      db.notices.push({ id: d.id, outcome, detail })
      // As the real store does: the group is done once every live delivery is out.
      if (outcome === 'published' && d.group_id) {
        const group = db.groups.get(d.group_id)
        const statuses = [...db.posts.values()].filter(p => p.group_id === d.group_id).map(p => String(p.status))
        if (group && groupIsDone(statuses)) group.status = 'done'
      }
    },
    async recordPublished(d, r) {
      if (db.failMediaList > 0) { db.failMediaList--; throw new Error('connection reset') }
      db.mediaList.push({ postId: d.id, accountId: d.account_id, contentType: d.content_type, mediaId: r.mediaId, permalink: r.permalink, text: r.text })
    },
  }
}

/** Stored files by path, for tests where the bytes matter. Reads and writes can be made to fail. */
export function memoryFiles(stored: Map<string, Buffer>): PictureFiles & { reads: string[]; written: string[]; failReads: number; failWrites: number } {
  const files = {
    reads: [] as string[], written: [] as string[], failReads: 0, failWrites: 0,
    async read(path: string) {
      files.reads.push(path)
      if (files.failReads > 0) { files.failReads--; return { ok: false as const, reason: 'error' as const } }
      const data = stored.get(path)
      return data ? { ok: true as const, data } : { ok: false as const, reason: 'gone' as const }
    },
    async write(path: string, data: Buffer) {
      if (files.failWrites > 0) { files.failWrites--; return false }
      stored.set(path, data)
      files.written.push(path)
      return true
    },
  }
  return files
}

/** The path a signed test link points at. */
export function pathOfSignedUrl(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1))
}

/**
 * Signs test links. Given `files`, pictures are prepared for real before
 * signing (lib/social-publish/rendition, on those in-memory files); without
 * them the stored file is linked as it is.
 */
export function memorySigner(missing: Set<string> = new Set(), files?: PictureFiles): MediaSigner & { signed: { path: string; seconds: number }[] } {
  const signed: { path: string; seconds: number }[] = []
  return {
    signed,
    async sign(ref, seconds) {
      if (missing.has(ref.attachmentId)) return null
      signed.push({ path: ref.storagePath, seconds })
      return `https://signed.test/${encodeURIComponent(ref.storagePath)}?exp=${seconds}`
    },
    ...(files ? { prepare: (ref: Parameters<NonNullable<MediaSigner['prepare']>>[0]) => preparePicture(files, ref) } : {}),
  }
}

export interface GraphCall { path: string; method: string; body?: Record<string, unknown>; params?: Record<string, unknown> }

/**
 * A fake Meta that keeps state: containers finish after `processingPolls`
 * status checks, publishing returns ids, and failures can be injected.
 */
export class FakeMeta {
  calls: GraphCall[] = []
  rupload: { videoId: string; fileUrl: string }[] = []
  containers = new Map<string, { polls: number; status: string; published?: string; caption?: string }>()
  published: { id: string; account: string; kind: string; caption?: string }[] = []
  processingPolls = 2
  /** Throw a network error AFTER Meta accepted the next public request. */
  dropNextPublishResponse = false
  /** Answer the next public request with a 500 AFTER Meta has put the post up. */
  serverErrorAfterNextPublish = false
  /** Answer the next call with an expired-token error. */
  expireToken = false
  failCommentWith: Error | null = null
  /**
   * The file behind a picture link. When set, the fake fetches each picture
   * the way Meta does and refuses what Meta's documentation says it refuses:
   * Instagram takes JPEG only, up to 8 MB, and in the feed 4:5 to 1.91:1;
   * Facebook Page photos take JPEG, BMP, PNG, GIF or TIFF up to 4 MB.
   */
  fileAt: ((url: string) => Buffer | undefined) | null = null
  private n = 1000

  private async checkPicture(url: string, where: 'ig_feed' | 'ig_story' | 'fb'): Promise<void> {
    if (!this.fileAt) return
    const bytes = this.fileAt(url)
    const refuse = (message: string, code: number, subcode: number) => new MetaApiError(400, { error: { message, code, error_subcode: subcode, type: 'OAuthException' } })
    if (!bytes) throw refuse('Media download has failed. The media URI doesn\'t meet our requirements.', 9004, 2207052)
    const sharp = (await import('sharp')).default
    const m = await sharp(bytes).metadata().catch(() => null)
    if (where === 'fb') {
      if (!m || !['jpeg', 'png', 'gif', 'tiff'].includes(String(m.format)) || bytes.length > 4_000_000) {
        throw refuse('Your photos couldn\'t be uploaded. Photos should be less than 4 MB and saved as JPG, PNG, GIF or TIFF files.', 324, 2069019)
      }
      return
    }
    if (!m || m.format !== 'jpeg') throw refuse('Only photo or video can be accepted as media type.', 9004, 2207052)
    if (bytes.length > 8_000_000) throw refuse('The image is too large to download. It should be less than 8 MiB.', 36000, 2207004)
    const shown = m.autoOrient ?? { width: m.width, height: m.height }
    const ratio = shown.width / shown.height
    if (where === 'ig_feed' && (ratio < IG_FEED_MIN_RATIO || ratio > IG_FEED_MAX_RATIO)) {
      throw refuse(`The submitted image with aspect ratio ('${shown.width}/${shown.height}',) cannot be published. Please submit an image with a valid aspect ratio.`, 36003, 2207009)
    }
  }

  graph = async <T>(path: string, opts: { method?: string; body?: Record<string, unknown>; params?: Record<string, unknown> } = {}): Promise<T> => {
    const method = opts.method ?? 'GET'
    this.calls.push({ path, method, body: opts.body, params: opts.params })
    if (this.expireToken) { this.expireToken = false; throw new MetaApiError(400, { error: { message: 'Error validating access token: Session has expired', code: 190 } }) }
    const id = () => String(++this.n)
    const parts = path.split('/')
    if (method === 'GET') {
      const c = this.containers.get(parts[0])
      if (c && opts.params?.fields && String(opts.params.fields).includes('status_code')) {
        if (c.status === 'IN_PROGRESS' && ++c.polls >= this.processingPolls) c.status = 'FINISHED'
        else if (c.status === 'IN_PROGRESS' && this.processingPolls <= 0) c.status = 'FINISHED'
        return { status_code: c.status } as T
      }
      if (parts[1] === 'media') return { data: this.published.filter(p => p.account === parts[0]).reverse().map(p => ({ id: p.id, caption: p.caption ?? '', permalink: `https://instagram.test/p/${p.id}` })) } as T
      if (parts[1] === 'published_posts') return { data: this.published.filter(p => p.account === parts[0]).reverse().map(p => ({ id: p.id, message: p.caption ?? '' })) } as T
      if (opts.params?.fields === 'permalink') return { permalink: `https://instagram.test/p/${parts[0]}` } as T
      if (opts.params?.fields === 'permalink_url') return { permalink_url: `https://facebook.test/${parts[0]}` } as T
      if (String(opts.params?.fields).includes('status')) return { status: { publishing_phase: { status: 'complete' } } } as T
      return {} as T
    }
    const b = opts.body ?? {}
    const edge = parts[1]
    const acc = parts[0]
    const publicCall = (kind: string, caption?: string): string => {
      const pid = id()
      this.published.push({ id: pid, account: acc, kind, caption })
      if (this.dropNextPublishResponse) { this.dropNextPublishResponse = false; throw new Error('Meta API request failed: socket hang up') }
      if (this.serverErrorAfterNextPublish) { this.serverErrorAfterNextPublish = false; throw new MetaApiError(500, { error: { message: 'An unknown error has occurred.', code: 1, type: 'OAuthException' } }) }
      return pid
    }
    if (edge === 'media') {
      if (b.image_url) await this.checkPicture(String(b.image_url), b.media_type === 'STORIES' ? 'ig_story' : 'ig_feed')
      const cid = id()
      this.containers.set(cid, { polls: 0, status: 'IN_PROGRESS', caption: b.caption as string | undefined })
      return { id: cid } as T
    }
    if (edge === 'media_publish') {
      const c = this.containers.get(String(b.creation_id))
      if (!c || c.status !== 'FINISHED') throw new MetaApiError(400, { error: { message: 'Media not ready', code: 9007 } })
      c.status = 'PUBLISHED'
      const pid = publicCall('ig', c.caption)
      c.published = pid
      return { id: pid } as T
    }
    if (edge === 'comments') {
      if (this.failCommentWith) throw this.failCommentWith
      return { id: id() } as T
    }
    if (edge === 'photos') {
      if (b.url) await this.checkPicture(String(b.url), 'fb')
      if (b.published === false) return { id: id() } as T
      return { id: id(), post_id: publicCall('fb_photo', b.message as string) } as T
    }
    if (edge === 'feed') return { id: publicCall(b.attached_media ? 'fb_multi' : b.link ? 'fb_link' : 'fb_text', b.message as string) } as T
    // A Page video given as a link: uploaded and published by the one request.
    if (edge === 'videos') return { id: publicCall('fb_video', b.description as string | undefined) } as T
    if (edge === 'photo_stories') return { success: true, post_id: publicCall('fb_photo_story') } as T
    if (edge === 'video_reels' || edge === 'video_stories') {
      if (b.upload_phase === 'start') return { video_id: id(), upload_url: 'https://rupload.test' } as T
      return { success: true, post_id: publicCall(edge === 'video_reels' ? 'fb_reel' : 'fb_video_story', b.description as string | undefined) } as T
    }
    throw new Error(`FakeMeta: unhandled ${method} ${path}`)
  }

  fetchImpl = (async (url: string, init?: { headers?: Record<string, string> }) => {
    const videoId = String(url).split('/').pop() as string
    this.rupload.push({ videoId, fileUrl: init?.headers?.file_url ?? '' })
    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }) as unknown as typeof fetch
}
