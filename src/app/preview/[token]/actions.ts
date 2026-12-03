'use server'

/**
 * Design preview — the two writes a client can make: record a decision
 * (approve / request changes), and leave a comment on the design.
 *
 * SECURITY. There is no session here and deliberately no permission check: the
 * link's token IS the credential. So each action re-checks it on every call
 * (it must exist, not be revoked, not be expired) and the token decides which
 * design is written to. The browser names a token and never an id.
 *
 * What the browser sends is checked with zod before the database is touched.
 * The version it sends is the one that was on screen; a decision or a comment
 * about an older version than the link now shows is refused rather than
 * recorded against a design the client has not seen.
 *
 * Rate limits: attempts per link in memory (first line), recorded rows per
 * link counted in the database (holds across servers).
 */
import { after } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { logActivity } from '@/lib/activity/log'
import { createNotification, notifyAdmins } from '@/lib/notifications/create'
import { findPreviewByToken, previewsNotInstalled, type LinkedPreview } from '@/lib/design-previews/load'
import {
  FEEDBACK_MAX_PER_WINDOW, FEEDBACK_NOTIFICATION, FEEDBACK_WINDOW_MS, TOO_MANY, createAttemptLimiter, feedbackNotice, parseFeedback,
} from '@/lib/design-previews/feedback'
import {
  COMMENTS_PER_VERSION_MAX, COMMENT_COLUMNS, COMMENT_MAX_PER_WINDOW, COMMENT_NOTICE_QUIET_MS, COMMENT_WINDOW_MS, TOO_MANY_COMMENTS,
  VERSION_FULL, commentNotice, parseComment, publicComment, type CommentRow, type PublicComment,
} from '@/lib/design-previews/comments'
import type { PreviewDecision } from '@/lib/design-previews/rules'
import { hashPreviewToken } from '@/lib/design-previews/token'

export interface RecordedDecision {
  decision: PreviewDecision
  name: string
  note: string | null
  version: number
  at: string
}

export type FeedbackResult =
  | { ok: true; data: RecordedDecision }
  /** `stale`: a newer version was uploaded while this one was on screen. */
  | { ok: false; error: string; stale?: boolean }

const UNAVAILABLE = 'This link is no longer active. Ask your Cirqle contact for a new one.'
const NOT_SAVED = 'This could not be saved right now. Please try again shortly.'

type Admin = ReturnType<typeof createAdminClient>

/**
 * Tell the people who should know about something a client did on a preview:
 * every admin, whoever made the preview and whoever uploaded the version.
 * One notification per person, however they qualify for it.
 */
async function tellStaff(
  admin: Admin, preview: LinkedPreview, version: number,
  content: { type: typeof FEEDBACK_NOTIFICATION; title: string; message: string; link: string; sourceKey: string },
) {
  const owners = await Promise.all([
    admin.from('design_previews').select('created_by').eq('id', preview.id).maybeSingle(),
    admin.from('design_preview_versions').select('uploaded_by').eq('preview_id', preview.id).eq('version', version).maybeSingle(),
  ])
  await notifyAdmins(content)
  const involved = new Set<string>()
  const createdBy = (owners[0].data as { created_by?: string | null } | null)?.created_by
  const uploadedBy = (owners[1].data as { uploaded_by?: string | null } | null)?.uploaded_by
  if (createdBy) involved.add(createdBy)
  if (uploadedBy) involved.add(uploadedBy)
  for (const employeeId of involved) await createNotification({ ...content, employeeId })
}

const clientNameOf = async (admin: Admin, clientId: string): Promise<string> => {
  const { data } = await admin.from('clients').select('name').eq('id', clientId).maybeSingle()
  return (data as { name?: string } | null)?.name ?? 'A client'
}

/** Twenty tries per link in ten minutes, on this server. */
const attemptAllowed = createAttemptLimiter(20, FEEDBACK_WINDOW_MS)

