/**
 * Who this approved design is for, and where it may go — decided from stable
 * ids only. Never from a client's name, the chat title, the last account used
 * or an AI guess. Pure: the loader (service.ts) reads the rows, these
 * functions decide.
 */

import type { Platform } from './capabilities'

export type ClientSource = 'message_work' | 'room_task' | 'room_request' | 'room_plan_item' | 'room_client' | 'calendar_item'

export interface ClientCandidate { source: ClientSource; clientId: string | null }

export type ClientResolution =
  | { kind: 'ok'; clientId: string; sources: ClientSource[] }
  | { kind: 'conflict'; clientIds: string[]; sources: ClientSource[] }
  | { kind: 'none' }

export function resolveClient(candidates: ClientCandidate[]): ClientResolution {
  const linked = candidates.filter(c => !!c.clientId) as { source: ClientSource; clientId: string }[]
  const ids = [...new Set(linked.map(c => c.clientId))]
  if (ids.length === 0) return { kind: 'none' }
  if (ids.length > 1) return { kind: 'conflict', clientIds: ids, sources: linked.map(c => c.source) }
  return { kind: 'ok', clientId: ids[0], sources: linked.map(c => c.source) }
}

export interface AccountRow {
  id: string
  client_id: string | null
  platform: Platform
  name: string
  username: string | null
  profile_picture_url?: string | null
  status: string
  publishing_enabled: boolean
  owner_type?: string | null
  /** Which of Cirqle's own brands an own account belongs to. */
  brand_id?: string | null
  linked_page_account_id?: string | null
}

export type AccountState = 'ready' | 'reconnect' | 'disabled' | 'wrong_client'

function health(a: AccountRow): Exclude<AccountState, 'wrong_client'> {
  if (a.status === 'needs_reauth' || a.status === 'error' || a.status === 'disconnected') return 'reconnect'
  if (!a.publishing_enabled) return 'disabled'
  return 'ready'
}

/**
 * Whether this account may publish for this client right now. With no client
 * the question is "is it one of Cirqle's own accounts": that is how a post to
 * an own account is stored (client_id NULL), by the Social composer and by
 * the chat Schedule sheet alike.
 */
export function accountState(a: AccountRow, clientId: string | null): AccountState {
  // Cirqle's own accounts are a separate scope and never the fallback for a client.
  if (clientId && (a.owner_type === 'cirqle' || a.client_id !== clientId)) return 'wrong_client'
  if (!clientId && a.owner_type !== 'cirqle') return 'wrong_client'
  return health(a)
}

// ── Who a design is published for ───────────────────────────────────────────

/**
 * A customer, or one of Cirqle's own brands (Deal Studio, Memoura, Cirqle
 * itself). A brand may have an in-house client row that stands for it
 * (clients.own_brand_id, see lib/brands/in-house): that row carries its name,
 * Client Card and publishing defaults, but the accounts are the brand's own.
 */
export type PublishScope =
  | { kind: 'client'; clientId: string }
  | { kind: 'brand'; brandId: string; clientId: string | null }

/** What a delivery to this scope stores as its client: own accounts have none. */
export function deliveryClientId(scope: PublishScope): string | null {
  return scope.kind === 'client' ? scope.clientId : null
}

/** Whether this account may publish for this scope right now. */
export function accountStateIn(a: AccountRow, scope: PublishScope): AccountState {
  if (scope.kind === 'client') return accountState(a, scope.clientId)
  // One brand's pages are never offered for another brand's design.
  if (a.owner_type !== 'cirqle' || (a.brand_id ?? null) !== scope.brandId) return 'wrong_client'
  return health(a)
}

/** The id a brand goes by in the "who is this for" list, next to client ids. */
const BRAND_PICK = 'brand:'
export function brandPickId(brandId: string): string { return `${BRAND_PICK}${brandId}` }
export function brandIdFromPick(id: string | null | undefined): string | null {
  return id && id.startsWith(BRAND_PICK) && id.length > BRAND_PICK.length ? id.slice(BRAND_PICK.length) : null
}

export type ScopeResolution =
  | { kind: 'ok'; scope: PublishScope; via: 'client' | 'in_house_client' | 'brand_work' | 'picked' }
  | { kind: 'conflict'; clientIds: string[] }
  | { kind: 'pick' }

/**
 * Decide the scope from stable ids. In order: the one client everything is
 * linked to (an in-house client means its brand); else the one brand the
 * linked internal work belongs to; else whoever the person picked from the
 * list they were offered. Two clients, or two brands, are never guessed
 * between.
 */
