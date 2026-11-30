/**
 * "Copy AI prompt" for a post's brief: the ready-to-paste prompt a planner
 * (or the AI that planned the month) wrote into the notes, or, when there is
 * none, one built from the brief itself, so any post can go straight into
 * Firefly, ChatGPT, Gemini or a video tool.
 *
 * A fresh chat knows nothing about the client, so the full copy puts the
 * client's card and the post's details above the prompt (postPromptWithCard).
 * "Prompt only" stays short for image tools with a small prompt box. Both make
 * the picture only. "Ready-to-post design" (readyPostPrompt) asks for the
 * finished post instead: Prompt Studio's template of that name, filled from
 * the brief.
 *
 * Pure: shared by the Social Calendar item form and the read-only brief in
 * Requests and Tasks.
 */
import { captionHtmlToText, PLATFORM_LABEL, type Platform } from '@/lib/social/plan'
import { contentTypeLabel } from '@/lib/content-brief'
import { renderPrompt } from '@/lib/prompt-studio/render'
import { templateByKey } from '@/lib/prompt-studio/templates'
import type { ClientCard, PromptTemplate } from '@/lib/prompt-studio/types'

/** A paragraph that starts a new labelled section, e.g. "Goal:", "Reel script:", "AI prompt (paste …):". */
const LABEL = /^[A-Z][A-Za-z /&-]{1,40}(\([^)]{0,80}\))?:/

/** The text under the notes' "AI prompt" label, or null. */
export function extractAiPrompt(notes: string | null | undefined): string | null {
  if (!notes) return null
  const paras = notes.replace(/\r\n/g, '\n').split(/\n{2,}/)
  const start = paras.findIndex(p => /^AI (image |video )?prompt\b/i.test(p.trim()))
  if (start === -1) return null
  const first = paras[start].trim().replace(/^AI (image |video )?prompt\b[^:\n]*:?\s*/i, '')
  const out = [first]
  for (let i = start + 1; i < paras.length; i++) {
    if (LABEL.test(paras[i].trim())) break
    out.push(paras[i].trim())
  }
  const text = out.filter(Boolean).join('\n\n').trim()
  return text || null
}

/** The notes paragraph with this label, without the label. */
function section(notes: string, label: RegExp): string | null {
  const p = notes.replace(/\r\n/g, '\n').split(/\n{2,}/).find(x => label.test(x.trim()))
  return p ? p.trim().replace(label, '').replace(/^[^:\n]*:\s*/, '').trim() || null : null
}

export interface BriefForPrompt {
  title: string | null | undefined
  contentType: string | null | undefined
  caption: string | null | undefined
  notes: string | null | undefined
  platforms?: string[] | null
  /** The post date, YYYY-MM-DD. */
  date?: string | null
}

/** "Instagram and Facebook" from ['instagram', 'facebook']. */
function platformWords(platforms: string[] | null | undefined): string {
  const names = (platforms ?? []).map(p => PLATFORM_LABEL[p as Platform] ?? p).filter(Boolean)
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? ''
}

/** The words the designer puts on the poster, from the caption's "Text on design:" part. */
function textOnDesign(caption: string | null | undefined): string | null {
  const text = captionHtmlToText(caption).trim()
  const m = text.match(/Text on design:\s*\n?([\s\S]*?)(\n\n|$)/i)
  return m ? m[1].trim() || null : null
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** "1 December 2026" from "2026-12-01"; '' for anything else. */
function longDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m && MONTHS[+m[2] - 1] ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : ''
}

/** A design prompt written from the brief when the notes carry none. */
export function promptFromBrief(b: BriefForPrompt): string {
  const kind = (contentTypeLabel(b.contentType) || 'social media post').toLowerCase()
  const reel = /reel|video/.test(kind)
  const notes = (b.notes || '').trim()
  const visual = notes ? section(notes, /^Visual direction\b/i) : null
  const onDesign = textOnDesign(b.caption)
  const where = platformWords(b.platforms)
  const lines = [
    `Create a ${kind}${where ? ` for ${where}` : ''}: ${(b.title || '').trim() || 'see the brief below'}.`,
    visual ? `Look: ${visual}` : '',
    onDesign ? `Leave clear space for this text, which is added later: ${onDesign.replace(/\n+/g, ' / ')}` : '',
    !visual && notes ? `Brief: ${notes.slice(0, 600)}` : '',
    reel ? 'Vertical 9:16, 5-8 seconds, smooth camera movement, natural light.' : 'Square 1:1 (or 4:5 for the feed), clean composition, natural light, high detail.',
    'No text in the image, no logo.',
  ]
  return lines.filter(Boolean).join('\n')
}

