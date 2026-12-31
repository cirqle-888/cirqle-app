/**
 * The publishing service behind the chat Schedule sheet. Every rule is here,
 * on the server, behind a small repository interface so the same code runs on
 * Supabase in the app and on an in-memory store in tests.
 *
 * Nothing here publishes. Schedule writes deliveries the dispatcher will pick
 * up at their time; Publish now writes them due now and the caller runs the
 * dispatcher for that group. Approving a design never reaches this file.
 */

import {
  accountLabel, accountStateIn, approvalStillValid, brandIdFromPick, brandPickId, defaultTargets,
  deliveryClientId, publishableMedia, resolveClient, resolveScope,
  type AccountRow, type AccountState, type AttachmentRow, type ClientCandidate, type DecisionLike, type MediaProblem, type PublishPreset,
  type PublishScope, type ScopeResolution,
} from './resolve'
import { capabilityFlagsFromEnv, placementOptions, suggestedPlacement, type CapabilityFlags, type Placement, type PlacementOption } from './capabilities'
import { planBatch, type BatchChoice, type BatchPlan } from './plan'
import { suggestTimes, timezoneForClient, type TimeChoice } from './time'
import type { MediaRef } from './types'

// ── Repository ───────────────────────────────────────────────────────────────

export interface MessageContext {
  message: { id: string; conversation_id: string; sender_id: string | null; metadata: Record<string, unknown> | null; deleted_at: string | null }
  conversation: { id: string; type: string; client_id: string | null; task_id: string | null; request_id: string | null; plan_item_id: string | null }
  attachments: AttachmentRow[]
  /** client_id of the task/request the message itself is linked to (metadata.work). */
  workClientId: string | null
  roomTaskClientId: string | null
  roomRequestClientId: string | null
  /**
   * The brand of the linked task when that task has no client: internal work
   * for one of Cirqle's own brands (tasks.brand_id, client_id NULL).
   */
  workBrandId?: string | null
  roomTaskBrandId?: string | null
  planItem: PlanItem | null
}

export interface PlanItem {
  id: string
  client_id: string | null
  scheduled_date: string | null
  scheduled_time: string | null
  content_type: string | null
  title: string | null
  caption: string | null
  platforms: string[]
  /** Reviewed copy already written in the manual queue for this item. */
  queue_caption?: string | null
  queue_hashtags?: string | null
  expires_on?: string | null
}

export interface GroupRow {
  id: string
  client_id: string | null
  message_id: string | null
  conversation_id: string | null
  approval_at: string | null
  attachment_ids: string[]
  calendar_item_id: string | null
  timezone: string
  status: string
  copy: Record<string, unknown>
  command_key: string
  repost_of: string | null
  created_by: string | null
  confirmed_by: string | null
  updated_at: string
}

export interface DeliveryInsert {
  group_id: string
  client_id: string | null
  account_id: string
  content_type: string
  status: string
  caption: string | null
  hashtags: string | null
  first_comment: string | null
  alt_text: string | null
  share_to_feed: boolean
  media: unknown[]
  media_refs: MediaRef[]
  scheduled_at: string | null
  timezone: string
  expires_on: string | null
  source_message_id: string
  source_approval_at: string
  idempotency_key: string
  created_by: string
  approved_by: string | null
  approved_at: string | null
  dispatch_stage: string | null
}

export interface DeliveryView {
  id: string
  group_id: string | null
  account_id: string | null
  content_type: string
  status: string
  scheduled_at: string | null
  published_at: string | null
  permalink: string | null
  publish_error: string | null
  dispatch_stage: string | null
  needs_review_reason: string | null
  posted_manually?: boolean
}

