/**
 * PublishRepo on Supabase (service role). Every read is by id; nothing is
 * looked up by a name. Server-only.
 */

import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { readWorkRef } from '@/lib/chat/work-link'
import type { AccountRow, AttachmentRow } from './resolve'
import type { DeliveryInsert, DeliveryView, GroupRow, MessageContext, PlanItem, PublishRepo } from './service'

const DELIVERY_COLS = 'id, group_id, account_id, content_type, status, scheduled_at, published_at, permalink, publish_error, dispatch_stage, needs_review_reason, posted_manually'
const GROUP_COLS = 'id, client_id, message_id, conversation_id, approval_at, attachment_ids, calendar_item_id, timezone, status, copy, command_key, repost_of, created_by, confirmed_by, updated_at'
const ACCOUNT_COLS = 'id, client_id, platform, name, username, profile_picture_url, status, publishing_enabled, owner_type, brand_id, linked_page_account_id'
const ATT_COLS = 'id, message_id, storage_path, original_storage_path, file_name, mime_type, size_bytes, original_size_bytes, width, height'

async function one<T>(q: PromiseLike<{ data: unknown }>): Promise<T | null> {
  const { data } = await q
  return (data as T) ?? null
}

export function createSupabasePublishRepo(admin: SupabaseClient): PublishRepo {
  /** Who a task is for: its client, or (internal work, no client) the brand it belongs to. */
  async function ownerOfTask(id: string | null): Promise<{ clientId: string | null; brandId: string | null }> {
    if (!id) return { clientId: null, brandId: null }
    const t = await one<{ client_id: string | null; brand_id: string | null }>(admin.from('tasks').select('client_id, brand_id').eq('id', id).maybeSingle())
    return { clientId: t?.client_id ?? null, brandId: t && !t.client_id ? t.brand_id ?? null : null }
  }
  async function clientOfRequest(id: string | null): Promise<string | null> {
    if (!id) return null
    return (await one<{ client_id: string | null }>(admin.from('task_requests').select('client_id').eq('id', id).maybeSingle()))?.client_id ?? null
  }
  async function planItem(id: string): Promise<PlanItem | null> {
    const item = await one<{ id: string; calendar_id: string; scheduled_date: string | null; scheduled_time: string | null; content_type: string | null; title: string | null; caption: string | null; platforms: string[] | null }>(
      admin.from('social_calendar_items').select('id, calendar_id, scheduled_date, scheduled_time, content_type, title, caption, platforms').eq('id', id).maybeSingle())
    if (!item) return null
    const [cal, queued] = await Promise.all([
      one<{ client_id: string | null }>(admin.from('social_calendars').select('client_id').eq('id', item.calendar_id).maybeSingle()),
      // Reviewed copy someone already wrote in the manual queue for this item.
      one<{ caption: string | null; hashtags: string | null }>(admin.from('social_posts').select('caption, hashtags')
        .eq('calendar_item_id', id).is('deleted_at', null).order('updated_at', { ascending: false }).limit(1).maybeSingle()),
    ])
    return {
      id: item.id, client_id: cal?.client_id ?? null, scheduled_date: item.scheduled_date, scheduled_time: item.scheduled_time,
      content_type: item.content_type, title: item.title, caption: item.caption, platforms: item.platforms ?? [],
      queue_caption: queued?.caption ?? null, queue_hashtags: queued?.hashtags ?? null, expires_on: null,
    }
  }
  async function planItemFor(conv: MessageContext['conversation'], workTask: string | null, workRequest: string | null): Promise<PlanItem | null> {
    if (conv.plan_item_id) return planItem(conv.plan_item_id)
    const taskId = workTask ?? conv.task_id
    const requestId = workRequest ?? conv.request_id
    const filters = [taskId ? `task_id.eq.${taskId}` : null, requestId ? `request_id.eq.${requestId}` : null].filter(Boolean)
    if (!filters.length) return null
    const found = await one<{ id: string }>(admin.from('social_calendar_items').select('id').or(filters.join(',')).limit(1).maybeSingle())
    return found ? planItem(found.id) : null
  }

  return {
    async messageContext(messageId) {
      const msg = await one<MessageContext['message']>(admin.from('messages').select('id, conversation_id, sender_id, metadata, deleted_at').eq('id', messageId).maybeSingle())
      if (!msg) return null
      const [conv, atts] = await Promise.all([
        one<MessageContext['conversation']>(admin.from('conversations').select('id, type, client_id, task_id, request_id, plan_item_id').eq('id', msg.conversation_id).maybeSingle()),
        admin.from('message_attachments').select(ATT_COLS).eq('message_id', messageId).order('created_at', { ascending: true }),
      ])
      if (!conv) return null
      const work = readWorkRef(msg.metadata)
      const workTask = work?.kind === 'task' ? work.id : null
      const workRequest = work?.kind === 'request' ? work.id : null
      const [workTaskOwner, workRequestClientId, roomTaskOwner, roomRequestClientId, item] = await Promise.all([
        ownerOfTask(workTask), clientOfRequest(workRequest),
        ownerOfTask(conv.task_id), clientOfRequest(conv.request_id),
        planItemFor(conv, workTask, workRequest),
      ])
      return {
        message: msg, conversation: conv, attachments: (atts.data ?? []) as AttachmentRow[],
        workClientId: workTaskOwner.clientId ?? workRequestClientId, roomTaskClientId: roomTaskOwner.clientId, roomRequestClientId,
        workBrandId: workTaskOwner.brandId, roomTaskBrandId: roomTaskOwner.brandId, planItem: item,
      }
    },
    async isMember(conversationId, employeeId) {
      return !!(await one(admin.from('conversation_members').select('role').eq('conversation_id', conversationId).eq('employee_id', employeeId).maybeSingle()))
    },
    async clientName(id) {
      return one<{ name: string; country: string | null }>(admin.from('clients').select('name, country').eq('id', id).maybeSingle())
    },
    async accountsForClient(id) {
      const { data } = await admin.from('social_accounts').select(ACCOUNT_COLS).eq('client_id', id).order('platform')
      return (data ?? []) as AccountRow[]
    },
    async accountsForBrand(brandId) {
      const { data } = await admin.from('social_accounts').select(ACCOUNT_COLS).eq('owner_type', 'cirqle').eq('brand_id', brandId).order('platform')
      return (data ?? []) as AccountRow[]
    },
    async ownBrandOfClient(id) {
      return (await one<{ own_brand_id: string | null }>(admin.from('clients').select('own_brand_id').eq('id', id).maybeSingle()))?.own_brand_id ?? null
    },
    async inHouseClientOfBrand(brandId) {
      return (await one<{ id: string }>(admin.from('clients').select('id').eq('own_brand_id', brandId).limit(1).maybeSingle()))?.id ?? null
    },
    async brandName(brandId) {
      return (await one<{ name: string }>(admin.from('brands').select('name').eq('id', brandId).maybeSingle()))?.name ?? null
    },
    async preset(id) {
      return one(admin.from('social_publish_presets').select('*').eq('client_id', id).maybeSingle())
    },
    async slots(id) {
      const { data } = await admin.from('social_posting_slots').select('weekday, time_of_day, active').eq('client_id', id).eq('active', true)
      return ((data ?? []) as { weekday: number; time_of_day: string; active: boolean }[]).map(s => ({ weekday: s.weekday, time: s.time_of_day, active: s.active }))
    },
    async groupsForMessage(id) {
      const { data } = await admin.from('social_publish_groups').select(GROUP_COLS).eq('message_id', id).order('created_at', { ascending: false })
      return (data ?? []) as GroupRow[]
    },
    async groupByCommand(k) {
      return one<GroupRow>(admin.from('social_publish_groups').select(GROUP_COLS).eq('command_key', k).maybeSingle())
    },
    async group(id) {
      return one<GroupRow>(admin.from('social_publish_groups').select(GROUP_COLS).eq('id', id).maybeSingle())
    },
    async deliveries(ids) {
      if (!ids.length) return []
      const { data } = await admin.from('social_posts').select(DELIVERY_COLS).in('group_id', ids).is('deleted_at', null).order('created_at')
      return (data ?? []) as DeliveryView[]
    },
    async insertGroup(g) {
      const { data, error } = await admin.from('social_publish_groups').insert(g).select(GROUP_COLS).single()
      if (error) throw new Error(error.code === '23505' ? 'This design already has a schedule. Reopen it from the bubble.' : error.message)
      return data as GroupRow
    },
    async updateGroup(id, expected, patch) {
      const { data } = await admin.from('social_publish_groups').update(patch).eq('id', id).eq('updated_at', expected).select(GROUP_COLS)
      return ((data ?? [])[0] as GroupRow) ?? null
    },
    async insertDeliveries(rows: DeliveryInsert[]) {
      if (!rows.length) return []
      const { data, error } = await admin.from('social_posts').insert(rows).select('id')
      if (error) throw new Error(error.message)
      return (data ?? []) as { id: string }[]
    },
    async cancelPending(groupId) {
      await admin.from('social_posts').update({ status: 'cancelled', next_attempt_at: null })
        .eq('group_id', groupId).in('status', ['draft', 'awaiting_approval', 'scheduled', 'needs_review', 'manual_required', 'failed'])
      const { data } = await admin.from('social_posts').select('id').eq('group_id', groupId).eq('status', 'publishing')
      return ((data ?? []) as { id: string }[]).map(r => r.id)
    },
    async updateDelivery(id, expect, patch) {
      const { data } = await admin.from('social_posts').update(patch).eq('id', id).in('status', expect).select('id')
      return (data ?? []).length > 0
    },
    async delivery(id) {
      return one(admin.from('social_posts').select(`${DELIVERY_COLS}, client_id, source_message_id`).eq('id', id).maybeSingle())
    },
  }
}
