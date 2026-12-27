/**
 * The dispatcher's store and media signer, on Supabase + R2.
 * Service role only (createAdminClient). Server-only.
 */

import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { decryptToken } from '@/lib/integrations/tokens'
import { createNotification, notifyAdmins } from '@/lib/notifications/create'
import { isR2Path, r2Key } from '@/lib/chat/attachment-store'
import { r2Config } from '@/lib/r2/config'
import { r2Get } from '@/lib/r2/objects'
import { presign } from '@/lib/r2/sign'
import { groupIsDone } from './group-state'
import { noticeAudience } from './notice-audience'
import { PUBLISH_PICTURE, preparePicture, type PictureFiles } from './rendition'
import type { DeliveryPatch, DeliveryRow, DispatchAccount, DispatchStore, Heartbeat, MediaRef, MediaSigner, SourceState } from './types'

const BUCKET = 'chat-attachments'

export function createSupabaseDispatchStore(admin: SupabaseClient): DispatchStore {
  return {
    async claimDue({ now, limit, owner, leaseSeconds, perAccount }) {
      const { data, error } = await admin.rpc('claim_due_social_posts', {
        p_now: now.toISOString(), p_limit: limit, p_owner: owner, p_lease_seconds: leaseSeconds, p_per_account: perAccount,
      })
      if (error) throw new Error(`claim failed: ${error.message}`)
      return (data ?? []) as DeliveryRow[]
    },

    async sourceState(d) {
      const [{ data: msg }, { data: group }] = await Promise.all([
        admin.from('messages').select('metadata, deleted_at').eq('id', d.source_message_id as string).maybeSingle(),
        d.group_id ? admin.from('social_publish_groups').select('status').eq('id', d.group_id).maybeSingle() : Promise.resolve({ data: null }),
      ])
      const m = msg as { metadata?: { decision?: SourceState['decision'] } | null; deleted_at?: string | null } | null
      return {
        decision: m?.metadata?.decision ?? null,
        messageDeleted: !m || !!m.deleted_at,
        groupCancelled: (group as { status?: string } | null)?.status === 'cancelled',
      }
    },

    async account(accountId) {
      const { data } = await admin.from('social_accounts')
        .select('id, client_id, platform, name, username, status, publishing_enabled, owner_type, external_id, access_token, connection_id, linked_page_account_id')
        .eq('id', accountId).maybeSingle()
      if (!data) return null
      const a = data as Record<string, unknown> & DispatchAccount & { access_token?: string | null; connection_id?: string | null }
      let token: string | null = null
      if (a.platform === 'facebook_page') token = decryptToken(a.access_token)
      else {
        if (a.linked_page_account_id) {
          const { data: page } = await admin.from('social_accounts').select('access_token').eq('id', a.linked_page_account_id).maybeSingle()
          token = decryptToken((page as { access_token?: string | null } | null)?.access_token)
        }
        if (!token) token = decryptToken(a.access_token)
      }
      if (!token && a.connection_id) {
        const { data: conn } = await admin.from('provider_connections').select('access_token, status').eq('id', a.connection_id).maybeSingle()
        const c = conn as { access_token?: string | null; status?: string } | null
        if (c?.status === 'active') token = decryptToken(c.access_token)
      }
      const { access_token: _t, connection_id: _c, ...rest } = a  // eslint-disable-line @typescript-eslint/no-unused-vars
      return { ...(rest as unknown as DispatchAccount), token }
    },

    async update(id, owner, patch: DeliveryPatch) {
      const { data, error } = await admin.from('social_posts').update(patch).eq('id', id).eq('lease_owner', owner).select('id')
      if (error) throw new Error(error.message)
      return (data ?? []).length > 0
    },

    async publishedLast24h(accountId, now) {
      const { count } = await admin.from('social_posts').select('id', { count: 'exact', head: true })
        .eq('account_id', accountId).eq('status', 'published')
        .gte('published_at', new Date(now.getTime() - 86400000).toISOString())
      return count ?? 0
    },

    async markAccountNeedsReauth(accountId, error) {
      await admin.from('social_accounts').update({ status: 'needs_reauth', last_error: error.slice(0, 300) }).eq('id', accountId)
    },

    async heartbeat(h: Heartbeat) {
      const { data: backlog } = await admin.rpc('social_dispatch_backlog', { p_now: h.ranAt })
      const row = (Array.isArray(backlog) ? backlog[0] : backlog) as { due_count?: number; oldest_due?: string | null } | null
      const backlogAgeS = row?.oldest_due ? Math.max(0, Math.round((Date.parse(h.ranAt) - Date.parse(row.oldest_due)) / 1000)) : 0
      const { data: prev } = await admin.from('social_dispatch_heartbeat').select('runs').eq('id', 'social-dispatch').maybeSingle()
      await admin.from('social_dispatch_heartbeat').upsert({
        id: 'social-dispatch', last_run_at: h.ranAt, ...(h.ok ? { last_ok_at: h.ranAt } : {}),
        last_error: h.error ?? null,
        last_summary: { ...h, backlogAgeS, dueCount: row?.due_count ?? 0 },
        runs: ((prev as { runs?: number } | null)?.runs ?? 0) + 1,
      })
    },

    async recordPublished(d, r) {
      if (!d.account_id) return
      const story = d.content_type.startsWith('story')
      // Same row, same key, as the Social calendar's own publisher writes: the
      // insights sync later fills the picture and the numbers into it.
      const { error } = await admin.from('social_media_items').upsert({
        account_id: d.account_id,
        external_media_id: r.mediaId,
        media_product_type: story ? 'STORY' : d.content_type === 'reel' ? 'REELS' : 'FEED',
        caption: r.text || null,
        permalink: r.permalink,
        posted_at: r.at,
        is_story: story,
        social_post_id: d.id,
      }, { onConflict: 'account_id,external_media_id' })
      if (error) throw new Error(error.message)
    },

    async notify(d, outcome, detail) {
      // The group is done once every live delivery is published (or posted by hand).
      if (outcome === 'published' && d.group_id) {
        const { data: rows } = await admin.from('social_posts').select('status').eq('group_id', d.group_id).neq('status', 'cancelled')
        if (groupIsDone(((rows ?? []) as { status: string }[]).map(r => r.status))) {
          const { data: g } = await admin.from('social_publish_groups').update({ status: 'done' }).eq('id', d.group_id).select('calendar_item_id').maybeSingle()
          // The plan item counts as posted once, when every destination is live.
          const itemId = (g as { calendar_item_id?: string | null } | null)?.calendar_item_id
          if (itemId) await admin.from('social_calendar_items').update({ posted_at: new Date().toISOString() }).eq('id', itemId).is('posted_at', null)
        }
      }
      // One notice per group and outcome, to the person who confirmed it:
      // source_key dedupes, so retries and polling never repeat it.
      let to: string | null = d.created_by ?? null
      let link = '/dashboard/social/calendar'
      if (d.group_id) {
        const { data: g } = await admin.from('social_publish_groups').select('confirmed_by, created_by, conversation_id, message_id').eq('id', d.group_id).maybeSingle()
        const gg = g as { confirmed_by?: string | null; created_by?: string | null; conversation_id?: string | null; message_id?: string | null } | null
        to = gg?.confirmed_by ?? gg?.created_by ?? to
        if (gg?.conversation_id) link = `/dashboard/chat?c=${gg.conversation_id}${gg.message_id ? `&m=${gg.message_id}` : ''}`
      }
      const audience = noticeAudience({ outcome, fromChat: !!d.group_id, person: to })
      if (!audience.person && !audience.admins) return
      const title = outcome === 'published' ? 'Posted' : outcome === 'manual' ? 'Manual posting required'
        : outcome === 'checking' ? 'Checking publication' : outcome === 'needs_review' ? 'Scheduled post needs review' : 'Scheduled post failed'
      const notice = { type: `social_${outcome}`, title, link, sourceKey: `social_group:${d.group_id ?? d.id}:${outcome}` }
      if (audience.person) await createNotification({ employeeId: audience.person, ...notice, message: detail.slice(0, 200) })
      if (audience.admins) {
        // The same type and key as the person's own notice: an admin who made
        // the post is told once. The admins did not make it, so theirs names
        // the account, as the calendar's own publisher does.
        const { data: acc } = d.account_id
          ? await admin.from('social_accounts').select('name, username').eq('id', d.account_id).maybeSingle()
          : { data: null }
        const a = acc as { name?: string | null; username?: string | null } | null
        await notifyAdmins({ ...notice, message: `${a?.name || a?.username || 'Account'} · ${detail}`.slice(0, 200) })
      }
    },
  }
}

