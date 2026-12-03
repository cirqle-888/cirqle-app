/**
 * Design previews — comments a client leaves on the design.
 *
 * On a preview link the client taps a spot on the design and writes what they
 * would like changed there; or writes a comment about the design as a whole.
 * No database and no server-only import here: the viewer, the public action,
 * the dashboard and the tests share this one copy of the rules.
 *
 * WHO IS TRUSTED. Nobody on this path:
 *
 *   · the client has no account. The link's token is the only credential, and
 *     everything they type is checked here with zod before the action looks
 *     at the database. The same limits are constraints on the table.
 *   · the DESIGN is untrusted HTML and JavaScript in a sandboxed frame. The
 *     spot a client tapped reaches the viewer as a message from that frame,
 *     and a design's own script can post messages of the same shape. So a
 *     frame message is parsed by parseFrameMessage() and only ever yields
 *     numbers in range, a path inside the design, an anchor of one fixed
 *     grammar and a few words of plain text. What the client writes is typed
 *     in the viewer, never in the frame, and no comment text or name is ever
 *     sent into the frame: it is told where the pins go and what number each
 *     one has, and nothing else.
 */
import { z } from 'zod'
import { ANCHOR_MAX, FRAME_MARK } from './frame-script'
import { NAME_MAX, TOKEN_RE, extensionOf, sitePath } from './rules'

export { ANCHOR_MAX, FRAME_MARK, VIEWER_MARK } from './frame-script'

export const COMMENT_MAX = 2000
/** How many comments one version takes. Past this the link is being misused, not reviewed. */
export const COMMENTS_PER_VERSION_MAX = 200
/** Comments one link may record in a window. Counted in the database, so it holds across servers. */
export const COMMENT_WINDOW_MS = 10 * 60 * 1000
export const COMMENT_MAX_PER_WINDOW = 30
export const NEAR_MAX = 80

export const TOO_MANY_COMMENTS = 'A lot of comments were sent from this link in a short time. Please wait a few minutes and try again.'
export const VERSION_FULL = `This version already has ${COMMENTS_PER_VERSION_MAX} comments. Please send the rest to your Cirqle contact directly.`

// ── Where a pin sits ─────────────────────────────────────────────────────────

/**
 * The element a pin is attached to, as the frame's script writes it: where to
 * start (the page's <body>, or an element's id) and then, for each step down,
 * a tag name and which child it is.
 *
 *   body>main:nth-child(2)>section:nth-child(1)>h2:nth-child(1)
 *   #pricing>div:nth-child(3)
 *
 * It is handed to querySelector inside the sandboxed frame, so the shape is
 * fixed here: nothing but these two kinds of step can pass, and so nothing
 * that is not a plain structural selector.
 */
export const ANCHOR_RE = /^(?:body|#[A-Za-z][A-Za-z0-9_-]{0,63})(?:>[A-Za-z][A-Za-z0-9-]{0,40}:nth-child\([1-9][0-9]{0,3}\)){0,40}$/

/** A page of the design: a safe path inside the version that names an HTML file. */
export function isPagePath(page: unknown): page is string {
  if (typeof page !== 'string' || !page || page.length > 512 || page.includes('%')) return false
  const at = sitePath(page.split('/'))
  return !!at && at.kind === 'file' && at.path === page && extensionOf(page) === 'html'
}

export interface PreviewPin {
  /** Path of the page inside the design, e.g. "index.html". */
  page: string
  /** The spot on the page: x as a fraction of the page's width, y in pixels from its top. */
  x: number
  y: number
  /** How wide the design was drawn when the pin was placed. */
  width: number
  /** The element that was tapped and the spot inside it (fractions of its box), when there was one. */
  anchor: string | null
  ax: number | null
  ay: number | null
}

const fraction = z.number().min(0).max(1)
// Characters that draw nothing or change the direction of text: turned into a space.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g
const oneLine = (value: string) => value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
// A comment keeps its line breaks and tabs, and loses the other control characters.
const BODY_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

/** A few words of the design, as plain text of one line. */
export const cleanNear = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const text = oneLine(value.slice(0, 600))
  if (!text) return null
  return text.length > NEAR_MAX ? `${text.slice(0, NEAR_MAX - 1)}…` : text
}

export const pinSchema = z.object({
  page: z.string().refine(isPagePath, 'That page is not part of this design.'),
  x: fraction,
  y: z.number().min(0).max(1_000_000).transform(Math.round),
  width: z.number().min(100).max(10_000).transform(Math.round),
  anchor: z.string().max(ANCHOR_MAX).regex(ANCHOR_RE).nullish().transform(v => v ?? null),
  ax: fraction.nullish().transform(v => v ?? null),
  ay: fraction.nullish().transform(v => v ?? null),
  near: z.unknown().optional().transform(cleanNear),
}).transform(pin => {
  // An anchor is whole or absent, like the constraint on the table says.
  const whole = pin.anchor !== null && pin.ax !== null && pin.ay !== null
  return whole ? pin : { ...pin, anchor: null, ax: null, ay: null }
})

export type PinInput = z.infer<typeof pinSchema>

/** The pin of a stored row, or null when it has none (or one that cannot be read). */
export function pinFromRow(row: {
  page?: unknown; pin_x?: unknown; pin_y?: unknown; frame_width?: unknown; anchor?: unknown; anchor_x?: unknown; anchor_y?: unknown
}): PreviewPin | null {
  if (row.page == null) return null
  const parsed = pinSchema.safeParse({
    page: row.page, x: Number(row.pin_x), y: Number(row.pin_y), width: Number(row.frame_width),
    anchor: row.anchor ?? null, ax: row.anchor_x == null ? null : Number(row.anchor_x), ay: row.anchor_y == null ? null : Number(row.anchor_y),
  })
  if (!parsed.success) return null
  const { page, x, y, width, anchor, ax, ay } = parsed.data
  return { page, x, y, width, anchor, ax, ay }
}

