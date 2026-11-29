import { describe, it, expect } from 'vitest'
import {
  aiPromptForBrief, extractAiPrompt, postPromptWithCard, promptFromBrief,
  READY_POST_TEMPLATE, readyPostPrompt, readyPostValues, type BriefForPrompt,
} from './content-brief-prompt'
import { renderClientCard, renderPrompt } from './prompt-studio/render'
import { templateByKey } from './prompt-studio/templates'
import { captionHtmlToText, PLATFORMS } from './social/plan'

const notes = [
  'Goal: trust before the wedding season',
  'Visual direction: wide shot of the buffet, warm light, red accents',
  'AI prompt (paste into the image or video tool):\nA lavish Kerala wedding buffet, golden hour, shallow depth of field. No text in the image, no logo.',
  'Reference searches: kerala wedding buffet',
].join('\n\n')

describe('extractAiPrompt', () => {
  it('takes the text under the AI prompt label, up to the next labelled section', () => {
    expect(extractAiPrompt(notes)).toBe('A lavish Kerala wedding buffet, golden hour, shallow depth of field. No text in the image, no logo.')
  })
  it('reads an inline prompt and keeps unlabelled follow-on paragraphs', () => {
    expect(extractAiPrompt('AI prompt: chef plating mandi\n\nclose-up, steam rising\n\nPost by: 12 Dec')).toBe('chef plating mandi\n\nclose-up, steam rising')
    expect(extractAiPrompt('AI video prompt: slow pan over biriyani')).toBe('slow pan over biriyani')
  })
  it('returns null when there is no prompt', () => {
    expect(extractAiPrompt('Goal: reach')).toBeNull()
    expect(extractAiPrompt(null)).toBeNull()
    expect(extractAiPrompt('AI prompt:')).toBeNull()
  })
})

describe('prompt from the brief', () => {
  it('uses the visual direction and keeps space for the design text', () => {
    const p = promptFromBrief({ title: 'Christmas wishes', contentType: 'poster', caption: 'Text on design:\nMerry Christmas\nSea Star\n\nCaption here', notes: 'Visual direction: red and white, star lights', platforms: ['instagram'] })
    expect(p).toContain('Create a poster for Instagram: Christmas wishes.')
    expect(p).toContain('Look: red and white, star lights')
    expect(p).toContain('Merry Christmas / Sea Star')
    expect(p).toContain('No text in the image, no logo.')
  })
  it('prefers the planner’s own prompt', () => {
    expect(aiPromptForBrief({ title: 'x', contentType: 'post', caption: null, notes }).fromNotes).toBe(true)
    expect(aiPromptForBrief({ title: 'x', contentType: 'reel', caption: null, notes: 'Goal: reach' })).toMatchObject({ fromNotes: false })
  })
})

