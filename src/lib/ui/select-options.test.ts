import { createElement as h, Fragment } from 'react'
import { describe, expect, it } from 'vitest'
import {
  PANEL_MAX_H, SEARCH_FROM, changeEvent, firstUsable, matchFrom, optionsFrom, panelHeight, shownOptions, step, textOf,
  type SelectOption,
} from './select-options'

const opt = (value: string | undefined, text: unknown, extra: Record<string, unknown> = {}) =>
  h('option', { value, key: String(value ?? text), ...extra } as never, text as never)

describe('reading a native select’s children', () => {
  it('reads values, labels, groups, disabled and hidden options, through fragments, arrays and conditions', () => {
    const shownToo = false
    const options = optionsFrom([
      opt('', 'All clients'),
      opt(undefined, 'No value: the text is the value'),
      h(Fragment, { key: 'f' }, opt('a', ['Acme', ' (', 'A1', ')']), shownToo && opt('x', 'never there')),
      h('optgroup', { key: 'g', label: 'Archived' }, opt('b', 'Beta', { disabled: true }), opt('c', 7)),
      h('optgroup', { key: 'off', label: 'Closed', disabled: true }, opt('d', 'Delta')),
      opt('p', 'Choose one…', { hidden: true }),
      'loose text is ignored',
      null,
    ])
    expect(options).toEqual<SelectOption[]>([
      { value: '', label: 'All clients', disabled: false, hidden: false, group: undefined },
      { value: 'No value: the text is the value', label: 'No value: the text is the value', disabled: false, hidden: false, group: undefined },
      { value: 'a', label: 'Acme (A1)', disabled: false, hidden: false, group: undefined },
      { value: 'b', label: 'Beta', disabled: true, hidden: false, group: 'Archived' },
      { value: 'c', label: '7', disabled: false, hidden: false, group: 'Archived' },
      { value: 'd', label: 'Delta', disabled: true, hidden: false, group: 'Closed' },
      { value: 'p', label: 'Choose one…', disabled: false, hidden: true, group: undefined },
    ])
  })

  it('turns numeric values into the strings a native select compares', () => {
    expect(optionsFrom(opt(25 as never, '25 rows'))[0].value).toBe('25')
  })

  it('flattens text however it is nested', () => {
    expect(textOf(['A', 1, null, false, h('b', null, 'C')])).toBe('A1C')
  })
})

describe('the change event', () => {
  it('gives a handler written for a native select what it reads', () => {
    const e = changeEvent('b', { name: 'kind', id: 'k', index: 2 })
    expect(e.target.value).toBe('b')
    expect(e.currentTarget.value).toBe('b')
    expect(e.target.name).toBe('kind')
    expect(e.target.selectedIndex).toBe(2)
    expect(() => { e.preventDefault(); e.stopPropagation(); e.persist() }).not.toThrow()
  })
})

const list = (labels: string[], disabled: number[] = []): SelectOption[] =>
  labels.map((label, i) => ({ value: String(i), label, disabled: disabled.includes(i), hidden: false }))

describe('the open list', () => {
  it('searches by label, leaving hidden options out', () => {
    const options = [...list(['Apple', 'Banana', 'Grape']), { value: 'h', label: 'Hidden apple', disabled: false, hidden: true }]
    expect(shownOptions(options, '').map(o => o.label)).toEqual(['Apple', 'Banana', 'Grape'])
    expect(shownOptions(options, ' AP ').map(o => o.label)).toEqual(['Apple', 'Grape'])
  })

  it('gets a search box only from SEARCH_FROM options', () => {
    expect(SEARCH_FROM).toBeGreaterThan(5)
  })

  it('knows a short list is short, so it can open below a box near the bottom', () => {
    expect(panelHeight(list(['Pick one', 'creative', 'budget']), false)).toBeLessThan(130)
    const grouped = list(['A', 'B', 'C']).map((o, i) => ({ ...o, group: i ? 'Closed' : 'Open' }))
    expect(panelHeight(grouped, false)).toBeGreaterThan(panelHeight(list(['A', 'B', 'C']), false))
    expect(panelHeight(list(Array.from({ length: 40 }, (_, i) => `Client ${i}`)), true)).toBe(PANEL_MAX_H)
  })
})

describe('keyboard movement', () => {
  const l = list(['A', 'B', 'C', 'D', 'E'], [1, 4])

  it('skips options that cannot be picked and stops at the ends', () => {
    expect(step(l, 0, 1)).toBe(2)
    expect(step(l, 2, -1)).toBe(0)
    expect(step(l, 3, 1)).toBe(3)
    expect(step(l, 0, -1)).toBe(0)
  })

  it('pages by several, and starts at an end when nothing is active', () => {
    expect(step(l, 0, 8)).toBe(3)
    expect(step(l, -1, 1)).toBe(0)
    expect(step(l, -1, -1)).toBe(3)
    expect(firstUsable(l, true)).toBe(3)
    expect(firstUsable(list(['x'], [0]))).toBe(-1)
  })

  it('jumps to the next option starting with what was typed, and wraps round', () => {
    const fruit = list(['Apple', 'Banana', 'Blueberry', 'Cherry'])
    expect(matchFrom(fruit, 'b', 0)).toBe(1)
    expect(matchFrom(fruit, 'b', 1)).toBe(2)
    expect(matchFrom(fruit, 'b', 2)).toBe(1)
    expect(matchFrom(fruit, 'bl', 0)).toBe(2)
    expect(matchFrom(fruit, 'z', 3)).toBe(3)
  })
})