export async function submitPreviewFeedback(input: unknown): Promise<FeedbackResult> {
  const parsed = parseFeedback(input)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const { token, version, decision, name } = parsed.data
  const note = parsed.data.note || null

  if (!attemptAllowed(hashPreviewToken(token))) return { ok: false, error: TOO_MANY }

  let admin: ReturnType<typeof createAdminClient>
  try { admin = createAdminClient() } catch { return { ok: false, error: NOT_SAVED } }

  const preview = await findPreviewByToken(admin, token)
  if (!preview || preview.state !== 'live' || preview.currentVersion < 1) return { ok: false, error: UNAVAILABLE }
  if (version !== preview.currentVersion) {
    return { ok: false, stale: true, error: 'A newer version of this design is ready. Reload to see it, then send your decision.' }
  }

  const since = new Date(Date.now() - FEEDBACK_WINDOW_MS).toISOString()
  const recent = await admin.from('design_preview_feedback').select('id', { count: 'exact', head: true })
    .eq('preview_id', preview.id).gte('created_at', since)
  if (recent.error) return { ok: false, error: NOT_SAVED }
  if ((recent.count ?? 0) >= FEEDBACK_MAX_PER_WINDOW) return { ok: false, error: TOO_MANY }

  const { data: row, error } = await admin.from('design_preview_feedback')
    .insert({ preview_id: preview.id, version, decision, client_name: name, note })
    .select('id, created_at').single()
  if (error || !row) return { ok: false, error: NOT_SAVED }

  // The decision is recorded. The status follows it; a failure here must not
  // tell the client their answer was lost, because it was not.
  await admin.from('design_previews')
    .update({ status: decision, updated_at: new Date().toISOString() })
    .eq('id', preview.id).eq('current_version', version)
    .then(undefined, () => undefined)

  // Staff are told after the answer has gone back, so the client is not kept
  // waiting on push services.
  after(async () => {
    try {
      const clientName = await clientNameOf(admin, preview.clientId)
      await tellStaff(admin, preview, version, {
        type: FEEDBACK_NOTIFICATION, ...feedbackNotice({ clientName, title: preview.title, version, decision, who: name, note }),
        link: `/dashboard/clients/${preview.clientId}#design-previews`,
        sourceKey: `${FEEDBACK_NOTIFICATION}:${row.id}`,
      })
      await logActivity({
        actorId: null, entityType: 'client', entityId: preview.clientId, clientId: preview.clientId, category: 'crm',
        action: decision === 'approved' ? 'design_preview_approved' : 'design_preview_changes_requested',
        detail: { preview_id: preview.id, title: preview.title, version, by: name, via: 'share_link' },
      })
    } catch { /* The decision is saved; telling staff is best effort. */ }
  })

  revalidatePath(`/dashboard/clients/${preview.clientId}`)
  return { ok: true, data: { decision, name, note, version, at: row.created_at as string } }
}

// ── Comments ─────────────────────────────────────────────────────────────────

export type CommentResult =
  | { ok: true; data: PublicComment }
  /** `stale`: a newer version was uploaded while this one was on screen. */
  | { ok: false; error: string; stale?: boolean }

const COMMENTS_OFF = 'Comments are not switched on for this design yet. Please send your feedback with "Request changes".'

/** Sixty tries per link in ten minutes, on this server. */
const commentAllowed = createAttemptLimiter(60, COMMENT_WINDOW_MS)

/**
 * A comment on the version on screen, with the spot on the design it is about
 * (or none, for a comment about the whole design).
 *
 * The spot reached the browser as a message from the design's frame, and the
 * design is untrusted, so it is checked here like everything else the client
 * sends: numbers in range, a page inside the design, an anchor of one fixed
 * shape (lib/design-previews/comments.ts).
 */