/** "Phone", "Tablet" or "Desktop": the kind of screen a width belongs to. */
export const viewLabel = (width: number): 'Phone' | 'Tablet' | 'Desktop' => (width < 600 ? 'Phone' : width < 1024 ? 'Tablet' : 'Desktop')

// ── What a client may send ───────────────────────────────────────────────────

const NO_NAME = 'Please enter your name.'
const NAME_LONG = 'That name is too long.'
const NO_BODY = 'Please write your comment.'
const BODY_LONG = `Please keep a comment under ${COMMENT_MAX} characters.`
const BAD_LINK = 'This link is not valid.'
/** The problems a client can do something about. Anything else is a fault of the page, and is not explained. */
const SAYABLE = new Set([NO_NAME, NAME_LONG, NO_BODY, BODY_LONG, BAD_LINK])

const name = z.string().max(400).transform(oneLine)
  .pipe(z.string().min(2, NO_NAME).max(NAME_MAX, NAME_LONG))

export const commentSchema = z.object({
  token: z.string().regex(TOKEN_RE, BAD_LINK),
  version: z.number().int().min(1).max(100_000),
  name,
  body: z.string().max(COMMENT_MAX * 2, BODY_LONG).transform(v => v.replace(/\r\n?/g, '\n').replace(BODY_CONTROL, '').trim())
    .pipe(z.string().min(1, NO_BODY).max(COMMENT_MAX, BODY_LONG)),
  pin: pinSchema.nullish().transform(v => v ?? null),
})

export type CommentInput = z.infer<typeof commentSchema>

/** Check what the browser sent. The first problem is returned in words a client can act on. */
export function parseComment(input: unknown): { ok: true; data: CommentInput } | { ok: false; error: string } {
  const parsed = commentSchema.safeParse(input)
  if (parsed.success) return { ok: true, data: parsed.data }
  const said = parsed.error.issues.find(issue => SAYABLE.has(issue.message))
  return { ok: false, error: said ? said.message : 'That could not be sent. Reload the page and try again.' }
}

// ── A comment as the screens show it ─────────────────────────────────────────

/** A comment on the client's own viewer. No ids: the number is all the page needs. */
export interface PublicComment {
  /** 1, 2, 3 … within the version. Also the number on its pin. */
  n: number
  name: string
  body: string
  at: string
  /** Staff marked it done. */
  done: boolean
  pin: PreviewPin | null
}

export type CommentRow = {
  number: number; author_name: string; body: string; created_at: string; resolved_at: string | null
  page?: string | null; pin_x?: number | null; pin_y?: number | null; frame_width?: number | null
  anchor?: string | null; anchor_x?: number | null; anchor_y?: number | null
}

export const COMMENT_COLUMNS = 'number, author_name, body, created_at, resolved_at, page, pin_x, pin_y, frame_width, anchor, anchor_x, anchor_y'

export const publicComment = (row: CommentRow): PublicComment => ({
  n: Number(row.number) || 0, name: row.author_name, body: row.body, at: row.created_at, done: !!row.resolved_at, pin: pinFromRow(row),
})

// ── Messages between the viewer and the frame ────────────────────────────────

export type FrameMessage =
  /** A page of the design has loaded and can draw pins. */
  | { type: 'ready'; page: string; width: number }
  /** The client tapped a spot while placing a comment. */
  | { type: 'place'; pin: PinInput }
  /** The client tapped the pin with this number. */
  | { type: 'open'; n: number }
  /** The client pressed Escape inside the design. */
  | { type: 'cancel' }

/** What a message from the frame says, or null when it says nothing this app understands. */
export function parseFrameMessage(data: unknown): FrameMessage | null {
  if (!data || typeof data !== 'object') return null
  const msg = data as Record<string, unknown>
  if (msg.cirqle !== FRAME_MARK) return null
  if (msg.type === 'cancel') return { type: 'cancel' }
  if (msg.type === 'open') {
    const n = msg.n
    return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 100_000 ? { type: 'open', n } : null
  }
  if (msg.type === 'ready') {
    const width = msg.width
    if (!isPagePath(msg.page) || typeof width !== 'number' || !Number.isFinite(width) || width < 1 || width > 20_000) return null
    return { type: 'ready', page: msg.page, width: Math.round(width) }
  }
  if (msg.type === 'place') {
    const pin = pinSchema.safeParse(msg.pin)
    return pin.success ? { type: 'place', pin: pin.data } : null
  }
  return null
}

/** One pin as the frame is told about it: a number, a place, and whether it is done. Never a name or a word of a comment. */
export interface FramePin { n: number; x: number; y: number; w: number; a: string | null; ax: number | null; ay: number | null; s: 'open' | 'done' | 'draft' }

export const framePin = (n: number, pin: Omit<PreviewPin, 'page'>, s: FramePin['s']): FramePin =>
  ({ n, x: pin.x, y: pin.y, w: pin.width, a: pin.anchor, ax: pin.ax, ay: pin.ay, s })

// ── Telling staff ────────────────────────────────────────────────────────────

/** Staff are told about the first comment of a visit, not about each one. */
export const COMMENT_NOTICE_QUIET_MS = 30 * 60 * 1000

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The bell notification: which client, which design, who wrote, and what. */
export function commentNotice(input: { clientName: string; title: string; version: number; who: string; body: string }): { title: string; message: string } {
  return {
    title: clip(`New comment · ${input.clientName}`, 120),
    message: clip(`${input.title} · Version ${input.version} · ${input.who}: ${oneLine(input.body)}`, 400),
  }
}
