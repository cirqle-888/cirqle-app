'use server'

/**
 * Chat → social publishing: the server actions behind the Schedule sheet and
 * the status on an approved bubble. Thin: each checks who is asking, then
 * calls lib/social-publish/service, where every rule lives.
 *
 * Nothing here runs because a design was approved. Opening the sheet,
 * generating copy and picking a time are never authorisation to post; only
 * savePublish('schedule' | 'publish_now') by someone with social.approve is.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PREVIEW_REFUSAL } from '@/lib/permissions/preview'
import { PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import { createSupabasePublishRepo } from '@/lib/social-publish/supabase-repo'
import {
  openSheet, saveBatch, cancelDelivery, retryDelivery, markPostedManually, summarizeGroup,
  type Actor, type BubbleStatus, type SaveInput, type SaveMode, type SaveResult, type SheetData,
} from '@/lib/social-publish/service'
import { allowGeneration, generateCopy, languageFor, type GeneratedCopy } from '@/lib/social-publish/caption'
import { schedulerHealth, type SchedulerHealth } from '@/lib/social-publish/health'
import type { Placement } from '@/lib/social-publish/capabilities'
import { brandIdFromPick, brandPickId } from '@/lib/social-publish/resolve'

type Result<T> = { ok: true; data: T } | { ok: false; error: string; code?: string }

function actorOf(me: NonNullable<Awaited<ReturnType<typeof loadCurrentUser>>>): Actor {
  return {
    employeeId: me.employeeId,
    canView: hasPermission(me, PERMS.SOCIAL_VIEW),
    canPrepare: hasPermission(me, PERMS.SOCIAL_PUBLISH),
    canApprove: hasPermission(me, PERMS.SOCIAL_APPROVE),
  }
}

/** For reads: works in an admin's "view as" preview, so the preview shows what that person sees. */
async function readerFor(): Promise<{ ok: true; actor: Actor } | { ok: false; error: string }> {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  if (!hasPermission(me, 'chat.access')) return { ok: false, error: 'You do not have access to chat.' }
  return { ok: true, actor: actorOf(me) }
}

/** For writes: a "view as" preview is always refused. */
async function writerFor(): Promise<{ ok: true; actor: Actor } | { ok: false; error: string }> {
  const me = await loadCurrentUser().catch(() => null)
  if (!me) return { ok: false, error: 'Not signed in.' }
  if (me.isViewAs) return PREVIEW_REFUSAL
  if (!hasPermission(me, 'chat.access')) return { ok: false, error: 'You do not have access to chat.' }
  return { ok: true, actor: actorOf(me) }
}

type Pickable = { id: string; name: string; own?: boolean }

/**
 * Who someone may pick for a design shared in a chat with nothing linked:
 * clients with a connected account, then Cirqle's own brands that have one
 * (own: true, their id is resolve.brandPickId). A brand's pages are reached
 * only by picking that brand, never as a stand-in for a client.
 */
async function pickableClients(): Promise<Pickable[]> {
  const admin = createAdminClient()
  const { data: accounts } = await admin.from('social_accounts').select('client_id, owner_type, brand_id')
    .eq('publishing_enabled', true).eq('status', 'connected')
  const rows = (accounts ?? []) as { client_id: string | null; owner_type: string | null; brand_id: string | null }[]
  const clientIds = [...new Set(rows.filter(a => a.owner_type !== 'cirqle' && a.client_id).map(a => a.client_id as string))]
  const brandIds = [...new Set(rows.filter(a => a.owner_type === 'cirqle' && a.brand_id).map(a => a.brand_id as string))]
  const [clients, brands] = await Promise.all([
    clientIds.length ? admin.from('clients').select('id, name').in('id', clientIds).eq('has_social_media_service', true).order('name') : Promise.resolve({ data: [] }),
    brandIds.length ? admin.from('brands').select('id, name').in('id', brandIds).eq('is_active', true).order('display_order') : Promise.resolve({ data: [] }),
  ])
  return [
    ...((clients.data ?? []) as { id: string; name: string }[]),
    ...((brands.data ?? []) as { id: string; name: string }[]).map(b => ({ id: brandPickId(b.id), name: b.name, own: true })),
  ]
}