/** The prompt alone, and whether it was written by the planner or built here. */
export function aiPromptForBrief(b: BriefForPrompt): { text: string; fromNotes: boolean } {
  const written = extractAiPrompt(b.notes)
  return written ? { text: written, fromNotes: true } : { text: promptFromBrief(b), fromNotes: false }
}

/** Says the AI prompt makes the picture only, so the words and logo are not drawn by the AI. */
const PICTURE_ONLY = /\bno (text|words|logo|lettering)\b|\bwithout (any )?(text|words|logo)\b/i

/**
 * Everything a fresh ChatGPT, Gemini or Claude chat needs to make this post's
 * visual: a short instruction, the client's card (rendered by Prompt Studio),
 * the post's details and the prompt. With no card, the prompt alone.
 */
export function postPromptWithCard(cardText: string | null | undefined, b: BriefForPrompt): string {
  const { text: prompt } = aiPromptForBrief(b)
  const card = (cardText ?? '').trim()
  if (!card) return prompt
  const notes = (b.notes || '').trim()
  const kind = contentTypeLabel(b.contentType) || 'Social media post'
  const where = platformWords(b.platforms)
  const intro = [
    'Make the visual for one social media post for the client below.',
    'The CLIENT CARD is their brand: follow its look and feel, colours, logo rule, must show and never show.',
    /^Audience by service:/m.test(card)
      ? 'Pick the people, their clothes and the setting from the Audience by service line that matches this post.'
      : 'Match the people, their clothes and the setting to the audience this post is for.',
    PICTURE_ONLY.test(prompt)
      ? 'The AI PROMPT makes the picture only: leave clear space for the text on design, the logo and the location line, which the designer adds later.'
      : '',
  ].filter(Boolean).join(' ')
  const post = [
    'POST',
    (b.title || '').trim() && `Title: ${(b.title || '').trim()}`,
    `Format: ${kind}${where ? ` for ${where}` : ''}`,
    longDate(b.date) && `Publishes: ${longDate(b.date)}`,
    notes && section(notes, /^Theme\b/i) && `Theme: ${section(notes, /^Theme\b/i)}`,
    notes && section(notes, /^Goal\b/i) && `Goal: ${section(notes, /^Goal\b/i)}`,
    textOnDesign(b.caption) && `Text on design: ${textOnDesign(b.caption)!.replace(/\n+/g, ' / ')}`,
    notes && section(notes, /^Visual direction\b/i) && `Visual direction: ${section(notes, /^Visual direction\b/i)}`,
  ].filter(Boolean).join('\n')
  return [intro, card, post, `AI PROMPT\n${prompt}`].join('\n\n')
}

// ── Ready-to-post design ─────────────────────────────────────────────────────
// Prompt Studio's "Ready-to-post design", filled from the brief: the finished
// post with its words and logo, for ChatGPT images or Gemini. The template
// holds every rule; this only picks its values.

/** The Prompt Studio template the ready-to-post copy fills. */
export const READY_POST_TEMPLATE = 'social-ready-post'

/**
 * Formats that are not one still design: motion, writing, and carousels,
 * whose Text on design runs over several slides.
 */
const NOT_A_DESIGN = new Set(['reel', 'video', 'carousel', 'blog', 'seo', 'email'])
/** A gap a planner leaves for a fact it did not have, such as "[ask client]". */
const GAP = /\[[^\]\n]*\]/
/** A Text on design line that means "no words". */
const NO_WORDS = /^(-+|–|—|n\/?a|none|nil|no text)\.?$/i
/** The heading of the words on the design, by the names briefs give it (as the plan import reads them). */
const DESIGN_HEADING = /^[ \t]*(?:text on (?:the )?(?:design|poster)|design text|on[ -]?design text|on[ -]?screen text)[ \t]*:\s*/im
/** The caption's next section, when no blank line ends the words on the design. */
const NEXT_SECTION = /^(hook|caption|hashtags?)\s*:|^#\w/i
/** A line that names its part and quotes its words: Headline (big, in Malayalam): "…". */
const LABELLED = /^[^"“]*:\s*["“]/
const QUOTED = /["“]([^"“”\n]+)["”]/g
const LIST_MARK = /^(?:[•*–-]|\d{1,2}[.)])\s+/

