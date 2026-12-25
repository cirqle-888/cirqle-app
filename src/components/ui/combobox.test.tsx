/**
 * The searchable picker (client, service, employee and so on). What a browser
 * does with it (arrow keys, Enter, Tab, inside a dialog) was checked in
 * Chromium; here: where the keyboard lands, and the closed field as the
 * server renders it.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import Combobox, { moveActive } from './combobox'

const options = [
  { id: 'a', label: 'Corner Shop', sub: 'CQID900' },
  { id: 'b', label: 'Hill Bakery' },
]

describe('moveActive: where the keyboard lands in the list', () => {
  it('Arrow Down from no row goes to the first, then one row at a time', () => {
    expect(moveActive(-1, 'ArrowDown', 4)).toBe(0)
    expect(moveActive(0, 'ArrowDown', 4)).toBe(1)
    expect(moveActive(2, 'ArrowDown', 4)).toBe(3)
  })

  it('stops at the last row and at the first', () => {
    expect(moveActive(3, 'ArrowDown', 4)).toBe(3)
    expect(moveActive(0, 'ArrowUp', 4)).toBe(0)
    expect(moveActive(3, 'PageDown', 4)).toBe(3)
    expect(moveActive(0, 'PageUp', 4)).toBe(0)
  })

  it('Arrow Up from no row goes to the first row, not past it', () => {
    expect(moveActive(-1, 'ArrowUp', 4)).toBe(0)
  })

  it('Page Up and Page Down move eight rows', () => {
    expect(moveActive(2, 'PageDown', 30)).toBe(10)
    expect(moveActive(12, 'PageUp', 30)).toBe(4)
    expect(moveActive(-1, 'PageDown', 30)).toBe(7)
    expect(moveActive(25, 'PageDown', 30)).toBe(29)
    expect(moveActive(3, 'PageUp', 30)).toBe(0)
  })

  it('lands on no row when the list is empty', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp']) {
      expect(moveActive(-1, key, 0)).toBe(-1)
      expect(moveActive(0, key, 0)).toBe(-1)
    }
  })

  it('comes back inside a list that got shorter while it was open', () => {
    expect(moveActive(9, 'ArrowDown', 3)).toBe(2)
    expect(moveActive(9, 'ArrowUp', 3)).toBe(2)
  })

  it('leaves the row alone for any other key', () => {
    for (const key of ['Enter', 'Tab', 'Escape', 'a', ' ', 'Home', 'End']) expect(moveActive(2, key, 4)).toBe(2)
  })
})

describe('Combobox, closed', () => {
  it('shows the chosen label and says the list is closed', () => {
    const html = renderToStaticMarkup(<Combobox options={options} value="b" onChange={() => {}} placeholder="Client" />)
    expect(html).toContain('aria-expanded="false"')
    expect(html).toMatch(/>Hill Bakery</)
    expect(html).toContain('title="Clear"')
  })

  it('shows the placeholder, and no clear cross, when nothing is chosen', () => {
    const html = renderToStaticMarkup(<Combobox options={options} value="" onChange={() => {}} placeholder="Client" />)
    expect(html).toMatch(/>Client</)
    expect(html).not.toContain('title="Clear"')
  })

  it('renders no list until it is opened', () => {
    const html = renderToStaticMarkup(<Combobox options={options} value="" onChange={() => {}} onAddNew={() => {}} />)
    expect(html).not.toContain('role="listbox"')
    expect(html).not.toContain('Corner Shop')
    expect(html).toMatch(/>Select…</)
  })

  it('a disabled field has no clear cross', () => {
    const html = renderToStaticMarkup(<Combobox options={options} value="a" onChange={() => {}} disabled />)
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('title="Clear"')
  })
})
