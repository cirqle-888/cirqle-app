import { describe, expect, it } from 'vitest'
import {
  CREATIVE_FORMATS, CREATIVE_KEYS, CREATIVE_STUDY_KEY, CREATIVE_TEXT_MODES, HANDOFF_MAX_AGE_MS,
  competitorLines, creativeValuesFromPost, readHandoff, recentPostLines, topPostLines, usesCreativeContext,
} from './creative'
import { missingRequired, renderPrompt } from './render'
import { templateByKey } from './templates'

const CARD = { brand: 'Seastar', audience: 'Malabar families planning a wedding', colors: 'Maroon #7A1F2B, gold' }

describe('creative templates', () => {
  it('both exist in Social Media and take the same post', () => {
    for (const key of CREATIVE_KEYS) {
      const t = templateByKey(key)!
      expect(t.category, key).toBe('social')
      expect(t.usesClientCard, key).toBe(true)
      for (const f of ['need', 'format', 'words', 'textMode']) expect(t.fields.some(x => x.key === f), `${key}.${f}`).toBe(true)
    }
  })

  it('study and match renders a finished prompt with only the post filled in', () => {
    const t = templateByKey(CREATIVE_STUDY_KEY)!
    expect(t.direct).toBe(true)
    expect(usesCreativeContext(t)).toBe(true)
    expect(missingRequired(t, { need: 'Weekend fish offer' })).toEqual([])
    const out = renderPrompt(t, { need: 'Weekend fish offer' }, CARD)
    expect(out).toContain('CLIENT CARD')
    expect(out).toContain('POST: Weekend fish offer')
    expect(out).toContain('Layout pattern; Colours; Text style; Logo and contact position')
    expect(out).not.toContain('{{')
    // Empty "from the app" boxes leave no dangling label behind.
    expect(out).not.toMatch(/Posts that did well|recent posts|Competitors, to be/)
    expect(out.trim().endsWith('Output only the image.')).toBe(true)
  })

  it('the app records and the picture-only choice reach the prompt', () => {
    const t = templateByKey(CREATIVE_STUDY_KEY)!
    const out = renderPrompt(t, {
      need: 'Onam sadya booking', textMode: CREATIVE_TEXT_MODES[1],
      topPosts: '· Reel, reach 9,000: "Stage decor"', recentPosts: '· 2026-11-20: Team photo',
    }, CARD)
    expect(out).toContain('Picture only')
    expect(out).toContain('reach 9,000')
    expect(out).toContain('2026-11-20: Team photo')
  })
})

describe('creativeValuesFromPost', () => {
  it('takes the idea, the look and the words on the design from a planned post', () => {
    const v = creativeValuesFromPost({
      title: 'Friday fish offer', contentType: 'story',
      caption: '<p>Text on design:</p><p>Fresh catch / Order now</p>',
      notes: 'Idea: fresh fish on ice\n\nGoal: enquiry\n\nVisual direction: red header band, fish in the centre\n\nAI prompt: a fish',
    })
    expect(v.need).toBe('Friday fish offer\nKind: Story\nIdea: fresh fish on ice\nGoal: enquiry\nVisual direction: red header band, fish in the centre')
    expect(v.format).toBe(CREATIVE_FORMATS[2])
    expect(v.words).toContain('Fresh catch')
  })

  it('uses plain notes as the brief and a poster as the default format', () => {
    const v = creativeValuesFromPost({ title: 'Rain day delivery', contentType: null, caption: null, notes: 'Show a delivery boy in the rain' })
    expect(v.need).toBe('Rain day delivery\nShow a delivery boy in the rain')
    expect(v.format).toBe(CREATIVE_FORMATS[0])
    expect(v.words).toBeUndefined()
  })
})

describe('readHandoff', () => {
  const now = 1_000_000_000
  const raw = (over: object = {}) => JSON.stringify({ at: now - 1000, clientId: 'c1', templateKey: CREATIVE_STUDY_KEY, title: 'T', values: { need: 'x', bad: 3 }, ...over })
  it('accepts a fresh handoff for this client and template, keeping text values only', () => {
    expect(readHandoff(raw(), now, 'c1', CREATIVE_STUDY_KEY)).toEqual({ at: now - 1000, clientId: 'c1', templateKey: CREATIVE_STUDY_KEY, title: 'T', values: { need: 'x' } })
  })
  it('refuses an old one, another client, another template and broken text', () => {
    expect(readHandoff(raw({ at: now - HANDOFF_MAX_AGE_MS - 1 }), now, 'c1', CREATIVE_STUDY_KEY)).toBeNull()
    expect(readHandoff(raw(), now, 'c2', CREATIVE_STUDY_KEY)).toBeNull()
    expect(readHandoff(raw(), now, 'c1', 'other')).toBeNull()
    expect(readHandoff('{nope', now, 'c1', CREATIVE_STUDY_KEY)).toBeNull()
    expect(readHandoff(null, now, 'c1', CREATIVE_STUDY_KEY)).toBeNull()
  })
})

describe('lines from the app records', () => {
  const post = (caption: string, reach: number, at: string) => ({ caption, media_product_type: 'REELS', permalink: null, posted_at: at, reach, views: null, total_interactions: 40 })
  it('lists the best-reaching posts first and skips posts with no numbers', () => {
    const out = topPostLines([post('Small', 100, '2026-11-01T00:00:00Z'), post('Big one', 9000, '2026-11-02T00:00:00Z'), post('None', 0, '2026-11-03T00:00:00Z')])
    expect(out.split('\n')).toEqual(['· Reel, reach 9,000, 40 interactions: "Big one"', '· Reel, reach 100, 40 interactions: "Small"'])
  })
  it('lists recent posts newest first, posted and planned together, without repeats', () => {
    const out = recentPostLines(
      [post('Team photo', 10, '2026-11-20T08:00:00Z')],
      [{ scheduled_date: '2026-11-25', title: 'Fish offer', content_type: 'poster' }, { scheduled_date: '2026-11-18', title: 'team photo', content_type: 'post' }],
    )
    expect(out).toBe('· 2026-11-25: Fish offer\n· 2026-11-20: Team photo')
  })
  it('puts the pages on the card above the saved ads', () => {
    const out = competitorLines([{ page_name: 'Rival Mart', headline: 'Big sale', body: null, cta: 'Shop Now' }], '@rival, @other')
    expect(out).toBe('· Pages to study: @rival, @other\n· Rival Mart: "Big sale" (button: Shop Now)')
    expect(competitorLines([], '')).toBe('')
  })
})