describe('prompt with the client card', () => {
  const card = renderClientCard({
    brand: 'Sea Star Catering & Events',
    colors: 'Red #FE0000, white #FFFFFF',
    neverShow: 'Non-Indian looking people, blonde hair',
    audienceByService: 'Weddings: local families and couples, Kerala wedding wear\nOffice parties: colleagues in smart office wear',
  })
  const brief = {
    title: 'Grand wedding package',
    contentType: 'poster',
    caption: 'Hook: x\n\nText on design:\nകല്യാണം ഗ്രാൻഡ്\n₹3,45,000\n\nCaption: y',
    notes: `Theme: Wedding packages\n\n${notes}`,
    platforms: ['instagram', 'facebook'],
    date: '2026-12-01',
  }

  it('puts the card, the post and the prompt together for a fresh chat', () => {
    const out = postPromptWithCard(card, brief)
    const at = (block: string) => out.indexOf(`\n\n${block}\n`)
    expect(at('CLIENT CARD')).toBeGreaterThan(0)
    expect(at('CLIENT CARD')).toBeLessThan(at('POST'))
    expect(at('POST')).toBeLessThan(at('AI PROMPT'))
    expect(out).toContain('Brand: Sea Star Catering & Events')
    expect(out).toContain('Never show: Non-Indian looking people, blonde hair')
    expect(out).toContain('Format: Poster for Instagram and Facebook')
    expect(out).toContain('Publishes: 1 December 2026')
    expect(out).toContain('Theme: Wedding packages')
    expect(out).toContain('Goal: trust before the wedding season')
    expect(out).toContain('Text on design: കല്യാണം ഗ്രാൻഡ് / ₹3,45,000')
    expect(out).toContain('Visual direction: wide shot of the buffet, warm light, red accents')
    expect(out.endsWith('A lavish Kerala wedding buffet, golden hour, shallow depth of field. No text in the image, no logo.')).toBe(true)
  })

  it('points at the audience line and keeps space for the designer\'s text', () => {
    const out = postPromptWithCard(card, brief)
    expect(out).toContain('Audience by service: Weddings: local families and couples, Kerala wedding wear; Office parties')
    expect(out).toContain('from the Audience by service line that matches this post')
    expect(out).toContain('leave clear space for the text on design, the logo and the location line')
  })

  it('without an audience line, still asks for people who fit the audience', () => {
    const out = postPromptWithCard(renderClientCard({ brand: 'X' }), { ...brief, notes: 'AI prompt: chef plating mandi, steam rising' })
    expect(out).toContain('Match the people, their clothes and the setting to the audience')
    expect(out).not.toContain('leave clear space')
  })

  it('with no card, copies the prompt alone', () => {
    expect(postPromptWithCard('', brief)).toBe(aiPromptForBrief(brief).text)
    expect(postPromptWithCard(null, brief)).toBe(aiPromptForBrief(brief).text)
  })
})

