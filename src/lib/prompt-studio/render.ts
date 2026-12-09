/**
 * Prompt Studio — turns a template + field values + client card into the
 * final paste-ready text. Pure functions, no I/O, safe on server and client.
 */
import { TOGGLE_ON, type ClientCard, type PromptTemplate } from './types'
import { CLIENT_CARD_FIELDS, CARD_SPECIAL_KEYS } from './client-card'
import { colourRule } from './colors'
import { styleBlock } from './style'

/**
 * {{key}} or {{key|default words}}: with a default, an empty field prints the
 * default instead (so a template still reads well with nothing filled in), and
 * its line is never dropped.
 */
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_]+)\s*(?:\|([^{}]*))?\}\}/g

/** Every {{key}} used in a body, in first-seen order. Used for custom templates. */
export function placeholdersIn(body: string): string[] {
  const seen: string[] = []
  for (const m of body.matchAll(PLACEHOLDER)) if (!seen.includes(m[1])) seen.push(m[1])
  return seen
}

/**
 * The values a template actually uses: its defaults under what the user typed
 * (typed wins, even when cleared on purpose to ""), with every field behind an
 * unticked toggle counted as empty. Typed values behind a toggle are kept in
 * the form, so ticking it again brings them back.
 */
export function withDefaults(t: PromptTemplate, values: Record<string, string>): Record<string, string> {
  const v = { ...(t.defaults || {}), ...values }
  const toggles = new Set(t.fields.filter(f => f.type === 'toggle').map(f => f.key))
  for (const f of t.fields)
    if (f.showIf && toggles.has(f.showIf) && v[f.showIf] !== TOGGLE_ON) v[f.key] = ''
  return v
}

/** Whether a field is on screen: a field behind a toggle shows only while it is ticked. */
export function isShown(t: PromptTemplate, key: string, values: Record<string, string>): boolean {
  const f = t.fields.find(x => x.key === key)
  if (!f?.showIf || !t.fields.some(x => x.key === f.showIf && x.type === 'toggle')) return true
  return withDefaults(t, values)[f.showIf] === TOGGLE_ON
}

/** Required fields still empty — the UI disables Copy until this is []. */
export function missingRequired(t: PromptTemplate, values: Record<string, string>): string[] {
  const v = withDefaults(t, values)
  return t.fields.filter(f => f.required && !(v[f.key] ?? '').trim()).map(f => f.label)
}

const LOGO_RULE = 'Use it exactly as it is: never redraw, recolour, stretch or restyle it.'

