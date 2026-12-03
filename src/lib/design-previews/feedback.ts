/**
 * Design previews — what a client may send back, and how staff are told.
 *
 * The client has no account: the link's token is the only credential, and it
 * grants two verbs (approve, request changes) on one design. Everything they
 * type is untrusted, so it is checked here with zod before the action looks at
 * the database, and the same limits are constraints on the table.
 */
import { z } from 'zod'
import { DECISION_LABEL, NAME_MAX, NOTE_MAX, NOTE_MIN, PREVIEW_DECISIONS, TOKEN_RE, type PreviewDecision } from './rules'

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim()

export const feedbackSchema = z.object({
  token: z.string().regex(TOKEN_RE, 'This link is not valid.'),
  version: z.number().int().min(1).max(100_000),
  decision: z.enum(PREVIEW_DECISIONS),
  name: z.string().max(400).transform(oneLine)
    .pipe(z.string().min(2, 'Please enter your name.').max(NAME_MAX, 'That name is too long.')),
  note: z.string().max(NOTE_MAX * 2).optional().transform(v => (v ?? '').trim())
    .pipe(z.string().max(NOTE_MAX, `Please keep the note under ${NOTE_MAX} characters.`)),
}).superRefine((value, ctx) => {
  if (value.decision === 'changes_requested' && value.note.length < NOTE_MIN) {
    ctx.addIssue({ code: 'custom', path: ['note'], message: 'Please say what you would like changed.' })
  }
})

export type FeedbackInput = z.infer<typeof feedbackSchema>

/** Check what the browser sent. The first problem is returned in words a client can act on. */
export function parseFeedback(input: unknown): { ok: true; data: FeedbackInput } | { ok: false; error: string } {
  const parsed = feedbackSchema.safeParse(input)
  if (parsed.success) return { ok: true, data: parsed.data }
  const issue = parsed.error.issues[0]
  const ours = issue && (issue.path[0] === 'name' || issue.path[0] === 'note' || issue.path[0] === 'token')
  return { ok: false, error: ours && issue.message ? issue.message : 'That could not be sent. Reload the page and try again.' }
}

// ── Rate limits ──────────────────────────────────────────────────────────────

/** Decisions one link may record in a window. Counted in the database, so it holds across servers. */
export const FEEDBACK_WINDOW_MS = 10 * 60 * 1000
export const FEEDBACK_MAX_PER_WINDOW = 5
export const TOO_MANY = 'Too many responses were sent from this link. Please wait a few minutes and try again.'

/**
 * Attempts per key in a sliding window, held in memory. One server instance
 * only, so it is the cheap first line (it keeps a script from reaching the
 * database at all); the count of recorded decisions is the real limit.
 */
export function createAttemptLimiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>()
  return (key: string, now: number = Date.now()): boolean => {
    const recent = (hits.get(key) ?? []).filter(t => now - t < windowMs)
    if (recent.length >= max) { hits.set(key, recent); return false }
    recent.push(now)
    hits.set(key, recent)
    if (hits.size > 5000) {
      for (const [k, times] of hits) if (!times.some(t => now - t < windowMs)) hits.delete(k)
    }
    return true
  }
}

// ── Telling staff ────────────────────────────────────────────────────────────

export const FEEDBACK_NOTIFICATION = 'design_preview_feedback'

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The bell notification: which client, what they decided, who said so, and their note. */
export function feedbackNotice(input: {
  clientName: string; title: string; version: number; decision: PreviewDecision; who: string; note: string | null
}): { title: string; message: string } {
  const note = oneLine(input.note ?? '')
  return {
    title: clip(`${DECISION_LABEL[input.decision]} · ${input.clientName}`, 120),
    message: clip(`${input.title} · Version ${input.version} · ${input.who}${note ? `: ${note}` : ''}`, 400),
  }
}