describe('ready-to-post design from the brief', () => {
  const t = templateByKey(READY_POST_TEMPLATE)!
  const sizes = t.fields.find(f => f.key === 'size')!.options!
  const LOGO = 'https://example.supabase.co/storage/v1/object/public/prompt-studio/logos/c1/logo.png'
  const card = {
    brand: 'Acme Bakes', business: 'Home bakery', contact: '+91 00000 00000', look: 'Warm and homely',
    colors: 'Brown #6B3E26, cream', offer: 'Standing offer: 10% off every Monday', goal: 'Calls',
    links: 'https://example.com/acme', logo: LOGO,
  }
  const brief: BriefForPrompt = {
    title: 'Christmas cake orders open',
    contentType: 'poster',
    caption: 'Hook: Cakes are back\n\nText on design:\nChristmas Cakes / Plum cake ₹499/kg / Order on WhatsApp\n\nCaption:\nOur ovens are warm again.\n\n#plumcake #christmas',
    notes: 'Goal: enquiries before the 20th\n\nVisual direction: one cake on a wooden table, warm light\n\nAI prompt: a plum cake on a wooden table. No text in the image, no logo.',
    platforms: ['instagram', 'facebook'],
    date: '2026-12-10',
  }
  /** The word lines under WORDS in a rendered prompt. */
  const wordLines = (text: string) =>
    text.slice(text.indexOf('WORDS:'), text.indexOf('\nLOGO:')).split('\n').filter(l => l.startsWith('- '))

  it('is Prompt Studio’s template, filled from the title, the Text on design and the platforms', () => {
    const out = readyPostPrompt(brief, card)!.text
    expect(out).toBe(renderPrompt(t, readyPostValues(brief)!.values, card))
    expect(out).toContain('POST: Christmas cake orders open')
    expect(out).toContain('- Headline: "Christmas Cakes"')
    expect(out).toContain('- Second line: "Plum cake ₹499/kg"')
    expect(out).toContain('- Call to action: "Order on WhatsApp"')
    expect(out).toContain('SIZE: Feed post 4:5, 1080 × 1350 px')
    expect(out.trimEnd().endsWith('Output only the finished design. No explanation.')).toBe(true)
  })

  it('invents no words: every value comes from the title or the Text on design', () => {
    const { values } = readyPostValues(brief)!
    expect(Object.keys(values).sort()).toEqual(['cta', 'headline', 'need', 'size', 'subline'])
    const source = `${brief.title}\n${captionHtmlToText(brief.caption)}`
    for (const [key, value] of Object.entries(values))
      if (key !== 'size') for (const line of value.split('\n')) expect(source, key).toContain(line)
    const out = readyPostPrompt(brief, card)!.text
    expect(wordLines(out)).toEqual([
      '- Headline: "Christmas Cakes"', '- Second line: "Plum cake ₹499/kg"', '- Call to action: "Order on WhatsApp"',
    ])
    // The rest of the caption, the notes and the picture-only prompt stay out.
    for (const absent of ['Cakes are back', 'ovens', '#plumcake', 'enquiries', 'wooden table', 'No text in the image', '- Offer:', 'From the CLIENT CARD, exactly', 'AVOID:'])
      expect(out).not.toContain(absent)
  })

  it('with no Text on design, lists no words and leaves the headline to the template’s rule', () => {
    const out = readyPostPrompt({ ...brief, caption: 'Caption:\nOur ovens are warm again.' }, card)!.text
    expect(wordLines(out)).toEqual([])
    expect(out).toContain('With no headline given, write one of 6 words at most from the POST line')
  })

  it('never puts "[ask client]" on the design, and says which line it left out', () => {
    const r = readyPostPrompt({
      ...brief,
      title: 'Seer fish offer [ask client]',
      caption: 'Text on design:\nSeer Fish Fest / ₹[ask client]/kg / Order on WhatsApp',
    }, card)!
    expect(r.leftOut).toEqual(['₹[ask client]/kg'])
    expect(r.text).not.toContain('[ask client]')
    expect(r.text).toContain('POST: Seer fish offer\n')
    expect(wordLines(r.text)).toEqual(['- Headline: "Seer Fish Fest"', '- Call to action: "Order on WhatsApp"'])
    const headless = readyPostValues({ ...brief, caption: 'Text on design: [ask client]% OFF / This weekend' })!
    expect(headless.values).toMatchObject({ headline: '', subline: 'This weekend', cta: '' })
    expect(headless.leftOut).toEqual(['[ask client]% OFF'])
  })

  it('reads Text on design one per line, as a list, or run straight into the caption', () => {
    expect(readyPostValues({ ...brief, caption: 'Text on design:\nകല്യാണം ഗ്രാൻഡ്\n₹3,45,000\n\nCaption: y' })!.values)
      .toMatchObject({ headline: 'കല്യാണം ഗ്രാൻഡ്', subline: '₹3,45,000', cta: '' })
    expect(readyPostValues({ ...brief, caption: '<p>Text on design:</p><ul><li>Grand Opening</li><li>Fresh fish daily</li></ul><p>Caption: come early</p>' })!.values)
      .toMatchObject({ headline: 'Grand Opening', subline: 'Fresh fish daily', cta: '' })
    expect(readyPostValues({ ...brief, caption: 'Text on design: Open 24/7 / Call now' })!.values)
      .toMatchObject({ headline: 'Open 24/7', subline: 'Call now', cta: '' })
    // More than three: the first is the headline, the last the call to action, the rest the second line.
    expect(readyPostValues({ ...brief, caption: 'Text on design:\nGrand Opening\nFresh fish daily\n20% OFF\nCall 00000 00000' })!.values)
      .toMatchObject({ headline: 'Grand Opening', subline: 'Fresh fish daily\n20% OFF', cta: 'Call 00000 00000' })
    expect(readyPostValues({ ...brief, caption: 'Text on design: none' })!.values)
      .toMatchObject({ headline: '', subline: '', cta: '' })
  })

  it('takes only the quoted words from labelled lines, never the labels or layout notes', () => {
    const b = {
      ...brief,
      caption: [
        'HOOK: Is your match-night food ready?',
        'TEXT ON THE DESIGN:\nHeadline (big, chunky Malayalam): "കളി ജയിക്കും!"\nSmall line: “Match night? Mandi ready!”\nSticker / button: "Party order → DM us"\nBottom: wordmark (bottom left) · Location: Town centre (bottom right)',
        'CAPTION:\nSemi-final night is here.',
      ].join('\n\n'),
    }
    expect(readyPostValues(b)!.values).toMatchObject({ headline: 'കളി ജയിക്കും!', subline: 'Match night? Mandi ready!', cta: 'Party order → DM us' })
    const out = readyPostPrompt(b, card)!.text
    for (const absent of ['Headline (big', 'Small line', 'Sticker', 'wordmark', 'Town centre', 'Semi-final night'])
      expect(out).not.toContain(absent)
    // A plain line among labelled ones is still words; a note with a colon is not.
    expect(readyPostValues({ ...brief, caption: 'Text on design:\nGrand Opening\nOffer: "20% off"\nLogo: top right' })!.values)
      .toMatchObject({ headline: 'Grand Opening', subline: '20% off', cta: '' })
    // Quotes around a whole part are dropped; quotes inside words stay.
    expect(readyPostValues({ ...brief, caption: 'Text on design: "Grand Opening" / "20% off"' })!.values)
      .toMatchObject({ headline: 'Grand Opening', subline: '20% off' })
    expect(readyPostValues({ ...brief, caption: 'Text on design: Say "Hi" on WhatsApp' })!.values)
      .toMatchObject({ headline: 'Say "Hi" on WhatsApp' })
  })

  it('finds the words under the other names a brief gives them', () => {
    for (const heading of ['Text on design', 'TEXT ON THE DESIGN', 'Text on poster', 'Design text', 'On-screen text'])
      expect(readyPostValues({ ...brief, caption: `Hook: x\n\n${heading}:\nGrand Opening / Call now\n\nCaption: y` })!.values, heading)
        .toMatchObject({ headline: 'Grand Opening', subline: 'Call now' })
    // Only a heading that starts a line counts.
    expect(readyPostValues({ ...brief, caption: 'Caption: we put no text on design: just the photo' })!.values.headline).toBe('')
  })

  it('picks the size from the format and the platforms', () => {
    const size = (b: Partial<BriefForPrompt>) => readyPostValues({ ...brief, ...b })!.values.size
    expect(size({ contentType: 'story', platforms: ['instagram'] })).toMatch(/^Story or WhatsApp status 9:16/)
    expect(size({ platforms: ['whatsapp'] })).toMatch(/^Story or WhatsApp status 9:16/)
    expect(size({ platforms: ['youtube'] })).toMatch(/^Thumbnail 16:9/)
    expect(size({ platforms: ['linkedin'] })).toMatch(/^Square 1:1/)
    expect(size({ platforms: ['facebook', 'whatsapp'] })).toMatch(/^Feed post 4:5/)
    expect(size({ platforms: [] })).toBeUndefined()
    expect(readyPostPrompt({ ...brief, platforms: null }, card)!.text).toContain('SIZE: Feed post 4:5')
    for (const p of PLATFORMS) expect(sizes, p).toContain(size({ platforms: [p] }))
  })

  it('is offered only for a titled still design', () => {
    // A carousel's Text on design runs over several slides; the template makes one design.
    for (const contentType of ['reel', 'video', 'carousel', 'blog', 'seo', 'email'])
      expect(readyPostValues({ ...brief, contentType }), contentType).toBeNull()
    for (const contentType of ['post', 'story', 'flyer', 'poster', 'ad', 'other', null])
      expect(readyPostValues({ ...brief, contentType }), String(contentType)).not.toBeNull()
    expect(readyPostValues({ ...brief, title: ' ' })).toBeNull()
    expect(readyPostValues({ ...brief, title: '[ask client]' })).toBeNull()
    expect(readyPostValues({ ...brief, title: 'Trend slot (fill from the daily trend check)' })).toBeNull()
  })

  it('takes only the design lines of the card, with the logo as a file to attach', () => {
    const out = readyPostPrompt(brief, card)!.text
    for (const kept of ['Brand: Acme Bakes', 'Look and feel: Warm and homely', `Logo: ${LOGO}`]) expect(out).toContain(kept)
    for (const left of ['Standing offer', 'Main goal', 'Page links']) expect(out).not.toContain(left)
    const bare = readyPostPrompt(brief, null)!.text
    expect(bare.startsWith('Design one finished social media post')).toBe(true)
    expect(bare).not.toContain('CLIENT CARD above')
  })

  it('leaves the picture-only copies as they were', () => {
    expect(aiPromptForBrief(brief).text).toBe('a plum cake on a wooden table. No text in the image, no logo.')
    expect(postPromptWithCard(renderClientCard(card), brief)).not.toContain('Design one finished')
  })
})
