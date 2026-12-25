/**
 * The closed box of the standard dropdown, as the server renders it: the
 * chosen label, the accessible combobox, the page's own classes or the field
 * look, and a hidden native select only where a form needs one.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import Select, { FIELD_LOOK } from './select'
import AppSelect from './app-select'

const fruit = [
  <option key="a" value="a">Apple</option>,
  <option key="b" value="b">Banana</option>,
]

describe('Select', () => {
  it('shows the chosen option as an accessible combobox, with no native select', () => {
    const html = renderToStaticMarkup(<Select value="b" onChange={() => {}} aria-label="Fruit">{fruit}</Select>)
    expect(html).toContain('role="combobox"')
    expect(html).toContain('aria-haspopup="listbox"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-label="Fruit"')
    expect(html).toMatch(/truncate">Banana</)
    expect(html).not.toContain('<select')
  })

  it('keeps the page’s own classes on the one element, without the field look', () => {
    const html = renderToStaticMarkup(<Select value="a" onChange={() => {}} className="flex-1 bg-secondary text-xs">{fruit}</Select>)
    expect(html.startsWith('<button')).toBe(true)
    expect(html).toContain('flex-1')
    expect(html).toContain('bg-secondary')
    expect(html).not.toContain('border-input')
  })

  it('gets the field look when it brings no classes', () => {
    expect(renderToStaticMarkup(<Select value="a" onChange={() => {}}>{fruit}</Select>)).toContain('border-input')
  })

  it('says "Select…" when the value matches no option', () => {
    expect(renderToStaticMarkup(<Select value="gone" onChange={() => {}}>{fruit}</Select>)).toContain('Select…')
  })

  it('uncontrolled in a form: starts at the default and carries the name in a hidden native select', () => {
    const html = renderToStaticMarkup(<Select name="kind" defaultValue="b" required>{fruit}</Select>)
    expect(html).toMatch(/truncate">Banana</)
    expect(html).toMatch(/<select aria-hidden="true" tabindex="-1" class="sr-only" name="kind" required=""/)
    expect(html).toMatch(/<option value="b" selected="">Banana<\/option>/)
  })

  it('uncontrolled with no default: the first option that can be picked, as a native select', () => {
    const html = renderToStaticMarkup(
      <Select name="kind">
        <option value="x" disabled>Not this</option>
        {fruit}
      </Select>,
    )
    expect(html).toMatch(/truncate">Apple</)
  })

  it('sizes the box by the widest option in block layout, so a table column keeps the label', () => {
    // In Chrome a grid track, or overflow-hidden lines, made the hidden lines count
    // as 0 wide: the Tasks table's status box shrank to just its arrow.
    const html = renderToStaticMarkup(<Select value="a" onChange={() => {}}>{fruit}</Select>)
    expect(html).toContain('<span aria-hidden="true" class="invisible block h-0 overflow-clip whitespace-nowrap">Banana</span>')
    expect(html).not.toMatch(/class="[^"]*\bgrid\b/)
    expect(html).not.toMatch(/h-0 overflow-hidden/)
  })

  it('can be disabled', () => {
    expect(renderToStaticMarkup(<Select value="a" onChange={() => {}} disabled>{fruit}</Select>)).toMatch(/<button[^>]* disabled=""/)
  })
})

describe('AppSelect', () => {
  it('keeps its wrapper and field look, with the page’s classes winning', () => {
    const html = renderToStaticMarkup(
      <AppSelect value="a" onChange={() => {}} wrapperClassName="w-40" className="h-8 text-xs">{fruit}</AppSelect>,
    )
    expect(html.startsWith('<div class="relative w-40">')).toBe(true)
    expect(html).toContain('border-input')
    expect(html).toContain('h-8')
    expect(html).not.toContain('h-9')
  })
})

describe('field look', () => {
  it('shows keyboard focus as clearly as a text field does', () => {
    expect(FIELD_LOOK).toContain('focus-visible:border-primary/60')
    expect(FIELD_LOOK).toContain('focus-visible:ring-primary/40')
  })
})
