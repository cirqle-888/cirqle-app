import { describe, it, expect } from 'vitest'
import { templateByKey } from './templates'
import { renderPrompt, missingRequired } from './render'
import { shuffleValues, shuffleFields, pick, rollOf, avoidFrom } from './shuffle'

const t = templateByKey('flyer-title-shuffle')!
/** A fixed sequence instead of Math.random, so tests are repeatable. */
const seq = (...xs: number[]) => { let i = 0; return () => xs[i++ % xs.length] }

describe('Title shuffle', () => {
  it('lists five shuffle fields, each a select with options', () => {
    expect(shuffleFields(t).map(f => f.key)).toEqual(['backdrop', 'stage', 'lettering', 'elements', 'mood'])
    for (const f of shuffleFields(t)) expect(f.options!.length, f.key).toBeGreaterThanOrEqual(8)
  })

  it('every default uses a real option', () => {
    for (const [k, v] of Object.entries(t.defaults || {})) expect(t.fields.find(f => f.key === k)!.options).toContain(v)
  })

  it('a roll fills every part with one of its options', () => {
    const v = shuffleValues(t, { title: 'SAVING' })
    for (const f of shuffleFields(t)) expect(f.options).toContain(v[f.key])
    expect(v.title).toBe('SAVING')
  })

  it('a new roll never repeats the current pick or the recent ones', () => {
    const stages = shuffleFields(t).find(f => f.key === 'stage')!.options!
    const recent = [{ stage: stages[1] }, { stage: stages[2] }]
    for (let i = 0; i < 50; i++) {
      const v = shuffleValues(t, { stage: stages[0] }, { avoid: avoidFrom(recent) })
      expect([stages[0], stages[1], stages[2]]).not.toContain(v.stage)
    }
  })

  it('falls back to all options when every one was used', () => {
    expect(pick(['a', 'b'], ['a', 'b'], seq(0.99))).toBe('b')
  })

  it('onlyEmpty and keep leave chosen parts alone', () => {
    const stage = shuffleFields(t).find(f => f.key === 'stage')!.options![3]
    expect(shuffleValues(t, { stage }, { onlyEmpty: true }).stage).toBe(stage)
    expect(shuffleValues(t, { stage }, { keep: ['stage'] }).stage).toBe(stage)
  })

  it('rollOf keeps only the design parts', () => {
    const v = shuffleValues(t, { title: 'X' }, { rand: seq(0) })
    expect(Object.keys(rollOf(t, v))).toEqual(['backdrop', 'stage', 'lettering', 'elements', 'mood'])
  })

  it('renders prefix, title and suffix, and drops the empty optional lines', () => {
    const v = shuffleValues(t, { ...t.defaults, title: 'SAVING', prefix: 'THURSDAY', suffix: 'DEALS' }, { rand: seq(0) })
    const out = renderPrompt(t, v, null)
    expect(out).toContain('- Small line above: "THURSDAY"')
    expect(out).toContain('- Main title, the biggest words: "SAVING"')
    expect(out).toContain('- Line below: "DEALS"')
    expect(out).toContain('- Title stage: Hanging wooden signboard')
    expect(out).not.toContain('Theme:')
    expect(out).not.toContain('{{')
    expect(out).toMatch(/Output only the image\.$/)
    expect(missingRequired(t, {})).toEqual(['Main title (spelled exactly)'])
  })

  it('a Malayalam title with a theme keeps both, with the attached-picture mode', () => {
    const v = shuffleValues(t, { ...t.defaults, title: 'വ്യാഴം ചന്ത', theme: 'Onam', titleText: t.fields.find(f => f.key === 'titleText')!.options![1] })
    const out = renderPrompt(t, v, null)
    expect(out).toContain('"വ്യാഴം ചന്ത"')
    expect(out).toContain('- Theme: Onam.')
    expect(out).toContain('keep every letter shape exactly')
    expect(out).not.toContain('Small line above')
  })
})
