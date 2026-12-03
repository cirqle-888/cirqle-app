import 'server-only'

/**
 * Design previews — the reads.
 *
 *   findPreviewByToken   the public side: a link's token → the one preview it
 *                        opens, or null. Used by the viewer, the file route and
 *                        the feedback action, so "is this link good" has one answer.
 *   versionLocation      which store holds a version's files, and where in it.
 *   readDesignPreviews   the dashboard: a client's previews with their
 *                        versions and the feedback on each.
 *
 * People on staff are shown by CQID only, never by name.
 */
import { setupNotInstalled } from '@/lib/clients/setup-load'
import {
  PREVIEW_DECISIONS, PREVIEW_DEVICES, PREVIEW_KINDS, PREVIEW_STATUSES, TOKEN_RE, linkState, parseStoragePrefix,
  type LinkState, type PreviewDecision, type PreviewDevice, type PreviewKind, type PreviewStatus, type SiteLocation,
} from './rules'
import { hashPreviewToken } from './token'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = any

/** The tables are not in this database yet: migration 031 has not been run. */
export const previewsNotInstalled = setupNotInstalled

const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T =>
  (list as readonly string[]).includes(value as string) ? (value as T) : fallback

// ── Public ───────────────────────────────────────────────────────────────────

export interface LinkedPreview {
  id: string
  clientId: string
  title: string
  kind: PreviewKind
  defaultDevice: PreviewDevice
  status: PreviewStatus
  /** 0 when nothing has been uploaded yet. */
  currentVersion: number
  state: LinkState
}

const LINK_COLUMNS = 'id, client_id, title, kind, default_device, status, current_version, expires_at, revoked_at'

/**
 * The preview a token opens. Null for a token of the wrong shape (no database
 * read is made for those) and for one that matches nothing. A revoked or
 * expired link is returned with its `state`, so each caller can refuse it in
 * its own way.
 */
export async function findPreviewByToken(admin: Admin, token: string, now: number = Date.now()): Promise<LinkedPreview | null> {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null
  const { data, error } = await admin.from('design_previews').select(LINK_COLUMNS)
    .eq('token_hash', hashPreviewToken(token)).maybeSingle()
  if (error || !data) return null
  return {
    id: data.id,
    clientId: data.client_id,
    title: data.title,
    kind: oneOf(PREVIEW_KINDS, data.kind, 'website'),
    defaultDevice: oneOf(PREVIEW_DEVICES, data.default_device, 'desktop'),
    status: oneOf(PREVIEW_STATUSES, data.status, 'draft'),
    currentVersion: Number(data.current_version) || 0,
    state: linkState({ revoked_at: data.revoked_at ?? null, expires_at: data.expires_at ?? null }, now),
  }
}

/**
 * Remembered answers of versionLocation. A version's files are in place, and
 * its row final, before any link shows it; after that neither moves. So an
 * answer can be kept for as long as this server instance lives. What is kept
 * is the question in flight, not just its answer: a page asks for forty files
 * at once, and all forty then wait on the one database read.
 */
const located = new Map<string, Promise<SiteLocation | null>>()
const LOCATED_MAX = 500

async function readVersionLocation(admin: Admin, previewId: string, version: number): Promise<SiteLocation | null> {
  try {
    const { data, error } = await admin.from('design_preview_versions').select('storage_prefix')
      .eq('preview_id', previewId).eq('version', version).maybeSingle()
    if (error || !data) return null
    return parseStoragePrefix((data as { storage_prefix?: unknown }).storage_prefix, previewId, version)
  } catch {
    return null
  }
}

/**
 * Where the files of a version are. Null when the version has no row, or its
 * row does not say one of the two places a version can be (rules.ts).
 * Call it only for a version a link already shows.
 */
export function versionLocation(admin: Admin, previewId: string, version: number): Promise<SiteLocation | null> {
  const key = `${previewId}/${version}`
  const known = located.get(key)
  if (known) return known
  if (located.size >= LOCATED_MAX) located.clear()
  const asked = readVersionLocation(admin, previewId, version)
  located.set(key, asked)
  // Only a real answer is worth keeping: "not found" may be a database that
  // could not be reached, and is asked again next time.
  void asked.then(at => { if (!at && located.get(key) === asked) located.delete(key) })
  return asked
}

/** Forget the remembered locations. For tests. */
export const forgetVersionLocations = () => located.clear()

// ── Dashboard ────────────────────────────────────────────────────────────────

