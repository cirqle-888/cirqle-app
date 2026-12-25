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
  linked_page_account_id?: string | null
}

export type AccountState = 'ready' | 'reconnect' | 'disabled' | 'wrong_client'

/** Whether this account may publish for this client right now. */
export function accountState(a: AccountRow, clientId: string | null): AccountState {
  // Cirqle's own accounts are a separate scope and never the fallback for a client.
  if (clientId && (a.owner_type === 'cirqle' || a.client_id !== clientId)) return 'wrong_client'
  if (!clientId && a.owner_type !== 'cirqle') return 'wrong_client'
  if (a.status === 'needs_reauth' || a.status === 'error' || a.status === 'disconnected') return 'reconnect'
  if (!a.publishing_enabled) return 'disabled'
  return 'ready'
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
export function defaultTargets(accounts: AccountRow[], clientId: string, preset?: PublishPreset | null): { selected: string[]; needsChoice: Platform[] } {
  if (preset?.publishing_paused) return { selected: [], needsChoice: [] }
  const ready = accounts.filter(a => accountState(a, clientId) === 'ready')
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
