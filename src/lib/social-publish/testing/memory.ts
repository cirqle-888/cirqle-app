/**
 * In-memory stand-ins for tests: the publish repository, the dispatch store,
 * a media signer, and a fake Meta Graph that behaves like the real one
 * (containers that take time, ids, errors) and records every call.
 * Synthetic data only. Never imported by app code.
 */

import { MetaApiError } from '@/lib/integrations/meta/client'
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
  accounts = new Map<string, AccountRow & { external_id: string; token: string | null }>()
  presets = new Map<string, Record<string, unknown>>()
  slotsBy = new Map<string, { weekday: number; time: string }[]>()
  groups = new Map<string, GroupRow>()
  posts = new Map<string, Row>()
  heartbeats: Heartbeat[] = []
  notices: { id: string; outcome: string; detail: string }[] = []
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
    async notify(d, outcome, detail) { db.notices.push({ id: d.id, outcome, detail }) },
  }
}

export function memorySigner(missing: Set<string> = new Set()): MediaSigner & { signed: { path: string; seconds: number }[] } {
  const signed: { path: string; seconds: number }[] = []
  return {
    signed,
    async sign(ref, seconds) {
      if (missing.has(ref.attachmentId)) return null
      signed.push({ path: ref.storagePath, seconds })
      return `https://signed.test/${encodeURIComponent(ref.storagePath)}?exp=${seconds}`
    },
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
  /** Answer the next call with an expired-token error. */
  expireToken = false
  failCommentWith: Error | null = null
  private n = 1000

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
      return pid
    }
    if (edge === 'media') {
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
      if (b.published === false) return { id: id() } as T
      return { id: id(), post_id: publicCall('fb_photo', b.message as string) } as T
    }
    if (edge === 'feed') return { id: publicCall('fb_multi', b.message as string) } as T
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