/**
 * The words for the design, from the caption's Text on design part. Written
 * as labelled lines with the words in quotes, only the quoted words count:
 * the labels, and notes such as "Bottom: logo bottom left", are not printed.
 * Otherwise every line is words, split at " / " as the planner writes
 * "headline / sub line / call to action"; a slash inside a word, as in
 * ₹499/kg or 24/7, stays.
 */
function designParts(caption: string | null | undefined): string[] {
  const text = captionHtmlToText(caption)
  const head = DESIGN_HEADING.exec(text)
  if (!head) return []
  const lines = text.slice(head.index + head[0].length).split(/\n[ \t]*\n/)[0].split('\n')
  const end = lines.findIndex(l => NEXT_SECTION.test(l.trim()))
  const block = (end === -1 ? lines : lines.slice(0, end)).map(l => l.trim().replace(LIST_MARK, '').trim())
  const parts = block.some(l => LABELLED.test(l))
    ? block.flatMap(l => {
      const quoted = [...l.matchAll(QUOTED)].map(m => m[1])
      return quoted.length ? quoted : l.includes(':') ? [] : [l]
    })
    : block.flatMap(l => l.split(/\s+\/\s+/)).map(p => p.replace(/^["“]([^"“”]*)["”]$/, '$1'))
  return parts.map(p => p.trim()).filter(p => p && !NO_WORDS.test(p))
}

/** The size option for the format and platforms; undefined keeps the template's default, a 4:5 feed post. */
function readySize(t: PromptTemplate, type: string, platforms: string[] | null | undefined): string | undefined {
  const on = new Set((platforms ?? []).map(p => p.toLowerCase()))
  const ratio = type === 'story' ? '9:16'
    : on.has('instagram') || on.has('facebook') ? '4:5'
    : on.has('linkedin') || on.has('x') ? '1:1'
    : on.has('youtube') ? '16:9'
    : on.has('whatsapp') || on.has('tiktok') ? '9:16'
    : null
  return ratio ? t.fields.find(f => f.key === 'size')?.options?.find(o => o.includes(` ${ratio},`)) : undefined
}

export interface ReadyPostValues {
  /** The template's field values. */
  values: Record<string, string>
  /** Text on design lines left off the design because they still hold a gap, such as "[ask client]". */
  leftOut: string[]
}

/**
 * The ready-to-post template's values, all from the brief: the title is what
 * the post is about; Text on design gives the headline, the second line and,
 * when there are three or more, the last as the call to action (any between
 * join the second line); the format and platforms pick the size. Nothing else
 * is filled, so no word reaches the design that the brief does not have, and
 * a line with a gap is left out rather than printed.
 *
 * Null when the brief cannot make one still design: a reel, a video, a
 * carousel or writing, no title, or a trend slot not yet filled.
 */
export function readyPostValues(b: BriefForPrompt): ReadyPostValues | null {
  const t = templateByKey(READY_POST_TEMPLATE)
  const type = (b.contentType || '').toLowerCase()
  if (!t || NOT_A_DESIGN.has(type)) return null
  const need = (b.title || '').replace(/\s*\[[^\]\n]*\]/g, '').replace(/\s+/g, ' ').trim()
  if (!need || /\btrend slot\b/i.test(need)) return null
  const parts = designParts(b.caption)
  const word = (p: string | undefined) => (p && !GAP.test(p) ? p : '')
  const [headline, ...rest] = parts
  const cta = rest.length > 1 ? rest[rest.length - 1] : undefined
  const values: Record<string, string> = {
    need,
    headline: word(headline),
    subline: (cta ? rest.slice(0, -1) : rest).map(word).filter(Boolean).join('\n'),
    cta: word(cta),
  }
  const size = readySize(t, type, b.platforms)
  if (size) values.size = size
  return { values, leftOut: parts.filter(p => GAP.test(p)) }
}

/**
 * The ready-to-post prompt, rendered by Prompt Studio with the client's card
 * (the template keeps only its design lines). Null when readyPostValues is.
 */
export function readyPostPrompt(b: BriefForPrompt, card?: ClientCard | null): { text: string; leftOut: string[] } | null {
  const t = templateByKey(READY_POST_TEMPLATE)
  const ready = readyPostValues(b)
  if (!t || !ready) return null
  return { text: renderPrompt(t, ready.values, card ?? null), leftOut: ready.leftOut }
}
