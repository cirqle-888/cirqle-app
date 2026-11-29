import { describe, expect, it } from 'vitest'
import { CREATIVE_TEXT_MODES } from './creative'
import {
  CREATIVE_PACK_KEY, PACK_MAX_POSTS, cardProgress, defaultTextMode, flowSummary, nextFlowStep, packPostLines, packValues,
  type ClientFlow, type FlowPost,
} from './flow'
import { missingRequired, renderPrompt } from './render'
import { templateByKey } from './templates'

const FULL = {
  brand: 'Seastar', business: 'Catering', location: 'Kondotty', audience: 'Families', language: 'Malayalam',
  colors: 'Maroon', look: 'Warm', platforms: 'Instagram', postsPerWeek: '3 posters', links: 'https://instagram.com/seastar',
}
const post = (n: number, over: Partial<FlowPost> = {}): FlowPost => ({
  id: `p${n}`, date: `2026-12-0${n}`, title: `Post ${n}`, contentType: 'poster', caption: null, notes: null, sent: false, ...over,
})
const flow = (over: Partial<ClientFlow> = {}): ClientFlow => ({
  plans: [{ id: 'c1', month: '2026-12-01', status: 'active', posts: 3, sent: 1, emptyTrendSlots: 0 }],
  posts: [post(1, { sent: true }), post(2), post(3)],
  context: { topPosts: '', recentPosts: '', competitors: '' },
  ...over,
})

describe('cardProgress', () => {
  it('names what a plan still needs, and is ready with two gaps or fewer', () => {
    expect(cardProgress(null)).toMatchObject({ filled: 0, ready: false })
    const p = cardProgress({ ...FULL, links: '', look: '' })
    expect(p.missing).toEqual(['Look and feel', 'Page links'])
    expect(p.ready).toBe(true)
    expect(cardProgress({ ...FULL, links: '', look: '', colors: '' }).ready).toBe(false)
    expect(cardProgress(FULL).missingStyle).toContain('Existing designs')
  })
})

describe('nextFlowStep', () => {
  it('walks card, plan, creatives, designers', () => {
    expect(nextFlowStep(null, flow())).toBe('card')
    expect(nextFlowStep(FULL, null)).toBe('plan')
    expect(nextFlowStep(FULL, flow({ plans: [{ id: null, month: '2026-12-01', status: null, posts: 0, sent: 0, emptyTrendSlots: 0 }], posts: [] }))).toBe('plan')
    expect(nextFlowStep(FULL, flow())).toBe('creatives')
    expect(flowSummary('creatives', flow())).toBe('2 posts in the next 14 days need their creative.')
    expect(nextFlowStep(FULL, flow({ posts: [post(1, { sent: true })] }))).toBe('designers')
  })
})

describe('defaultTextMode', () => {
  it('lets the AI write English and leaves other languages to the designer', () => {
    expect(defaultTextMode({ language: 'English' })).toBe(CREATIVE_TEXT_MODES[0])
    expect(defaultTextMode({ language: 'Malayalam' })).toBe(CREATIVE_TEXT_MODES[1])
    expect(defaultTextMode({ language: 'Malayalam + English' })).toBe(CREATIVE_TEXT_MODES[1])
    expect(defaultTextMode(null)).toBe(CREATIVE_TEXT_MODES[1])
  })
})

describe('the creative pack', () => {
  it('numbers the posts with their date, format and words', () => {
    const out = packPostLines([
      post(2, { title: 'Fish offer', contentType: 'story', caption: '<p>Text on design:</p><p>Fresh catch / Order now</p>', notes: 'Idea: fish on ice' }),
      post(3),
    ])
    expect(out).toBe([
      'POST 1 (2026-12-02): Fish offer', '  Kind: Story', '  Idea: fish on ice',
      '  Format: Story or reel cover, 9:16 (1080 x 1920)', '  Words on the design: Fresh catch / Order now',
      '', 'POST 2 (2026-12-03): Post 3', '  Kind: Poster', '  Format: Poster, 4:5 for the feed (1080 x 1350)',
    ].join('\n'))
  })

  it('never asks for more posts than one chat can hold', () => {
    const many = Array.from({ length: 12 }, (_, i) => post(1, { id: `x${i}`, title: `T${i}` }))
    expect(packPostLines(many).match(/^POST \d+/gm)).toHaveLength(PACK_MAX_POSTS)
  })

  it('renders a complete prompt from the plan alone', () => {
    const t = templateByKey(CREATIVE_PACK_KEY)!
    const values = packValues([post(2), post(3)], { topPosts: '· Reel, reach 900: "Stage"', recentPosts: '', competitors: '' })
    expect(missingRequired(t, values)).toEqual([])
    const out = renderPrompt(t, values, FULL)
    expect(out).toContain('POST 2 (2026-12-03): Post 3')
    expect(out).toContain('reach 900')
    expect(out).not.toContain('{{')
    expect(out).not.toMatch(/recent posts:|Competitors, to be/)
    expect(out).toContain('start with POST 1')
  })
})