export interface PublishRepo {
  messageContext(messageId: string): Promise<MessageContext | null>
  isMember(conversationId: string, employeeId: string): Promise<boolean>
  clientName(clientId: string): Promise<{ name: string; country: string | null } | null>
  accountsForClient(clientId: string): Promise<AccountRow[]>
  /** Cirqle's own accounts of one brand (owner_type 'cirqle', that brand_id). */
  accountsForBrand(brandId: string): Promise<AccountRow[]>
  /** clients.own_brand_id: set only on the in-house client that stands for a brand. */
  ownBrandOfClient(clientId: string): Promise<string | null>
  inHouseClientOfBrand(brandId: string): Promise<string | null>
  brandName(brandId: string): Promise<string | null>
  preset(clientId: string): Promise<(PublishPreset & { timezone?: string | null; language?: string | null; approval_policy?: string | null; ai_captions?: boolean | null }) | null>
  slots(clientId: string): Promise<{ weekday: number; time: string; active?: boolean }[]>
  groupsForMessage(messageId: string): Promise<GroupRow[]>
  groupByCommand(commandKey: string): Promise<GroupRow | null>
  group(groupId: string): Promise<GroupRow | null>
  deliveries(groupIds: string[]): Promise<DeliveryView[]>
  insertGroup(g: Omit<GroupRow, 'id' | 'updated_at'>): Promise<GroupRow>
  /** Compare-and-set on updated_at: false when someone else saved first. */
  updateGroup(id: string, expectedUpdatedAt: string, patch: Partial<GroupRow>): Promise<GroupRow | null>
  insertDeliveries(rows: DeliveryInsert[]): Promise<{ id: string }[]>
  /** Cancel deliveries not yet handed to the dispatcher. Returns ids it could NOT cancel. */
  cancelPending(groupId: string): Promise<string[]>
  updateDelivery(id: string, expectStatuses: string[], patch: Record<string, unknown>): Promise<boolean>
  delivery(id: string): Promise<(DeliveryView & { client_id: string | null; source_message_id: string | null }) | null>
}

export interface Actor {
  employeeId: string
  canView: boolean
  canPrepare: boolean
  canApprove: boolean
}

export type Fail = { ok: false; error: string; code?: 'forbidden' | 'conflict' | 'not_approved' | 'client_conflict' | 'needs_client' | 'invalid' | 'duplicate' }
export type Ok<T> = { ok: true; data: T }

// ── Opening the sheet ───────────────────────────────────────────────────────

export interface SheetAccount {
  id: string
  platform: 'instagram' | 'facebook_page'
  label: string
  name: string
  picture: string | null
  state: AccountState
}

export interface SheetData {
  messageId: string
  conversationId: string
  approvalAt: string
  approvedBy: string
  /**
   * Who this is for. For one of Cirqle's own brands the id is its in-house
   * client's, or the brand's pick id (resolve.brandPickId) when it has none.
   */
  client: { id: string; name: string } | null
  /** True when the destinations are Cirqle's own pages, not a customer's. */
  ownPages: boolean
  clientResolution: 'linked' | 'conflict' | 'pick'
  conflictClientIds?: string[]
  pickableClientIds?: string[]
  media: { attachmentId: string; kind: 'image' | 'video'; fileName: string; width: number | null; height: number | null; durationS: number | null; compressed: boolean }[]
  mediaProblems: MediaProblem[]
  accounts: SheetAccount[]
  selectedAccountIds: string[]
  needsChoice: ('instagram' | 'facebook_page')[]
  placements: Record<string, PlacementOption[]>
  suggestedPlacement: Placement
  timezone: string
  times: TimeChoice[]
  copy: { caption: string; hashtags: string; source: 'group' | 'queue' | 'none' }
  planItem: { id: string; title: string | null; date: string | null; time: string | null } | null
  /** An open intent for this approval: the sheet edits it instead of making another. */
  openGroup: { id: string; status: string; updatedAt: string; deliveries: DeliveryView[] } | null
  publishedBefore: boolean
  /**
   * Where this design has already gone out (earlier, finished schedules), each
   * with its account label: "Manage" on a published post shows these and their
   * links instead of only a blank form.
   */
  posted: (DeliveryView & { accountLabel: string; platform: 'instagram' | 'facebook_page' | null })[]
  permissions: { prepare: boolean; approve: boolean }
  aiCaptions: boolean
  approvalPolicy: 'approver' | 'client'
}

function decisionOf(meta: Record<string, unknown> | null): (DecisionLike & { byCqid?: string }) | null {
  const d = (meta ?? {}).decision as (DecisionLike & { byCqid?: string }) | undefined
  return d && typeof d === 'object' ? d : null
}

export function candidatesFrom(ctx: MessageContext): ClientCandidate[] {
  return [
    { source: 'message_work', clientId: ctx.workClientId },
    { source: 'room_task', clientId: ctx.roomTaskClientId },
    { source: 'room_request', clientId: ctx.roomRequestClientId },
    { source: 'room_plan_item', clientId: ctx.planItem?.client_id ?? null },
    { source: 'room_client', clientId: ctx.conversation.client_id },
  ]
}