export interface PreviewFeedback {
  id: string
  version: number
  decision: PreviewDecision
  clientName: string
  note: string | null
  createdAt: string
}

export interface PreviewVersion {
  version: number
  fileCount: number
  totalBytes: number
  /** CQID of whoever uploaded it. */
  uploadedBy: string | null
  createdAt: string
  feedback: PreviewFeedback[]
}

export interface StaffPreview {
  id: string
  title: string
  kind: PreviewKind
  defaultDevice: PreviewDevice
  status: PreviewStatus
  currentVersion: number
  link: LinkState
  expiresAt: string | null
  createdAt: string
  /** Newest first. Only uploads that finished. */
  versions: PreviewVersion[]
  lastFeedback: PreviewFeedback | null
}

type PreviewRow = {
  id: string; title: string; kind: string; default_device: string; status: string; current_version: number
  expires_at: string | null; revoked_at: string | null; created_at: string
}
type VersionRow = { preview_id: string; version: number; file_count: number; total_bytes: number; uploaded_by: string | null; created_at: string }
type FeedbackRow = { id: string; preview_id: string; version: number; decision: string; client_name: string; note: string | null; created_at: string }

/** Rows → what the client page shows. Pure, so the grouping can be tested without a database. */
export function shapePreviews(
  previews: readonly PreviewRow[], versions: readonly VersionRow[], feedback: readonly FeedbackRow[],
  cqidById: ReadonlyMap<string, string>, now: number = Date.now(),
): StaffPreview[] {
  return previews.map(p => {
    const notes: PreviewFeedback[] = feedback.filter(f => f.preview_id === p.id)
      .map(f => ({
        id: f.id, version: f.version, decision: oneOf(PREVIEW_DECISIONS, f.decision, 'changes_requested'),
        clientName: f.client_name, note: f.note, createdAt: f.created_at,
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const own = versions.filter(v => v.preview_id === p.id && v.file_count > 0)
      .sort((a, b) => b.version - a.version)
      .map(v => ({
        version: v.version, fileCount: v.file_count, totalBytes: Number(v.total_bytes) || 0,
        uploadedBy: v.uploaded_by ? cqidById.get(v.uploaded_by) ?? null : null,
        createdAt: v.created_at, feedback: notes.filter(n => n.version === v.version),
      }))
    return {
      id: p.id, title: p.title,
      kind: oneOf(PREVIEW_KINDS, p.kind, 'website'),
      defaultDevice: oneOf(PREVIEW_DEVICES, p.default_device, 'desktop'),
      status: oneOf(PREVIEW_STATUSES, p.status, 'draft'),
      currentVersion: Number(p.current_version) || 0,
      link: linkState(p, now), expiresAt: p.expires_at, createdAt: p.created_at,
      versions: own, lastFeedback: notes[0] ?? null,
    }
  })
}

export async function readDesignPreviews(admin: Admin, clientId: string): Promise<{ previews: StaffPreview[]; installed: boolean }> {
  const { data, error } = await admin.from('design_previews')
    .select('id, title, kind, default_device, status, current_version, expires_at, revoked_at, created_at')
    .eq('client_id', clientId).order('created_at', { ascending: false }).limit(100)
  if (error) {
    if (previewsNotInstalled(error)) return { previews: [], installed: false }
    throw new Error(error.message)
  }
  const previews = (data ?? []) as PreviewRow[]
  if (!previews.length) return { previews: [], installed: true }
  const ids = previews.map(p => p.id)
  const [versions, feedback] = await Promise.all([
    admin.from('design_preview_versions')
      .select('preview_id, version, file_count, total_bytes, uploaded_by, created_at').in('preview_id', ids).limit(2000),
    admin.from('design_preview_feedback')
      .select('id, preview_id, version, decision, client_name, note, created_at').in('preview_id', ids)
      .order('created_at', { ascending: false }).limit(2000),
  ])
  const versionRows = (versions.data ?? []) as VersionRow[]
  const uploaderIds = [...new Set(versionRows.map(v => v.uploaded_by).filter((id): id is string => !!id))]
  const cqids = new Map<string, string>()
  if (uploaderIds.length) {
    const { data: staff } = await admin.from('employees').select('id, cqid').in('id', uploaderIds)
    for (const e of (staff ?? []) as { id: string; cqid: string | null }[]) if (e.cqid) cqids.set(e.id, e.cqid)
  }
  return { previews: shapePreviews(previews, versionRows, (feedback.data ?? []) as FeedbackRow[], cqids), installed: true }
}