/** Storage's own way of saying "there is no such file", as against not answering. */
function isMissing(error: unknown): boolean {
  const e = error as { message?: string; status?: number; statusCode?: string | number; originalError?: { status?: number } } | null
  if (!e) return false
  const status = Number(e.statusCode ?? e.status ?? e.originalError?.status ?? 0)
  return status === 404 || /not.?found/i.test(e.message ?? '') || (status === 400 && !e.message)
}

/** Where a picture is read from and the JPEG made from it is kept (lib/social-publish/rendition). */
export function createPictureFiles(admin: SupabaseClient): PictureFiles {
  return {
    async read(path) {
      try {
        if (isR2Path(path)) {
          const res = await r2Get(r2Key(path))
          if (!res) return { ok: false, reason: 'error' }
          if (res.status === 404) return { ok: false, reason: 'gone' }
          if (!res.ok) return { ok: false, reason: 'error' }
          // Refused before it is read: a 200 MB file must not be held in memory.
          if (Number(res.headers.get('content-length') ?? 0) > PUBLISH_PICTURE.maxSourceBytes) {
            await res.body?.cancel().catch(() => undefined)
            return { ok: false, reason: 'too_big' }
          }
          return { ok: true, data: Buffer.from(await res.arrayBuffer()) }
        }
        const { data, error } = await admin.storage.from(BUCKET).download(path)
        if (error || !data) return { ok: false, reason: isMissing(error) ? 'gone' : 'error' }
        return { ok: true, data: Buffer.from(await (data as Blob).arrayBuffer()) }
      } catch {
        return { ok: false, reason: 'error' }
      }
    },
    async write(path, data) {
      try {
        const { error } = await admin.storage.from(BUCKET).upload(path, data, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: true })
        return !error
      } catch {
        return false
      }
    },
  }
}

/** Private files, signed for the provider at dispatch. Never a public bucket URL. */
export function createStorageSigner(admin: SupabaseClient): MediaSigner {
  const files = createPictureFiles(admin)
  return {
    prepare: (ref: MediaRef) => preparePicture(files, ref),
    async sign(ref: MediaRef, seconds: number) {
      if (isR2Path(ref.storagePath)) {
        const cfg = r2Config()
        if (!cfg) return null
        return presign({ method: 'GET', ...cfg, key: r2Key(ref.storagePath), expiresIn: seconds, query: { 'response-content-type': ref.mime } })
      }
      const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(ref.storagePath, seconds)
      if (error || !data?.signedUrl) return null
      return data.signedUrl
    },
  }
}