/**
 * Who this design is for, from its links and (only when nothing is linked)
 * from the person's pick. The reads happen here; the rule is resolve.resolveScope.
 */
export async function scopeFor(repo: PublishRepo, ctx: MessageContext, pickedId?: string | null, pickableIds?: string[]): Promise<ScopeResolution> {
  const client = resolveClient(candidatesFrom(ctx))
  const clientOwnBrandId = client.kind === 'ok' ? await repo.ownBrandOfClient(client.clientId) : null
  const workBrandIds = client.kind === 'none' ? [ctx.workBrandId ?? null, ctx.roomTaskBrandId ?? null] : []
  const inHouse = new Map<string, string | null>()
  for (const b of new Set([...workBrandIds, brandIdFromPick(pickedId)].filter(Boolean) as string[])) {
    inHouse.set(b, await repo.inHouseClientOfBrand(b))
  }
  return resolveScope({ client, clientOwnBrandId, workBrandIds, inHouseClientOf: b => inHouse.get(b) ?? null, pickedId, pickableIds })
}

function accountsIn(repo: PublishRepo, scope: PublishScope): Promise<AccountRow[]> {
  return scope.kind === 'client' ? repo.accountsForClient(scope.clientId) : repo.accountsForBrand(scope.brandId)
}

export async function openSheet(
  repo: PublishRepo, actor: Actor, messageId: string,
  opts: { now: Date; flags?: CapabilityFlags; pickedClientId?: string | null; pickableClientIds?: string[] },
): Promise<Ok<SheetData> | Fail> {
  if (!actor.canView && !actor.canPrepare && !actor.canApprove) return { ok: false, error: 'You do not have access to social publishing.', code: 'forbidden' }
  const ctx = await repo.messageContext(messageId)
  if (!ctx || ctx.message.deleted_at) return { ok: false, error: 'Message not found.', code: 'invalid' }
  if (!(await repo.isMember(ctx.message.conversation_id, actor.employeeId))) return { ok: false, error: 'You are not a member of this conversation.', code: 'forbidden' }
  const decision = decisionOf(ctx.message.metadata)
  if (!decision || decision.status !== 'approved') return { ok: false, error: 'Approve the design first.', code: 'not_approved' }

  const flags = opts.flags ?? capabilityFlagsFromEnv()
  const resolution = await scopeFor(repo, ctx, opts.pickedClientId, opts.pickableClientIds)
  const scope: PublishScope | null = resolution.kind === 'ok' ? resolution.scope : null
  const clientResolution: SheetData['clientResolution'] = resolution.kind === 'conflict' ? 'conflict'
    : resolution.kind === 'pick' || resolution.via === 'picked' ? 'pick' : 'linked'

  const { media, problems } = publishableMedia(ctx.attachments, { durationMs: (ctx.message.metadata?.durationMs as number | undefined) ?? null })
  const groups = await repo.groupsForMessage(messageId)
  const open = groups.find(g => g.approval_at && new Date(g.approval_at).getTime() === new Date(decision.at).getTime()
    && ['draft', 'awaiting_approval', 'scheduled', 'needs_review'].includes(g.status) && !g.repost_of) ?? null
  const publishedBefore = groups.some(g => g.status === 'done')
  const openDeliveries = open ? await repo.deliveries([open.id]) : []
  const earlier = groups.filter(g => g.id !== open?.id).map(g => g.id)
  const postedRows = earlier.length ? (await repo.deliveries(earlier)).filter(x => x.status === 'published') : []

  let accounts: SheetAccount[] = []
  let selected: string[] = []
  let needsChoice: SheetData['needsChoice'] = []
  let timezone = timezoneForClient(null, null)
  let times: TimeChoice[] = []
  let client: SheetData['client'] = null
  let aiCaptions = true
  let approvalPolicy: SheetData['approvalPolicy'] = 'approver'
  if (scope) {
    // A brand reached without an in-house client has no Client Card, saved
    // defaults or posting slots: the sheet works, with the caption typed.
    const cid = scope.clientId
    const [info, rows, preset, slots, brand] = await Promise.all([
      cid ? repo.clientName(cid) : Promise.resolve(null), accountsIn(repo, scope),
      cid ? repo.preset(cid) : Promise.resolve(null), cid ? repo.slots(cid) : Promise.resolve([]),
      scope.kind === 'brand' ? repo.brandName(scope.brandId) : Promise.resolve(null),
    ])
    client = scope.kind === 'brand'
      ? { id: cid ?? brandPickId(scope.brandId), name: info?.name ?? brand ?? 'Cirqle' }
      : { id: scope.clientId, name: info?.name ?? 'Client' }
    accounts = rows.map(a => ({ id: a.id, platform: a.platform, label: accountLabel(a), name: a.name, picture: a.profile_picture_url ?? null, state: accountStateIn(a, scope) }))
      .filter(a => a.state !== 'wrong_client')
    const def = defaultTargets(rows, scope, preset)
    selected = open ? [...new Set(openDeliveries.filter(d => d.status !== 'cancelled').map(d => d.account_id).filter(Boolean) as string[])] : def.selected
    needsChoice = def.needsChoice
    timezone = open?.timezone ?? timezoneForClient(preset?.timezone, info?.country ?? null)
    aiCaptions = !!cid && preset?.ai_captions !== false
    approvalPolicy = preset?.approval_policy === 'client' ? 'client' : 'approver'
    times = suggestTimes({
      now: opts.now, tz: timezone,
      plannedDate: ctx.planItem?.scheduled_date, plannedTime: ctx.planItem?.scheduled_time,
      slots, expiresOn: ctx.planItem?.expires_on ?? null,
    })
  }

  const facts = media.map(m => ({ kind: m.kind, width: m.width, height: m.height, durationS: m.durationS }))
  const placements: SheetData['placements'] = {}
  for (const a of accounts) placements[a.id] = placementOptions(a.platform, facts, flags)

  // Reviewed copy wins over anything newly generated.
  const groupCopy = open?.copy as { caption?: string; hashtags?: string } | undefined
  const copy: SheetData['copy'] = groupCopy?.caption || groupCopy?.hashtags
    ? { caption: groupCopy.caption ?? '', hashtags: groupCopy.hashtags ?? '', source: 'group' }
    : ctx.planItem?.queue_caption || ctx.planItem?.queue_hashtags
      ? { caption: ctx.planItem.queue_caption ?? '', hashtags: ctx.planItem.queue_hashtags ?? '', source: 'queue' }
      : { caption: '', hashtags: '', source: 'none' }

  return {
    ok: true,
    data: {
      messageId, conversationId: ctx.message.conversation_id,
      approvalAt: decision.at, approvedBy: decision.byCqid ?? '',
      client, ownPages: scope?.kind === 'brand', clientResolution,
      conflictClientIds: resolution.kind === 'conflict' ? resolution.clientIds : undefined,
      pickableClientIds: clientResolution === 'pick' ? opts.pickableClientIds : undefined,
      media: media.map(m => ({ attachmentId: m.attachmentId, kind: m.kind, fileName: m.fileName, width: m.width, height: m.height, durationS: m.durationS, compressed: m.compressed })),
      mediaProblems: problems,
      accounts, selectedAccountIds: selected, needsChoice, placements,
      suggestedPlacement: suggestedPlacement(facts, ctx.planItem?.content_type),
      timezone, times, copy,
      planItem: ctx.planItem ? { id: ctx.planItem.id, title: ctx.planItem.title, date: ctx.planItem.scheduled_date, time: ctx.planItem.scheduled_time } : null,
      openGroup: open ? { id: open.id, status: open.status, updatedAt: open.updated_at, deliveries: openDeliveries } : null,
      publishedBefore,
      posted: postedRows
        .sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? ''))
        .map(x => { const a = accounts.find(y => y.id === x.account_id); return { ...x, accountLabel: a?.label ?? 'Account', platform: a?.platform ?? null } }),
      permissions: { prepare: actor.canPrepare || actor.canApprove, approve: actor.canApprove },
      aiCaptions, approvalPolicy,
    },
  }
}

