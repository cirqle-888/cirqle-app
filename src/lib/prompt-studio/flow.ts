/**
 * Prompt Studio — the Client Flow: one screen that takes a client from an
 * empty card to finished creatives, with the prompt for each step ready.
 *
 *   1. Client Card   → the research prompt fills it from their pages
 *   2. Month plan    → the calendar prompt plans it, the answer is imported
 *   3. Creatives     → every planned post becomes a creative prompt, one by
 *                      one or a whole set in one chat ("creative pack")
 *   4. Designers     → posts go to Requests for the finishing touches
 *
 * This file holds the decisions (what is done, what is next, what the pack
 * says); the database reads are in creative-load.ts. Pure: no I/O.
 */
import { CLIENT_CARD_FIELDS } from './client-card'
import { CREATIVE_FORMATS, CREATIVE_TEXT_MODES, creativeValuesFromPost, type CreativeContext } from './creative'
import type { ClientCard } from './types'

export const CREATIVE_PACK_KEY = 'social-creative-pack'
/** How far ahead the Flow looks for posts to make. */
export const FLOW_DAYS_AHEAD = 14
/** The most posts one pack asks for: more than this and the image tool loses the pattern. */
export const PACK_MAX_POSTS = 8

export interface FlowPlan {
  id: string | null
  /** 'YYYY-MM-01'. */
  month: string
  status: 'draft' | 'active' | 'archived' | null
  posts: number
  /** Posts already in Requests. */
  sent: number
  /** "TREND SLOT" placeholders still waiting for an idea. */
  emptyTrendSlots: number
}

export interface FlowPost {
  id: string
  date: string
  title: string
  contentType: string | null
  caption: string | null
  notes: string | null
  /** Already sent to the designers. */
  sent: boolean
}

export interface ClientFlow {
  plans: FlowPlan[]
  posts: FlowPost[]
  context: CreativeContext
}

// ── Step 1: the card ────────────────────────────────────────────────────────

/** What a plan and a creative lean on. Without these the AI is guessing. */
const CARD_NEEDS = ['business', 'location', 'audience', 'language', 'colors', 'look', 'platforms', 'postsPerWeek', 'links']
/** How the feed looks today: "Study and match" copies its pattern from these. */
const CARD_STYLE = ['feedStyle', 'history', 'worked', 'competitors', 'logo']

const label = (key: string) => CLIENT_CARD_FIELDS.find(f => f.key === key)?.label ?? key
const empty = (card: ClientCard | null | undefined, key: string) => !(card?.[key] ?? '').trim()

export interface CardProgress {
  filled: number
  total: number
  /** Labels of the empty fields a plan needs. */
  missing: string[]
  /** Labels of the empty fields that describe the feed's look. */
  missingStyle: string[]
  /** Enough on the card to plan and make creatives. */
  ready: boolean
}

export function cardProgress(card: ClientCard | null | undefined): CardProgress {
  const missing = CARD_NEEDS.filter(k => empty(card, k)).map(label)
  return {
    filled: CLIENT_CARD_FIELDS.filter(f => !empty(card, f.key)).length,
    total: CLIENT_CARD_FIELDS.length,
    missing,
    missingStyle: CARD_STYLE.filter(k => empty(card, k)).map(label),
    // A card with two or fewer gaps still gives a usable plan.
    ready: !!card && missing.length <= 2,
  }
}

// ── What to do next ─────────────────────────────────────────────────────────

export type FlowStep = 'card' | 'plan' | 'creatives' | 'designers'

/** The first step that still needs a person. */
export function nextFlowStep(card: ClientCard | null | undefined, flow: ClientFlow | null): FlowStep {
  if (!cardProgress(card).ready) return 'card'
  if (!flow || !flow.plans.some(p => p.posts > 0)) return 'plan'
  if (flow.posts.some(p => !p.sent)) return 'creatives'
  return 'designers'
}

/** One line that says where this client stands. */
export function flowSummary(step: FlowStep, flow: ClientFlow | null): string {
  if (step === 'card') return 'Start with the Client Card: every plan and creative is built on it.'
  if (step === 'plan') return 'The card is ready. Next: plan the month.'
  const waiting = flow?.posts.filter(p => !p.sent).length ?? 0
  if (step === 'creatives') return `${waiting} post${waiting === 1 ? '' : 's'} in the next ${FLOW_DAYS_AHEAD} days ${waiting === 1 ? 'needs its' : 'need their'} creative.`
  return `Everything due in the next ${FLOW_DAYS_AHEAD} days is with the designers.`
}

/**
 * Who writes the words, by default: image tools spell English well, and get
 * Malayalam, Arabic and other scripts wrong often enough that the designer
 * should add those.
 */
export function defaultTextMode(card: ClientCard | null | undefined): string {
  return /^english$/i.test((card?.language ?? '').trim()) ? CREATIVE_TEXT_MODES[0] : CREATIVE_TEXT_MODES[1]
}

// ── Step 3: the creative pack ───────────────────────────────────────────────

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/** The posts of a pack, as the numbered list the image tool works through. */
export function packPostLines(posts: FlowPost[]): string {
  return posts.slice(0, PACK_MAX_POSTS).map((p, i) => {
    const v = creativeValuesFromPost({ title: p.title, contentType: p.contentType, caption: p.caption, notes: p.notes })
    const need = (v.need ?? p.title).split('\n').map(oneLine).filter(Boolean)
    return [
      `POST ${i + 1} (${p.date}): ${need[0] ?? p.title}`,
      ...need.slice(1).map(l => `  ${l}`),
      `  Format: ${v.format ?? CREATIVE_FORMATS[0]}`,
      v.words ? `  Words on the design: ${oneLine(v.words.replace(/\n+/g, ' / '))}` : '',
    ].filter(Boolean).join('\n')
  }).join('\n\n')
}

/** The values the pack template takes: the posts, and what the app knows about the feed. */
export function packValues(posts: FlowPost[], context: CreativeContext | null | undefined): Record<string, string> {
  const out: Record<string, string> = { posts: packPostLines(posts) }
  for (const k of ['topPosts', 'recentPosts', 'competitors'] as const) if (context?.[k]) out[k] = context[k]
  return out
}
