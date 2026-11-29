/**
 * Prompt Studio — making one post's creative from its plan, request or task.
 *
 * Two ways, each a template:
 *   - Quick options: one idea in, several different concepts out.
 *   - Study and match: the client's audience, past posters, best posts and
 *     competitors go in, one finished creative in the feed's own pattern
 *     comes out.
 *
 * "Make creative" on a brief hands the post over to Prompt Studio through the
 * browser's storage (a brief is too long, and too private, for a link). The
 * app's own records (posts that did well, recent posts, saved competitor ads)
 * are turned into short lines here. Pure: no I/O.
 */
import { captionHtmlToText } from '@/lib/social/plan'
import { contentTypeLabel } from '@/lib/content-brief'

export const CREATIVE_OPTIONS_KEY = 'social-creative-options'
export const CREATIVE_STUDY_KEY = 'social-creative-study'
export const CREATIVE_KEYS: readonly string[] = [CREATIVE_OPTIONS_KEY, CREATIVE_STUDY_KEY]

export const CREATIVE_FORMATS = [
  'Poster, 4:5 for the feed (1080 x 1350)',
  'Square post, 1:1 (1080 x 1080)',
  'Story or reel cover, 9:16 (1080 x 1920)',
  'Carousel, 4:5: the first slide',
]

/** Who puts the words on the creative. The words after the dash are the rule the AI follows. */
export const CREATIVE_TEXT_MODES = [
  'The AI writes the words — every word spelled exactly as given, a finished post',
  'Picture only — no letters at all, with clear empty space for the words and logo the designer adds',
]

/** Fields the app can fill from its own records (see loadCreativeContext). */
export const CREATIVE_CONTEXT_KEYS = ['topPosts', 'recentPosts', 'competitors'] as const
export interface CreativeContext { topPosts: string; recentPosts: string; competitors: string }

/** True when the template has a box the app's records can fill. */
export const usesCreativeContext = (t: { fields: { key: string }[] }) =>
  t.fields.some(f => (CREATIVE_CONTEXT_KEYS as readonly string[]).includes(f.key))

// ── Handing a post over from a plan, request or task ────────────────────────

export const HANDOFF_STORAGE_KEY = 'prompt-studio-handoff'
/** A handoff older than this is someone else's click from earlier: ignore it. */
export const HANDOFF_MAX_AGE_MS = 10 * 60_000

export interface CreativeHandoff {
  at: number
  clientId: string
  templateKey: string
  /** The post's title, kept as the Library title. */
  title: string
  values: Record<string, string>
}

export interface PostForCreative {
  title: string | null | undefined
  contentType: string | null | undefined
  caption: string | null | undefined
  notes: string | null | undefined
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s)
const oneLine = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

/** The notes paragraph that starts with this label, without the label. */
function noteSection(notes: string, label: string): string {
  const p = notes.replace(/\r\n/g, '\n').split(/\n{2,}/).map(x => x.trim())
    .find(x => x.toLowerCase().startsWith(`${label.toLowerCase()}:`))
  return p ? p.slice(label.length + 1).trim() : ''
}

function formatFor(contentType: string | null | undefined): string {
  const t = (contentType ?? '').toLowerCase()
  if (t === 'story' || t === 'reel' || t === 'video') return CREATIVE_FORMATS[2]
  if (t === 'carousel') return CREATIVE_FORMATS[3]
  if (t === 'post') return CREATIVE_FORMATS[1]
  return CREATIVE_FORMATS[0]
}

/** The post as the two creative templates take it: the idea, the format and the words on the design. */
export function creativeValuesFromPost(p: PostForCreative): Record<string, string> {
  const notes = (p.notes ?? '').trim()
  const caption = captionHtmlToText(p.caption).trim()
  const kind = contentTypeLabel(p.contentType)
  const idea = noteSection(notes, 'Idea')
  const visual = noteSection(notes, 'Visual direction')
  const goal = noteSection(notes, 'Goal')
  const need = [
    oneLine(p.title),
    kind && `Kind: ${kind}`,
    idea && `Idea: ${oneLine(idea)}`,
    goal && `Goal: ${oneLine(goal)}`,
    visual && `Visual direction: ${oneLine(visual)}`,
    // Notes with no labels are the brief itself.
    !idea && !visual && notes && clip(oneLine(notes), 500),
  ].filter(Boolean).join('\n')
  const m = caption.match(/Text on design:\s*\n?([\s\S]*?)(\n\n|$)/i)
  const out: Record<string, string> = { format: formatFor(p.contentType) }
  if (need) out.need = need
  if (m?.[1].trim()) out.words = m[1].trim()
  return out
}