export async function openPublishSheet(messageId: string, pickedClientId?: string | null): Promise<Result<SheetData & { pickable?: Pickable[]; scheduler: SchedulerHealth; previews: Record<string, string> }>> {
  const auth = await readerFor()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const repo = createSupabasePublishRepo(admin)
  let pickable: Pickable[] | undefined
  const first = await openSheet(repo, auth.actor, messageId, { now: new Date() })
  if (first.ok && first.data.clientResolution === 'pick') {
    pickable = await pickableClients()
    if (pickedClientId) {
      const again = await openSheet(repo, auth.actor, messageId, { now: new Date(), pickedClientId, pickableClientIds: pickable.map(c => c.id) })
      if (!again.ok) return again
      return { ok: true, data: { ...again.data, pickable, scheduler: await readHealth(), previews: await previewsFor(messageId) } }
    }
  }
  if (!first.ok) return first
  return { ok: true, data: { ...first.data, pickable, scheduler: await readHealth(), previews: await previewsFor(messageId) } }
}

/** Short-lived display links for the sheet's preview: the chat copy, never the provider link. */
async function previewsFor(messageId: string): Promise<Record<string, string>> {
  const admin = createAdminClient()
  const { data } = await admin.from('message_attachments').select('id, storage_path, mime_type, file_name').eq('message_id', messageId)
  const out: Record<string, string> = {}
  const rows = (data ?? []) as { id: string; storage_path: string; mime_type: string | null; file_name: string }[]
  const supa = rows.filter(r => !r.storage_path.startsWith('r2:'))
  if (supa.length) {
    const { data: signed } = await admin.storage.from('chat-attachments').createSignedUrls(supa.map(r => r.storage_path), 3600)
    for (const s of (signed ?? []) as { path: string | null; signedUrl: string | null }[]) {
      const r = supa.find(x => x.storage_path === s.path)
      if (r && s.signedUrl) out[r.id] = s.signedUrl
    }
  }
  const { r2DownloadUrl } = await import('@/lib/r2/objects')
  const { r2Key } = await import('@/lib/chat/attachment-store')
  for (const r of rows.filter(x => x.storage_path.startsWith('r2:'))) {
    const u = r2DownloadUrl(r2Key(r.storage_path), { fileName: r.file_name, mimeType: r.mime_type, inline: true })
    if (u) out[r.id] = u
  }
  return out
}

async function readHealth(): Promise<SchedulerHealth> {
  const { data } = await createAdminClient().from('social_dispatch_heartbeat').select('last_run_at, last_ok_at, last_error, last_summary').eq('id', 'social-dispatch').maybeSingle()
  return schedulerHealth((data as never) ?? null, new Date())
}

export async function savePublish(mode: SaveMode, input: SaveInput): Promise<Result<SaveResult & { bubble: BubbleStatus | null }>> {
  const auth = await writerFor()
  if (!auth.ok) return auth
  const admin = createAdminClient()
  const repo = createSupabasePublishRepo(admin)
  if (input.pickedClientId) input = { ...input, pickableClientIds: (await pickableClients()).map(c => c.id) }
  const res = await saveBatch(repo, auth.actor, mode, input, { now: new Date() }).catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : 'Could not save.' }))
  if (!res.ok) return res
  if (mode === 'publish_now' && !res.data.replay) {
    // Publish right away through the same dispatcher, with the same checks.
    const { dispatchNow } = await import('@/lib/social-publish/run')
    await dispatchNow(admin, { budgetMs: 25_000, limit: 10 }).catch(() => undefined)
  }
  void logActivity({
    actorId: auth.actor.employeeId, entityType: 'message', entityId: input.messageId,
    action: mode === 'schedule' ? 'social_scheduled' : mode === 'publish_now' ? 'social_published_now' : mode === 'approval' ? 'social_sent_for_approval' : 'social_draft_saved',
    detail: { group: res.data.groupId, deliveries: res.data.deliveryIds.length },
  }).catch(() => undefined)
  const bubble = await bubbleFor(admin, res.data.groupId)
  return { ok: true, data: { ...res.data, bubble } }
}

async function bubbleFor(admin: ReturnType<typeof createAdminClient>, groupId: string): Promise<BubbleStatus | null> {
  const repo = createSupabasePublishRepo(admin)
  const g = await repo.group(groupId)
  if (!g) return null
  const ds = await repo.deliveries([groupId])
  const accIds = [...new Set(ds.map(d => d.account_id).filter(Boolean) as string[])]
  const { data } = accIds.length ? await admin.from('social_accounts').select('id, platform').in('id', accIds) : { data: [] }
  const platform = new Map(((data ?? []) as { id: string; platform: 'instagram' | 'facebook_page' }[]).map(a => [a.id, a.platform]))
  return summarizeGroup(g, ds, id => (id ? platform.get(id) ?? null : null))
}

