'use server'

/**
 * Design preview — the one write a client can make: record a decision.
 *
 * SECURITY. There is no session here and deliberately no permission check: the
 * link's token IS the credential. So the action re-checks it on every call
 * (it must exist, not be revoked, not be expired) and the token decides which
 * design is written to. The browser names a token and never an id.
 *
 * What the browser sends is checked with zod before the database is touched.
 * The version it sends is the one that was on screen; a decision about an
 * older version than the link now shows is refused rather than recorded
 * against a design the client has not seen.
 *
 * Rate limits: attempts per link in memory (first line), recorded decisions
 * per link counted in the database (holds across servers).
 */
import { after } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { logActivity } from '@/lib/activity/log'
import { createNotification, notifyAdmins } from '@/lib/notifications/create'
import { findPreviewByToken } from '@/lib/design-previews/load'
import {
  FEEDBACK_MAX_PER_WINDOW, FEEDBACK_NOTIFICATION, FEEDBACK_WINDOW_MS, TOO_MANY, createAttemptLimiter, feedbackNotice, parseFeedback,
} from '@/lib/design-previews/feedback'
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

/** Twenty tries per link in ten minutes, on this server. */
const attemptAllowed = createAttemptLimiter(20, FEEDBACK_WINDOW_MS)

export async function submitPreviewFeedback(input: unknown): Promise<FeedbackResult> {
  const parsed = parseFeedback(input)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const { token, version, decision, name } = parsed.data
  const note = parsed.data.note || null

  if (!attemptAllowed(hashPreviewToken(token))) return { ok: false, error: TOO_MANY }

  let admin: ReturnType<typeof createAdminClient>
  try { admin = createAdminClient() } catch { return { ok: false, error: 'This could not be saved right now. Please try again shortly.' } }

  const preview = await findPreviewByToken(admin, token)
  if (!preview || preview.state !== 'live' || preview.currentVersion < 1) return { ok: false, error: UNAVAILABLE }
  if (version !== preview.currentVersion) {
    return { ok: false, stale: true, error: 'A newer version of this design is ready. Reload to see it, then send your decision.' }
  }

  const since = new Date(Date.now() - FEEDBACK_WINDOW_MS).toISOString()
  const recent = await admin.from('design_preview_feedback').select('id', { count: 'exact', head: true })
    .eq('preview_id', preview.id).gte('created_at', since)
  if (recent.error) return { ok: false, error: 'This could not be saved right now. Please try again shortly.' }
  if ((recent.count ?? 0) >= FEEDBACK_MAX_PER_WINDOW) return { ok: false, error: TOO_MANY }

  const { data: row, error } = await admin.from('design_preview_feedback')
    .insert({ preview_id: preview.id, version, decision, client_name: name, note })
    .select('id, created_at').single()
  if (error || !row) return { ok: false, error: 'This could not be saved right now. Please try again shortly.' }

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
      const [client, owners] = await Promise.all([
        admin.from('clients').select('name').eq('id', preview.clientId).maybeSingle(),
        Promise.all([
          admin.from('design_previews').select('created_by').eq('id', preview.id).maybeSingle(),
          admin.from('design_preview_versions').select('uploaded_by').eq('preview_id', preview.id).eq('version', version).maybeSingle(),
        ]),
      ])
      const clientName = (client.data as { name?: string } | null)?.name ?? 'A client'
      const notice = feedbackNotice({ clientName, title: preview.title, version, decision, who: name, note })
      const content = {
        type: FEEDBACK_NOTIFICATION, ...notice,
        link: `/dashboard/clients/${preview.clientId}#design-previews`,
        // One notification per person per decision, however they qualify for it.
        sourceKey: `${FEEDBACK_NOTIFICATION}:${row.id}`,
      }
      await notifyAdmins(content)
      const involved = new Set<string>()
      const createdBy = (owners[0].data as { created_by?: string | null } | null)?.created_by
      const uploadedBy = (owners[1].data as { uploaded_by?: string | null } | null)?.uploaded_by
      if (createdBy) involved.add(createdBy)
      if (uploadedBy) involved.add(uploadedBy)
      for (const employeeId of involved) await createNotification({ ...content, employeeId })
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