// ── Saving ──────────────────────────────────────────────────────────────────

export type SaveMode = 'draft' | 'approval' | 'schedule' | 'publish_now'

export interface SaveInput {
  messageId: string
  approvalAt: string
  /** Fresh per press of the final button; a retried request reuses it. */
  commandKey: string
  /** Editing an open intent (reopened sheet). */
  groupId?: string | null
  groupUpdatedAt?: string | null
  /**
   * Only for a chat with nothing linked: the client picked, or the pick id of
   * one of Cirqle's own brands (resolve.brandPickId).
   */
  pickedClientId?: string | null
  pickableClientIds?: string[]
  choice: BatchChoice
  /** The person confirmed this is a deliberate second posting. */
  allowRepost?: boolean
  /** Required where the client's policy is client sign-off. */
  clientSignedOff?: boolean
}

export interface SaveResult {
  groupId: string
  status: string
  plan: Pick<BatchPlan, 'actionLabel' | 'whenLabel' | 'counts' | 'warnings'>
  deliveryIds: string[]
  /** True when this exact command had already been saved (a retried click). */
  replay: boolean
}

export function deliveryKeyFor(commandKey: string, accountId: string, placement: Placement): string {
  return `${commandKey}:${accountId}:${placement}`
}

export async function saveBatch(
  repo: PublishRepo, actor: Actor, mode: SaveMode, input: SaveInput,
  opts: { now: Date; flags?: CapabilityFlags },
): Promise<Ok<SaveResult> | Fail> {
  // 1. Who may do this.
  if ((mode === 'schedule' || mode === 'publish_now') && !actor.canApprove) {
    return { ok: false, error: 'Only someone who can approve social posts can schedule or publish. Send it for approval instead.', code: 'forbidden' }
  }
  if ((mode === 'draft' || mode === 'approval') && !actor.canPrepare && !actor.canApprove) {
    return { ok: false, error: 'You do not have permission to prepare social posts.', code: 'forbidden' }
  }
  if (!input.commandKey || input.commandKey.length < 8) return { ok: false, error: 'Missing request key.', code: 'invalid' }

  // 2. A retried click: hand back what was saved.
  const replay = await repo.groupByCommand(input.commandKey)
  if (replay) {
    const ds = await repo.deliveries([replay.id])
    return { ok: true, data: { groupId: replay.id, status: replay.status, plan: { actionLabel: '', whenLabel: null, counts: { posts: 0, stories: 0, manual: 0 }, warnings: [] }, deliveryIds: ds.map(d => d.id), replay: true } }
  }

  // 3. The message, its approval and its client, all from stable ids.
  const ctx = await repo.messageContext(input.messageId)
  if (!ctx || ctx.message.deleted_at) return { ok: false, error: 'Message not found.', code: 'invalid' }
  if (!(await repo.isMember(ctx.message.conversation_id, actor.employeeId))) return { ok: false, error: 'You are not a member of this conversation.', code: 'forbidden' }
  const decision = decisionOf(ctx.message.metadata)
  if (!approvalStillValid(decision, input.approvalAt)) {
    return { ok: false, error: 'The approval on this design changed while the sheet was open. Close it and open Schedule again.', code: 'conflict' }
  }
  const resolution = await scopeFor(repo, ctx, input.pickedClientId, input.pickableClientIds)
  if (resolution.kind === 'conflict') return { ok: false, error: 'This chat is linked to two different clients. Fix the link on the task or plan first.', code: 'client_conflict' }
  if (resolution.kind === 'pick') return { ok: false, error: 'Pick who this design is for.', code: 'needs_client' }
  const scope = resolution.scope
  // Own accounts have no client: a delivery to one is stored as the Social
  // composer stores it, and the group keeps the in-house client when there is one.
  const clientId = deliveryClientId(scope)

  const preset = scope.clientId ? await repo.preset(scope.clientId) : null
  if ((mode === 'schedule' || mode === 'publish_now') && preset?.approval_policy === 'client' && !input.clientSignedOff) {
    return { ok: false, error: 'This client signs off posts themselves. Confirm the client’s sign-off before scheduling.', code: 'forbidden' }
  }

  // 4. Media: the approved files of THIS message only, in their order.
  const { media } = publishableMedia(ctx.attachments, { durationMs: (ctx.message.metadata?.durationMs as number | undefined) ?? null })
  if (media.length === 0) return { ok: false, error: 'This message has no publishable image or video.', code: 'invalid' }

  // 5. Accounts: this client's (or this brand's own), eligible now (drafts may name one needing reconnect).
  const accounts = await accountsIn(repo, scope)
  const usable = accounts.filter(a => {
    const s = accountStateIn(a, scope)
    return s === 'ready' || ((mode === 'draft' || mode === 'approval') && s === 'reconnect')
  })
  for (const t of input.choice.targets) {
    const a = accounts.find(x => x.id === t.accountId)
    if (!a || accountStateIn(a, scope) === 'wrong_client') {
      return { ok: false, error: scope.kind === 'brand' ? 'An account picked is not one of this brand’s own pages.' : 'An account picked is not connected for this client.', code: 'invalid' }
    }
    if (!usable.some(x => x.id === t.accountId)) {
      const s = accountStateIn(a, scope)
      return { ok: false, error: `${accountLabel(a)}: ${s === 'reconnect' ? 'reconnect this account first' : 'publishing is switched off for this account'}.`, code: 'invalid' }
    }
  }

  const flags = opts.flags ?? capabilityFlagsFromEnv()
  const planMode = mode === 'publish_now' ? 'publish_now' : mode === 'schedule' ? 'schedule' : 'draft'
  const plan = planBatch({
    choice: input.choice,
    accounts: usable.map(a => ({ id: a.id, platform: a.platform, label: accountLabel(a) })),
    media: media.map(m => ({ attachmentId: m.attachmentId, kind: m.kind, width: m.width, height: m.height, durationS: m.durationS })),
    flags, now: opts.now, mode: planMode, expiresOn: input.choice.expiresOn ?? ctx.planItem?.expires_on ?? null,
  })
  if (plan.problems.length) return { ok: false, error: plan.problems[0].message, code: 'invalid' }

  // 6. One open intent per approval. Reopening edits it; a second one is refused.
  const groups = await repo.groupsForMessage(input.messageId)
  const open = groups.find(g => g.approval_at && new Date(g.approval_at).getTime() === new Date(decision!.at).getTime()
    && ['draft', 'awaiting_approval', 'scheduled', 'needs_review'].includes(g.status) && !g.repost_of) ?? null
  if (open && open.id !== input.groupId) {
    return { ok: false, error: 'This design already has a schedule. Reopen it from the bubble to change it.', code: 'conflict' }
  }
  const published = groups.filter(g => g.status === 'done')
  if (!open && published.length && !input.allowRepost) {
    return { ok: false, error: 'This design was already posted. Posting it again makes a second, separate post. Confirm to continue.', code: 'duplicate' }
  }

  const status = mode === 'draft' ? 'draft' : mode === 'approval' ? 'awaiting_approval' : 'scheduled'
  const copy = { caption: input.choice.caption, hashtags: input.choice.hashtags, altText: input.choice.altText ?? null, firstComment: input.choice.firstComment ?? null }
  const isConfirm = mode === 'schedule' || mode === 'publish_now'

  let group: GroupRow | null
  if (open) {
    if (!input.groupUpdatedAt) return { ok: false, error: 'Reopen the schedule to edit it.', code: 'conflict' }
    const current = await repo.deliveries([open.id])
    if (current.some(d => d.status === 'publishing' || d.status === 'published')) {
      return { ok: false, error: 'Part of this schedule is being published or is already live. Change the remaining destinations from Manage.', code: 'conflict' }
    }
    // Claim the edit first (compare-and-set), THEN replace the deliveries, so a
    // stale second editor changes nothing.
    group = await repo.updateGroup(open.id, input.groupUpdatedAt, {
      status, copy, timezone: input.choice.timezone, command_key: input.commandKey,
      ...(isConfirm ? { confirmed_by: actor.employeeId } : {}),
    })
    if (!group) return { ok: false, error: 'Someone else changed this schedule a moment ago. Close the sheet and open it again.', code: 'conflict' }
    const notCancelled = await repo.cancelPending(open.id)
    if (notCancelled.length) {
      return { ok: false, error: 'Part of this schedule started publishing just now. Refresh to see it.', code: 'conflict' }
    }
  } else {
    group = await repo.insertGroup({
      client_id: scope.clientId, message_id: ctx.message.id, conversation_id: ctx.message.conversation_id,
      approval_at: decision!.at, attachment_ids: media.map(m => m.attachmentId),
      calendar_item_id: ctx.planItem?.id ?? null, timezone: input.choice.timezone,
      status, copy, command_key: input.commandKey,
      repost_of: published.length && input.allowRepost ? published[0].id : null,
      created_by: actor.employeeId, confirmed_by: isConfirm ? actor.employeeId : null,
    })
  }

  // 7. One delivery per account + placement, each with its own key.
  const byAtt = new Map(media.map(m => [m.attachmentId, m]))
  const rows: DeliveryInsert[] = plan.deliveries.map(d => ({
    group_id: group!.id, client_id: clientId, account_id: d.accountId, content_type: d.contentType,
    status, caption: d.caption, hashtags: d.hashtags, first_comment: d.firstComment, alt_text: d.altText,
    share_to_feed: d.shareToFeed, media: [],
    media_refs: d.attachmentIds.map(id => {
      const m = byAtt.get(id)!
      const y = d.fit?.[id]
      return { attachmentId: id, storagePath: m.storagePath, kind: m.kind, mime: m.mime, width: m.width, height: m.height, durationS: m.durationS, sizeBytes: m.sizeBytes, ...(m.fallbackPath ? { fallbackPath: m.fallbackPath } : {}), ...(y != null ? { crop: { aspect: '4:5' as const, y } } : {}) }
    }),
    scheduled_at: d.at, timezone: input.choice.timezone, expires_on: input.choice.expiresOn ?? ctx.planItem?.expires_on ?? null,
    source_message_id: ctx.message.id, source_approval_at: decision!.at,
    idempotency_key: deliveryKeyFor(input.commandKey, d.accountId, d.placement),
    created_by: actor.employeeId,
    approved_by: isConfirm ? actor.employeeId : null,
    approved_at: isConfirm ? opts.now.toISOString() : null,
    dispatch_stage: isConfirm ? 'queued' : null,
  }))
  const ids = await repo.insertDeliveries(rows)
  return {
    ok: true,
    data: {
      groupId: group!.id, status,
      plan: { actionLabel: plan.actionLabel, whenLabel: plan.whenLabel, counts: plan.counts, warnings: plan.warnings },
      deliveryIds: ids.map(r => r.id), replay: false,
    },
  }
}