/**
 * Status for the approved bubbles on screen, one request for the visible
 * page. Only for people who can see social work; others see the plain
 * Approved badge. Never anything for a client-visible member.
 */
export async function publishStatusForMessages(messageIds: string[]): Promise<Result<{ statuses: Record<string, BubbleStatus>; perms: { view: boolean; prepare: boolean; approve: boolean } }>> {
  const auth = await readerFor()
  if (!auth.ok) return auth
  const perms = { view: auth.actor.canView, prepare: auth.actor.canPrepare || auth.actor.canApprove, approve: auth.actor.canApprove }
  if (!perms.view && !perms.prepare) return { ok: true, data: { statuses: {}, perms } }
  const ids = [...new Set(messageIds)].slice(0, 200)
  if (!ids.length) return { ok: true, data: { statuses: {}, perms } }
  const admin = createAdminClient()
  const { data: groups, error } = await admin.from('social_publish_groups')
    .select('id, client_id, message_id, conversation_id, approval_at, attachment_ids, calendar_item_id, timezone, status, copy, command_key, repost_of, created_by, confirmed_by, updated_at')
    .in('message_id', ids).neq('status', 'cancelled').order('created_at', { ascending: false })
  // Table not there yet (migration not applied): plain badges and no Schedule chip.
  if (error) return { ok: true, data: { statuses: {}, perms: { view: false, prepare: false, approve: false } } }
  const repo = createSupabasePublishRepo(admin)
  const latest = new Map<string, (typeof groups)[number]>()
  for (const g of groups ?? []) if (g.message_id && !latest.has(g.message_id)) latest.set(g.message_id, g)
  const all = await repo.deliveries([...latest.values()].map(g => g.id))
  const accIds = [...new Set(all.map(d => d.account_id).filter(Boolean) as string[])]
  const { data: accs } = accIds.length ? await admin.from('social_accounts').select('id, platform').in('id', accIds) : { data: [] }
  const platform = new Map(((accs ?? []) as { id: string; platform: 'instagram' | 'facebook_page' }[]).map(a => [a.id, a.platform]))
  const out: Record<string, BubbleStatus> = {}
  for (const [mid, g] of latest) out[mid] = summarizeGroup(g as never, all.filter(d => d.group_id === g.id), id => (id ? platform.get(id) ?? null : null))
  return { ok: true, data: { statuses: out, perms } }
}

export async function cancelPublishDelivery(deliveryId: string): Promise<Result<null>> {
  const auth = await writerFor()
  if (!auth.ok) return auth
  return cancelDelivery(createSupabasePublishRepo(createAdminClient()), auth.actor, deliveryId)
}

export async function cancelPublishGroup(groupId: string): Promise<Result<{ notCancelled: number }>> {
  const auth = await writerFor()
  if (!auth.ok) return auth
  const repo = createSupabasePublishRepo(createAdminClient())
  const ds = await repo.deliveries([groupId])
  let notCancelled = 0
  for (const d of ds) {
    if (['cancelled', 'published'].includes(d.status)) continue
    const r = await cancelDelivery(repo, auth.actor, d.id)
    if (!r.ok) notCancelled++
  }
  const g = await repo.group(groupId)
  if (g && notCancelled === 0) await repo.updateGroup(groupId, g.updated_at, { status: 'cancelled' })
  return { ok: true, data: { notCancelled } }
}

export async function retryPublishDelivery(deliveryId: string, confirmedNotLive = false): Promise<Result<null>> {
  const auth = await writerFor()
  if (!auth.ok) return auth
  return retryDelivery(createSupabasePublishRepo(createAdminClient()), auth.actor, deliveryId, new Date(), { confirmedNotLive })
}

export async function markDeliveryPostedManually(deliveryId: string, permalink?: string | null): Promise<Result<null>> {
  const auth = await writerFor()
  if (!auth.ok) return auth
  return markPostedManually(createSupabasePublishRepo(createAdminClient()), auth.actor, deliveryId, new Date(), permalink)
}

