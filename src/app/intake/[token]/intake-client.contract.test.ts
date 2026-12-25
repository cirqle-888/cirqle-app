import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * The client request page follows the phone's theme, so many clients see it in
 * light mode. The pale shades (-100 to -400) are made for the dark theme: on
 * the light page they measured 1.2:1 to 2.9:1 in a browser ("Action needed from
 * you" was 1.21:1, the "On Going" chip 1.59:1). Each one now has a dark shade
 * beside it for light mode (5.1:1 or better) and keeps its pale shade for dark.
 */
const SRC = readFileSync(join(process.cwd(), 'src/app/intake/[token]/intake-client.tsx'), 'utf8')

describe('client request page in light mode', () => {
  it('uses a pale text shade only for the dark theme', () => {
    const paleInLightMode = [...SRC.matchAll(/(?<![\w:-])((?:hover:)?text-[a-z]+-(?:100|200|300|400)(?:\/\d+)?)/g)]
      .map(match => match[1])
    // The one left is the full stop of the "cirqle." wordmark: decoration, not text to read.
    expect(paleInLightMode).toEqual(['text-blue-400'])
  })

  it('keeps the dark theme as it was', () => {
    expect(SRC).toContain('text-orange-800 dark:text-orange-200') // "Action needed from you"
    expect(SRC).toContain('text-violet-800 dark:text-violet-200') // "Under review" banner
    expect(SRC).toContain('text-green-800 dark:text-green-400') // "On Going" chip
    expect(SRC).toContain('text-red-700 dark:text-red-400') // the form's error line, "Cancel request"
    expect(SRC).toContain('text-pink-700 dark:text-pink-400') // "Request revision"
    expect(SRC).toContain('text-amber-800 dark:text-amber-300') // the shared Drive folder
  })
})

describe('client request page captions', () => {
  // The headings, dates, hints and the footer were faded to 40-70% of the
  // theme's muted colour: 1.73:1 to 3.48:1 on the light page and below the
  // line in dark too (14 of 65 pieces of text with every request opened). They
  // now use the muted colour itself. Icons and the drag handle may stay faint.
  it('does not fade text people have to read', () => {
    const fadedText = [...SRC.matchAll(/<(?:p|span|label|h[1-6])\b[^>]*\btext-muted-foreground\/\d+/g)].map(match => match[0])
    expect(fadedText).toEqual([])
  })

  it('keeps the faint shade for icons and the drag handle only', () => {
    const faded = [...SRC.matchAll(/(?<![\w:-])text-muted-foreground\/\d+/g)].map(match => match[0])
    expect(faded).toEqual([
      'text-muted-foreground/40', // the drag handle
      'text-muted-foreground/50', // the pencil beside a field
      'text-muted-foreground/50', // the pencil beside the deadline
      'text-muted-foreground/50', // the clock beside each activity line
    ])
  })
})

describe('client request page drag list', () => {
  it('has a fixed id', () => {
    // Without one the drag library numbers its hidden instructions by how many
    // lists the server has drawn so far ("DndDescribedBy-13" from the server,
    // "DndDescribedBy-0" in the browser), so every handle pointed at nothing.
    expect(SRC).toContain('<DndContext id="intake-dnd"')
  })
})