// ── After saving ────────────────────────────────────────────────────────────

const CANCELLABLE = ['draft', 'awaiting_approval', 'scheduled', 'needs_review', 'manual_required', 'failed']

export async function cancelDelivery(repo: PublishRepo, actor: Actor, deliveryId: string): Promise<Ok<null> | Fail> {
  if (!actor.canPrepare && !actor.canApprove) return { ok: false, error: 'You do not have permission to change social posts.', code: 'forbidden' }
  const d = await repo.delivery(deliveryId)
  if (!d) return { ok: false, error: 'Not found.', code: 'invalid' }
  if (d.status === 'publishing') {
    if (d.dispatch_stage === 'submitting' || d.dispatch_stage === 'checking') {
      return { ok: false, error: 'This is being published right now and may already be live. Cirqle will show the real outcome.', code: 'conflict' }
    }
    // Not yet handed to Meta: taking the lease away stops the worker before it submits.
    const ok = await repo.updateDelivery(deliveryId, ['publishing'], { status: 'cancelled', lease_owner: null })
    return ok ? { ok: true, data: null } : { ok: false, error: 'It moved on a moment ago. Refresh to see its state.', code: 'conflict' }
  }
  if (!CANCELLABLE.includes(d.status)) return { ok: false, error: d.status === 'published' ? 'This is already published. Delete it from the post itself if needed.' : 'This cannot be cancelled now.', code: 'conflict' }
  const ok = await repo.updateDelivery(deliveryId, CANCELLABLE, { status: 'cancelled', next_attempt_at: null })
  return ok ? { ok: true, data: null } : { ok: false, error: 'It changed a moment ago. Refresh to see its state.', code: 'conflict' }
}