export async function addPreviewComment(input: unknown): Promise<CommentResult> {
  const parsed = parseComment(input)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const { token, version, name, body, pin } = parsed.data

  if (!commentAllowed(hashPreviewToken(token))) return { ok: false, error: TOO_MANY_COMMENTS }

  let admin: Admin
  try { admin = createAdminClient() } catch { return { ok: false, error: NOT_SAVED } }

  const preview = await findPreviewByToken(admin, token)
  if (!preview || preview.state !== 'live' || preview.currentVersion < 1) return { ok: false, error: UNAVAILABLE }
  if (version !== preview.currentVersion) {
    return { ok: false, stale: true, error: 'A newer version of this design is ready. Reload to see it, then add your comment.' }
  }

  const since = new Date(Date.now() - COMMENT_WINDOW_MS).toISOString()
  const [recent, onVersion] = await Promise.all([
    admin.from('design_preview_comments').select('id', { count: 'exact', head: true })
      .eq('preview_id', preview.id).gte('created_at', since),
    // Highest number first: how many this version holds, and the number the next one takes.
    admin.from('design_preview_comments').select('number')
      .eq('preview_id', preview.id).eq('version', version).order('number', { ascending: false }).limit(COMMENTS_PER_VERSION_MAX),
  ])
  if (recent.error || onVersion.error) {
    return { ok: false, error: previewsNotInstalled(recent.error ?? onVersion.error) ? COMMENTS_OFF : NOT_SAVED }
  }
  if ((recent.count ?? 0) >= COMMENT_MAX_PER_WINDOW) return { ok: false, error: TOO_MANY_COMMENTS }
  const held = (onVersion.data ?? []) as { number: number }[]
  if (held.length >= COMMENTS_PER_VERSION_MAX) return { ok: false, error: VERSION_FULL }

  // Two comments sent at the same moment reach for the same number; the table
  // lets one have it and the other takes the next.
  let number = (Number(held[0]?.number) || 0) + 1
  let row: (CommentRow & { id: string }) | null = null
  for (let attempt = 0; attempt < 5 && !row; attempt++, number++) {
    const { data, error } = await admin.from('design_preview_comments').insert({
      preview_id: preview.id, version, number, author_name: name, body,
      page: pin?.page ?? null, frame_width: pin?.width ?? null, pin_x: pin?.x ?? null, pin_y: pin?.y ?? null,
      anchor: pin?.anchor ?? null, anchor_x: pin?.ax ?? null, anchor_y: pin?.ay ?? null, near_text: pin?.near ?? null,
    }).select(`id, ${COMMENT_COLUMNS}`).single()
    if (data) { row = data as unknown as CommentRow & { id: string }; break }
    if (error?.code !== '23505') return { ok: false, error: previewsNotInstalled(error) ? COMMENTS_OFF : NOT_SAVED }
  }
  if (!row) return { ok: false, error: NOT_SAVED }
  const saved = row

  // Staff are told after the answer has gone back, and only about the first
  // comment of a visit: a client working down a page leaves ten in a row.
  after(async () => {
    try {
      const quietSince = new Date(Date.parse(saved.created_at) - COMMENT_NOTICE_QUIET_MS).toISOString()
      const earlier = await admin.from('design_preview_comments').select('id', { count: 'exact', head: true })
        .eq('preview_id', preview.id).gte('created_at', quietSince).lt('created_at', saved.created_at)
      if (earlier.error || (earlier.count ?? 0) > 0) return
      const clientName = await clientNameOf(admin, preview.clientId)
      await tellStaff(admin, preview, version, {
        type: FEEDBACK_NOTIFICATION, ...commentNotice({ clientName, title: preview.title, version, who: name, body }),
        link: `/dashboard/clients/${preview.clientId}#design-previews`,
        sourceKey: `design_preview_comment:${saved.id}`,
      })
      await logActivity({
        actorId: null, entityType: 'client', entityId: preview.clientId, clientId: preview.clientId, category: 'crm',
        action: 'design_preview_commented',
        detail: { preview_id: preview.id, title: preview.title, version, by: name, via: 'share_link' },
      })
    } catch { /* The comment is saved; telling staff is best effort. */ }
  })

  revalidatePath(`/dashboard/clients/${preview.clientId}`)
  return { ok: true, data: publicComment(saved) }
}