/** True for a public link that opens the image itself: a logo uploaded to the app's storage, or any https link ending in an image type. */
export function isDirectImageLink(v: string | null | undefined): boolean {
  const s = (v ?? '').trim()
  if (!/^https:\/\/\S+$/i.test(s)) return false
  const path = s.split(/[?#]/)[0]
  return /\/storage\/v1\/object\/public\//.test(path) || /\.(png|jpe?g|webp|svg)$/i.test(path)
}

/** How a card's logo reaches the AI tool: an image link copies as a picture, any other link can only be opened. */
export function logoKind(v: string | null | undefined): 'image' | 'page' | null {
  const s = (v ?? '').trim()
  if (isDirectImageLink(s)) return 'image'
  return /^https?:\/\/\S+$/i.test(s) ? 'page' : null
}

/** The client card as a compact block. Empty lines are left out; `keys` keeps only those lines. */
export function renderClientCard(card: ClientCard | null | undefined, keys?: readonly string[]): string {
  if (!card) return ''
  const wanted = (key: string) => !keys || keys.includes(key)
  const lines = CLIENT_CARD_FIELDS
    .filter(f => !CARD_SPECIAL_KEYS.includes(f.key) && wanted(f.key))
    .map(f => [f.label, (card[f.key] ?? '').trim()] as const)
    .filter(([, v]) => v)
    .map(([label, v]) => `${label}: ${v.replace(/\s*\n\s*/g, '; ')}`)
  const logo = wanted('logo') ? (card.logo ?? '').trim() : ''
  // A link straight to the image (a logo uploaded here) is one the AI can open
  // itself. A page link (Drive, a website) is not, so there the file is attached.
  if (isDirectImageLink(logo)) lines.push(`Logo: ${logo} (open this link to get the logo file; if you cannot open links, I am attaching it). ${LOGO_RULE}`)
  else if (logo) lines.push(`Logo: I am attaching the logo file. ${LOGO_RULE}`)
  const rule = wanted('colors') ? colourRule(card.colors, card.colorUse) : ''
  if (rule) lines.push(rule)
  return lines.length ? `CLIENT CARD\n${lines.join('\n')}` : ''
}

/**
 * Fill the body. A line whose placeholders are all empty is removed, unless one
 * of them is required (then it stays visibly blank so the gap is obvious).
 */
export function renderBody(t: PromptTemplate, input: Record<string, string>): string {
  const values = withDefaults(t, input)
  const required = new Set(t.fields.filter(f => f.required).map(f => f.key))
  const out: string[] = []
  for (const line of t.body.split('\n')) {
    const found = [...line.matchAll(PLACEHOLDER)]
    if (found.length) {
      const allEmpty = found.every(m => !(values[m[1]] ?? '').trim() && m[2] === undefined)
      if (allEmpty && !found.some(m => required.has(m[1]))) continue
    }
    out.push(line.replace(PLACEHOLDER, (_, k: string, fallback?: string) => (values[k] ?? '').trim() || (fallback ?? '').trim()))
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

const EMPTY_MEANS_NONE = /^(also in|occasion|translate)|language/i

/**
 * The option questions left unanswered (dropdowns and picture choices that are
 * on screen, used by the body, and have no default). Typed boxes are left out:
 * an empty "offer line" must stay empty, not be invented. So are tick lists
 * and the few dropdowns where empty means "none" (no occasion, no second
 * language): the AI must not add an Eid theme nobody asked for.
 */
export function openChoices(t: PromptTemplate, input: Record<string, string>): string[] {
  const values = withDefaults(t, input)
  const used = new Map<string, boolean>()
  for (const m of t.body.matchAll(PLACEHOLDER)) used.set(m[1], (used.get(m[1]) ?? false) || m[2] !== undefined)
  return t.fields
    .filter(f =>
      (f.type === 'select' || f.type === 'choice') &&
      !EMPTY_MEANS_NONE.test(f.label) &&
      !f.required &&
      used.get(f.key) === false &&
      isShown(t, f.key, input) &&
      !(values[f.key] ?? '').trim())
    .map(f => f.label.replace(/\s*\(optional\)\s*$/i, ''))
}

/** Added when options were left open: the AI picks the best one instead of guessing blindly or asking. */
export function bestChoiceBlock(open: readonly string[], hasCard: boolean): string {
  if (!open.length) return ''
  return [
    'LEFT OPEN — YOU DECIDE',
    `I did not choose: ${open.join('; ')}.`,
    `For each of these, pick the one option that gives the best professional result for this ${hasCard ? 'brand (see the CLIENT CARD), its audience' : 'business, its audience'} and this task. Keep your choices consistent with everything I did specify. Do not ask me about them.`,
  ].join('\n')
}

/** "Use the CLIENT CARD above." and its variants, for when there is no card to point at. */
const CARD_POINTER = /[ \t]*Use the CLIENT CARD above\.?/g

/**
 * Card (if the template uses it) + filled body. This is what gets copied.
 * `language` overrides the card's language for this one prompt (and works
 * without a card); `colorUse` overrides the card's colour rule the same way; `style` mixes in a saved style recipe. With no card at all, the body's pointer to it is removed so
 * the AI isn't told to use something that isn't there.
 */
export function renderPrompt(
  t: PromptTemplate,
  values: Record<string, string>,
  card?: ClientCard | null,
  opts?: { language?: string; style?: string; colorUse?: string },
): string {
  let merged = opts?.language ? { ...(card || {}), language: opts.language } : card
  // "Use matching colours this time" without touching the saved card.
  if (opts?.colorUse && merged) merged = { ...merged, colorUse: opts.colorUse }
  const head = t.usesClientCard ? renderClientCard(merged, t.cardKeys) : ''
  let body = renderBody(t, values)
  if (!head) body = body.replace(CARD_POINTER, '').replace(/^[ \t]+$/gm, '')
  // A saved style mixed in from the picker sits between the card and the task.
  // Options left open go just before the body's last line, which is the
  // output rule ("Output only the image.") and must stay the final word.
  const open = bestChoiceBlock(openChoices(t, values), !!head)
  if (open) {
    const cut = body.lastIndexOf('\n')
    body = cut < 0 ? `${body}\n\n${open}` : `${body.slice(0, cut).trimEnd()}\n\n${open}\n\n${body.slice(cut + 1)}`
  }
  const parts = [head, opts?.style?.trim() ? styleBlock(opts.style) : '', body].filter(Boolean)
  return parts.join('\n\n')
}

/**
 * Rough token estimate: about 4 characters per token for English. Malayalam,
 * Arabic and other non-Latin scripts cost far more (roughly a token for every
 * 1–2 characters), so they are counted separately.
 */
export function estimateTokens(text: string): number {
  let ascii = 0
  let other = 0
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii++
    else other++
  }
  return Math.ceil(ascii / 4 + other / 1.5)
}