/** Retry ONE destination whose failure is confirmed. Successful ones are never touched. */
export async function retryDelivery(repo: PublishRepo, actor: Actor, deliveryId: string, now: Date, opts?: { confirmedNotLive?: boolean }): Promise<Ok<null> | Fail> {
  if (!actor.canApprove) return { ok: false, error: 'Only someone who can approve social posts can retry.', code: 'forbidden' }
  const d = await repo.delivery(deliveryId)
  if (!d) return { ok: false, error: 'Not found.', code: 'invalid' }
  if (d.status === 'needs_review' && d.needs_review_reason === 'unconfirmed' && !opts?.confirmedNotLive) {
    return { ok: false, error: 'Meta did not confirm this one. Check the account first: retrying could post it twice.', code: 'conflict' }
  }
  if (d.status === 'needs_review' && d.needs_review_reason === 'approval_changed') {
    return { ok: false, error: 'The design approval changed. Open Schedule again to confirm the current version.', code: 'conflict' }
  }
  const allowed = opts?.confirmedNotLive ? ['failed', 'needs_review'] : ['failed']
  const ok = await repo.updateDelivery(deliveryId, allowed, {
    status: 'scheduled', scheduled_at: now.toISOString(), publish_attempts: 0, check_attempts: 0,
    next_attempt_at: null, publish_error: null, needs_review_reason: null,
    dispatch_stage: 'queued', provider_ids: null, approved_by: actor.employeeId, approved_at: now.toISOString(),
  })
  return ok ? { ok: true, data: null } : { ok: false, error: 'Only a failed destination can be retried.', code: 'conflict' }
}