/**
 * Copy for the sheet, from this client's saved facts. Started when an
 * authorised person opens the sheet with no reviewed copy, never on approval.
 * Cached per client + approval version + language + formats; rate limited.
 */
export async function generatePublishCopy(input: {
  messageId: string
  placements: Placement[]
  mode: 'generate' | 'shorter' | 'language' | 'regenerate'
  language?: string | null
  onlyPlatform?: 'instagram' | 'facebook' | null
  base?: { caption?: string | null; hashtags?: string | null } | null
}): Promise<Result<GeneratedCopy & { cached: boolean }>> {
  const auth = await writerFor()
  if (!auth.ok) return auth
  if (!auth.actor.canPrepare && !auth.actor.canApprove) return { ok: false, error: 'You do not have permission to prepare social posts.' }
  const admin = createAdminClient()
  const repo = createSupabasePublishRepo(admin)
  const ctx = await repo.messageContext(input.messageId)
  if (!ctx || !(await repo.isMember(ctx.message.conversation_id, auth.actor.employeeId))) return { ok: false, error: 'Message not found.' }
  const decision = (ctx.message.metadata ?? {}).decision as { status?: string; at?: string } | undefined
  if (decision?.status !== 'approved' || !decision.at) return { ok: false, error: 'Approve the design first.' }
  const sheet = await openSheet(repo, auth.actor, input.messageId, { now: new Date() })
  if (!sheet.ok) return sheet
  if (!sheet.data.client) return { ok: false, error: 'Pick who this design is for first.' }
  // The copy is written from a Client Card. One of our own brands has one only through its in-house client.
  if (brandIdFromPick(sheet.data.client.id)) return { ok: false, error: 'This brand has no Client Card yet, so there is nothing to write from. Type the caption.' }
  if (!sheet.data.aiCaptions) return { ok: false, error: 'AI captions are switched off for this client. Type the caption.' }
  if (!process.env.GROQ_API_KEY) return { ok: false, error: 'AI captions are not set up. Type the caption.' }
  if (!allowGeneration(auth.actor.employeeId)) return { ok: false, error: 'Too many requests. Wait a moment.' }

  const clientId = sheet.data.client.id
  const { data: cardRow } = await admin.from('prompt_client_cards').select('card').eq('client_id', clientId).maybeSingle()
  const card = ((cardRow as { card?: Record<string, string> } | null)?.card ?? {}) as Record<string, string>
  const preset = await repo.preset(clientId)

  // Text read from the approved poster, only when image reading is configured.
  let imageText: string | null = null
  const first = ctx.attachments.find(a => (a.mime_type ?? '').startsWith('image/'))
  if (first) {
    const { isImageReadingConfigured, readImageText } = await import('@/lib/ai/vision')
    if (isImageReadingConfigured() && !first.storage_path.startsWith('r2:')) {
      const { data: blob } = await admin.storage.from('chat-attachments').download(first.storage_path)
      if (blob) imageText = await readImageText(await blob.arrayBuffer(), first.mime_type ?? 'image/jpeg')
    }
  }

  const { callGroqJSON } = await import('@/lib/ai/groq')
  const req = {
    facts: {
      clientId, card,
      planItem: ctx.planItem ? { title: ctx.planItem.title, caption: ctx.planItem.caption, content_type: ctx.planItem.content_type, scheduled_date: ctx.planItem.scheduled_date } : null,
      existing: sheet.data.copy.source !== 'none' ? sheet.data.copy : null,
      imageText,
    },
    sourceVersion: decision.at, placements: input.placements, mode: input.mode,
    language: input.language ?? preset?.language ?? null, onlyPlatform: input.onlyPlatform ?? null, base: input.base ?? null,
  }
  try {
    const { copy, cached } = await generateCopy({
      provider: (system, user) => callGroqJSON(system, user, { maxTokens: 2048 }),
      cache: {
        get: async key => ((await admin.from('social_caption_cache').select('result').eq('cache_key', key).maybeSingle()).data as { result?: GeneratedCopy } | null)?.result ?? null,
        set: async (key, cid, value) => { await admin.from('social_caption_cache').upsert({ cache_key: key, client_id: cid, result: value, created_by: auth.actor.employeeId }) },
      },
    }, req)
    return { ok: true, data: { ...copy, language: languageFor(req), cached } }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not write copy. Type it instead.' }
  }
}