/** Reads a stored handoff; null unless it is fresh, well formed and for this client and template. */
export function readHandoff(raw: string | null, now: number, clientId: string, templateKey: string): CreativeHandoff | null {
  if (!raw) return null
  try {
    const h = JSON.parse(raw) as Partial<CreativeHandoff>
    if (typeof h.at !== 'number' || now - h.at > HANDOFF_MAX_AGE_MS || now < h.at - 60_000) return null
    if (h.clientId !== clientId || h.templateKey !== templateKey) return null
    if (!h.values || typeof h.values !== 'object') return null
    const values: Record<string, string> = {}
    for (const [k, v] of Object.entries(h.values)) if (typeof v === 'string') values[k] = v.slice(0, 4000)
    return { at: h.at, clientId, templateKey, title: typeof h.title === 'string' ? h.title.slice(0, 120) : '', values }
  } catch {
    return null
  }
}

// ── The app's own records, as short lines for the prompt ────────────────────

export interface PostedRow {
  caption: string | null; media_product_type: string | null; permalink: string | null
  posted_at: string | null; reach: number | null; views: number | null; total_interactions: number | null
}
export interface PlannedRow { scheduled_date: string | null; title: string | null; content_type: string | null }
export interface SavedAdRow { page_name: string | null; headline: string | null; body: string | null; cta: string | null }

const KIND: Record<string, string> = { FEED: 'Post', REELS: 'Reel', STORY: 'Story', AD: 'Ad' }
const score = (r: PostedRow) => Math.max(r.reach ?? 0, r.views ?? 0)

/** The best-reaching posts first: what the audience already liked. */
export function topPostLines(rows: PostedRow[], max = 5): string {
  return rows
    .filter(r => score(r) > 0 && oneLine(r.caption))
    .sort((a, b) => score(b) - score(a))
    .slice(0, max)
    .map(r => {
      const kind = KIND[(r.media_product_type ?? '').toUpperCase()] ?? 'Post'
      const likes = r.total_interactions ? `, ${r.total_interactions.toLocaleString('en-IN')} interactions` : ''
      return `· ${kind}, reach ${score(r).toLocaleString('en-IN')}${likes}: "${clip(oneLine(r.caption), 110)}"`
    })
    .join('\n')
}

/** What the feed showed lately and what is already planned: the new creative must not look like a repeat. */
export function recentPostLines(posted: PostedRow[], planned: PlannedRow[], max = 10): string {
  const lines: { at: string; text: string }[] = []
  for (const r of posted) {
    const text = oneLine(r.caption)
    if (text && r.posted_at) lines.push({ at: r.posted_at.slice(0, 10), text: clip(text, 80) })
  }
  for (const r of planned) {
    const text = oneLine(r.title)
    if (text && r.scheduled_date) lines.push({ at: r.scheduled_date.slice(0, 10), text: clip(text, 80) })
  }
  const seen = new Set<string>()
  return lines
    .sort((a, b) => b.at.localeCompare(a.at))
    .filter(l => !seen.has(l.text.toLowerCase()) && !!seen.add(l.text.toLowerCase()))
    .slice(0, max)
    .map(l => `· ${l.at}: ${l.text}`)
    .join('\n')
}

/** Competitor ads saved for this client in the Ad Library, plus the pages named on the card. */
export function competitorLines(ads: SavedAdRow[], cardCompetitors: string | null | undefined, max = 5): string {
  const lines = ads.slice(0, max).map(a => {
    const words = clip(oneLine(a.headline) || oneLine(a.body), 110)
    return `· ${oneLine(a.page_name) || 'A competitor'}${words ? `: "${words}"` : ''}${oneLine(a.cta) ? ` (button: ${oneLine(a.cta)})` : ''}`
  })
  const pages = oneLine(cardCompetitors)
  if (pages) lines.unshift(`· Pages to study: ${pages}`)
  return lines.join('\n')
}