export function resolveScope(input: {
  client: ClientResolution
  /** own_brand_id of the resolved client, when it is an in-house client. */
  clientOwnBrandId?: string | null
  /** brand_id of linked work that has no client (internal work for a brand). */
  workBrandIds?: (string | null | undefined)[]
  /** The in-house client of a brand, for brands reached without one. */
  inHouseClientOf?: (brandId: string) => string | null
  pickedId?: string | null
  pickableIds?: string[]
}): ScopeResolution {
  const inHouse = input.inHouseClientOf ?? (() => null)
  if (input.client.kind === 'conflict') return { kind: 'conflict', clientIds: input.client.clientIds }
  if (input.client.kind === 'ok') {
    return input.clientOwnBrandId
      ? { kind: 'ok', via: 'in_house_client', scope: { kind: 'brand', brandId: input.clientOwnBrandId, clientId: input.client.clientId } }
      : { kind: 'ok', via: 'client', scope: { kind: 'client', clientId: input.client.clientId } }
  }
  const brands = [...new Set((input.workBrandIds ?? []).filter(Boolean) as string[])]
  if (brands.length === 1) return { kind: 'ok', via: 'brand_work', scope: { kind: 'brand', brandId: brands[0], clientId: inHouse(brands[0]) } }
  if (input.pickedId && (input.pickableIds ?? []).includes(input.pickedId)) {
    const brandId = brandIdFromPick(input.pickedId)
    return brandId
      ? { kind: 'ok', via: 'picked', scope: { kind: 'brand', brandId, clientId: inHouse(brandId) } }
      : { kind: 'ok', via: 'picked', scope: { kind: 'client', clientId: input.pickedId } }
  }
  return { kind: 'pick' }
}

export function accountLabel(a: Pick<AccountRow, 'platform' | 'name' | 'username'>): string {
  return a.platform === 'instagram' ? `@${a.username ?? a.name}` : a.name
}

export interface PublishPreset {
  ig_account_id?: string | null
  fb_account_id?: string | null
  /** Stays off: a client we prepare for but do not publish to. */
  publishing_paused?: boolean | null
}

/**
 * The destinations to pre-select. A saved preset wins. Without one, a
 * platform is pre-selected only when the client has exactly ONE ready
 * account on it: with two Instagram branches nobody guesses which.
 */
export function defaultTargets(accounts: AccountRow[], scope: PublishScope | string, preset?: PublishPreset | null): { selected: string[]; needsChoice: Platform[] } {
  if (preset?.publishing_paused) return { selected: [], needsChoice: [] }
  const where: PublishScope = typeof scope === 'string' ? { kind: 'client', clientId: scope } : scope
  const ready = accounts.filter(a => accountStateIn(a, where) === 'ready')
  const selected: string[] = []
  const needsChoice: Platform[] = []
  for (const platform of ['instagram', 'facebook_page'] as const) {
    const presetId = platform === 'instagram' ? preset?.ig_account_id : preset?.fb_account_id
    const onPlatform = ready.filter(a => a.platform === platform)
    if (presetId && onPlatform.some(a => a.id === presetId)) { selected.push(presetId); continue }
    if (onPlatform.length === 1) selected.push(onPlatform[0].id)
    else if (onPlatform.length > 1) needsChoice.push(platform)
  }
  return { selected, needsChoice }
}

export interface AttachmentRow {
  id: string
  message_id: string
  storage_path: string
  original_storage_path?: string | null
  file_name: string
  mime_type: string | null
  size_bytes: number | null
  original_size_bytes?: number | null
  width?: number | null
  height?: number | null
}

export interface ApprovedMedia {
  attachmentId: string
  kind: 'image' | 'video'
  mime: string
  /** The best stored copy: the original when one was kept. */
  storagePath: string
  /** The chat copy, when `storagePath` is a kept original: used if the original cannot be read. */
  fallbackPath: string | null
  sizeBytes: number | null
  width: number | null
  height: number | null
  durationS: number | null
  /** Only the shrunk chat copy exists: posting it loses quality. */
  compressed: boolean
  fileName: string
}

export interface MediaProblem { attachmentId: string; fileName: string; message: string }

/** The publishable files of an approved message, in the order they were sent. */
export function publishableMedia(rows: AttachmentRow[], meta?: { durationMs?: number | null }): { media: ApprovedMedia[]; problems: MediaProblem[] } {
  const media: ApprovedMedia[] = []
  const problems: MediaProblem[] = []
  for (const r of rows) {
    const mime = (r.mime_type ?? '').toLowerCase()
    const kind = mime.startsWith('image/') && mime !== 'image/svg+xml' && mime !== 'image/gif' ? 'image' : mime.startsWith('video/') ? 'video' : null
    if (!kind) {
      problems.push({ attachmentId: r.id, fileName: r.file_name,
        message: mime === 'application/pdf' || /\.(pdf|psd|ai|fig|indd)$/i.test(r.file_name)
          ? 'This is a design document. Post an approved image or video export of it.'
          : 'This file type cannot be published.' })
      continue
    }
    const original = r.original_storage_path || null
    // Pictures are shrunk to 1600 px for chat unless the original was kept.
    const compressed = kind === 'image' && !original && (Math.max(r.width ?? 0, r.height ?? 0) <= 1600) && (r.size_bytes ?? 0) > 0
    media.push({
      attachmentId: r.id, kind, mime, storagePath: original ?? r.storage_path,
      fallbackPath: original && kind === 'image' && original !== r.storage_path ? r.storage_path : null,
      sizeBytes: original ? r.original_size_bytes ?? r.size_bytes : r.size_bytes,
      width: r.width ?? null, height: r.height ?? null,
      durationS: kind === 'video' && meta?.durationMs ? Math.round(meta.durationMs / 1000) : null,
      compressed, fileName: r.file_name,
    })
  }
  return { media, problems }
}

export interface DecisionLike { status: string; at: string; byId: string }

/** The approval this schedule rests on is still the current one. */
export function approvalStillValid(current: DecisionLike | null | undefined, approvedAt: string | null | undefined): boolean {
  if (!current || current.status !== 'approved' || !approvedAt) return false
  return new Date(current.at).getTime() === new Date(approvedAt).getTime()
}
