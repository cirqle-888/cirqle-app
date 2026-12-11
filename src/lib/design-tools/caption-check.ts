/**
 * Design Tools → Caption check: a quick read of an Instagram or Facebook
 * caption before it goes out. Plain rules, no AI and no network, so it is
 * instant and free; anything that needs judgement says so and points to the
 * "Make AI text sound human" and "Reel hooks" templates in Prompt Studio.
 */

export type CheckLevel = 'good' | 'warn' | 'bad'

export interface CaptionCheck { id: string; level: CheckLevel; label: string; detail: string }

export interface CaptionReport {
  score: number
  checks: CaptionCheck[]
  hook: string
  words: number
  chars: number
  hashtags: string[]
  aiPhrases: string[]
}

/**
 * Words and habits that make a caption read as written by AI. Lower-case;
 * matched as whole phrases.
 */
export const AI_PHRASES = [
  'elevate', 'unlock', 'unleash', 'dive into', 'delve', 'game-changer', 'game changer', 'look no further',
  "in today's fast-paced world", 'in today’s fast-paced world', 'embark', 'seamless', 'seamlessly', 'tapestry',
  'whether you’re', "whether you're", 'not just', 'take it to the next level', 'next level', 'curated',
  'indulge', 'treat yourself to', 'experience the magic', 'a testament to', 'nestled', 'vibrant',
]

/** Words that ask the reader to do something. English, Manglish and Malayalam. */
const CTA = /\b(dm|message|whatsapp|call|order|book|visit|shop now|buy|save this|share|comment|tap|link in bio|reply|enquire|contact)\b|വിളിക്ക|ഓർഡർ|സന്ദർശിക്ക|മെസേജ്|വാട്സാപ്പ്|ബുക്ക്/i

const EMOJI = /\p{Extended_Pictographic}/gu

/** The first line as Instagram shows it before "… more" (about 125 characters). */
export const HOOK_LIMIT = 125

export function checkCaption(raw: string): CaptionReport {
  const text = (raw || '').replace(/\r\n/g, '\n').trim()
  const firstLine = text.split('\n').find(l => l.trim()) || ''
  const hook = firstLine.trim()
  const hashtags = text.match(/#[\p{L}\p{N}_]+/gu) || []
  const body = text.replace(/#[\p{L}\p{N}_]+/gu, ' ')
  const words = (body.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu) || []).length
  const lower = text.toLowerCase()
  const aiPhrases = AI_PHRASES.filter(p => new RegExp(`(^|[^\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'u').test(lower))
  const emoji = (text.match(EMOJI) || []).length
  const letters = body.replace(/[^A-Za-z]/g, '')
  const caps = body.replace(/[^A-Z]/g, '').length
  const dashes = (text.match(/\s[—–]\s|—/g) || []).length
  const checks: CaptionCheck[] = []
  const add = (id: string, level: CheckLevel, label: string, detail: string) => checks.push({ id, level, label, detail })

  if (!text) {
    return { score: 0, checks: [{ id: 'empty', level: 'bad', label: 'Nothing to check', detail: 'Paste a caption.' }], hook: '', words: 0, chars: 0, hashtags: [], aiPhrases: [] }
  }

  // The hook: what people see before "… more".
  if (hook.length > HOOK_LIMIT) add('hook', 'bad', 'Hook is cut off', `The first line is ${hook.length} characters; people see about ${HOOK_LIMIT}. Put the point first.`)
  else if (hook.length < 15) add('hook', 'warn', 'Hook is very short', 'The first line is what stops the scroll. Say the offer, the problem or the surprise there.')
  else add('hook', 'good', 'Hook fits', `First line: ${hook.length} characters, all visible before "… more".`)
  if (/^(hi|hello|dear|good morning|hey)\b/i.test(hook)) add('greeting', 'warn', 'Opens with a greeting', 'A greeting wastes the hook. Start with the reason to read.')

  // Length.
  if (words > 220) add('length', 'warn', 'Long caption', `${words} words. Fine for a story post; for an offer, keep it under about 120.`)
  else add('length', 'good', 'Length is fine', `${words} words.`)

  // Call to action.
  if (CTA.test(text)) add('cta', 'good', 'Asks for an action', 'There is a clear next step for the reader.')
  else add('cta', 'bad', 'No call to action', 'Tell people what to do: DM a word, call, order on WhatsApp, visit, save or share.')

  // Contact.
  if (/(\+?\d[\d\s-]{8,}\d)/.test(text)) add('contact', 'good', 'Has a phone number', 'People can reach the business straight from the caption.')

  // Hashtags.
  if (hashtags.length === 0) add('tags', 'warn', 'No hashtags', 'Add 3 to 5 that say what and where, like #kondotty or #grocerydelivery.')
  else if (hashtags.length > 8) add('tags', 'warn', 'Too many hashtags', `${hashtags.length} hashtags. 3 to 5 relevant ones work better and look less like spam.`)
  else add('tags', 'good', 'Hashtags look right', `${hashtags.length} hashtag${hashtags.length === 1 ? '' : 's'}.`)
  const dupTags = hashtags.length - new Set(hashtags.map(t => t.toLowerCase())).size
  if (dupTags > 0) add('dup-tags', 'warn', 'Repeated hashtags', `${dupTags} hashtag${dupTags === 1 ? ' is' : 's are'} used twice.`)

  // Sounds like AI.
  if (aiPhrases.length) add('ai', aiPhrases.length > 2 ? 'bad' : 'warn', 'Sounds like AI', `${aiPhrases.map(p => `"${p}"`).join(', ')}. Use plain words, or run "Make AI text sound human" in Prompt Studio.`)
  if (dashes >= 2) add('dashes', 'warn', 'Many long dashes', 'Long dashes as pauses are a common sign of AI text. Use full stops.')

  // Emoji and shouting.
  if (emoji > 10) add('emoji', 'warn', 'Lots of emoji', `${emoji} emoji. A few help; many make it hard to read.`)
  if (letters.length >= 20 && caps / letters.length > 0.6) add('caps', 'warn', 'Mostly capital letters', 'All caps reads as shouting. Keep capitals for the offer word.')

  const weight: Record<CheckLevel, number> = { good: 0, warn: 10, bad: 25 }
  const score = Math.max(0, 100 - checks.reduce((s, c) => s + weight[c.level], 0))
  return { score, checks, hook, words, chars: text.length, hashtags, aiPhrases }
}