/** A person posted it by hand and says so. Only then is it marked posted. */
export async function markPostedManually(repo: PublishRepo, actor: Actor, deliveryId: string, now: Date, permalink?: string | null): Promise<Ok<null> | Fail> {
  if (!actor.canPrepare && !actor.canApprove) return { ok: false, error: 'You do not have permission to change social posts.', code: 'forbidden' }
  const ok = await repo.updateDelivery(deliveryId, ['manual_required', 'needs_review'], {
    status: 'published', posted_manually: true, published_at: now.toISOString(), permalink: permalink ?? null, publish_error: null,
  })
  return ok ? { ok: true, data: null } : { ok: false, error: 'This one is not waiting for a manual post.', code: 'conflict' }
}

// ── Bubble status ───────────────────────────────────────────────────────────

export type BubbleState = 'draft' | 'needs_approval' | 'scheduled' | 'processing' | 'published' | 'partly_published' | 'needs_attention' | 'manual' | 'needs_review' | 'checking'

export interface BubbleStatus {
  groupId: string
  state: BubbleState
  label: string
  at: string | null
  timezone: string
  platforms: ('instagram' | 'facebook_page')[]
  deliveries: DeliveryView[]
}

export function summarizeGroup(group: GroupRow, deliveries: DeliveryView[], platformOf: (accountId: string | null) => 'instagram' | 'facebook_page' | null): BubbleStatus {
  const live = deliveries.filter(d => d.status !== 'cancelled')
  const n = (s: string) => live.filter(d => d.status === s).length
  const total = live.length
  const published = n('published')
  let state: BubbleState
  if (group.status === 'needs_review' || n('needs_review') > 0) state = live.some(d => d.dispatch_stage === 'checking') ? 'needs_attention' : 'needs_review'
  else if (total > 0 && published === total) state = 'published'
  else if (published > 0 && n('failed') + n('needs_review') > 0) state = 'partly_published'
  else if (n('failed') > 0) state = published > 0 ? 'partly_published' : 'needs_attention'
  else if (live.some(d => d.status === 'publishing' && d.dispatch_stage === 'checking')) state = 'checking'
  else if (n('publishing') > 0) state = 'processing'
  else if (n('manual_required') > 0) state = 'manual'
  else if (published > 0) state = 'partly_published'
  else if (group.status === 'awaiting_approval') state = 'needs_approval'
  else if (group.status === 'draft') state = 'draft'
  else state = 'scheduled'
  const LABEL: Record<BubbleState, string> = {
    draft: 'Draft', needs_approval: 'Needs approval', scheduled: 'Scheduled', processing: 'Processing',
    published: 'Published', partly_published: 'Partly published', needs_attention: 'Needs attention',
    manual: 'Manual posting required', needs_review: 'Needs review', checking: 'Checking publication',
  }
  const times = live.map(d => d.scheduled_at).filter(Boolean).sort() as string[]
  return {
    groupId: group.id, state, label: LABEL[state], at: times[0] ?? null, timezone: group.timezone,
    platforms: [...new Set(live.map(d => platformOf(d.account_id)).filter(Boolean) as ('instagram' | 'facebook_page')[])],
    deliveries: live,
  }
}
