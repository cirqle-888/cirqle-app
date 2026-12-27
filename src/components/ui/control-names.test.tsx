/**
 * Small shared controls must say what they are: a button that is only an icon
 * reads as "button" to a screen reader, and a field whose placeholder goes
 * away has no name left. (Escape, focus and the date panel on a phone were
 * checked in Chromium; a server render cannot show those.)
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DateFilter } from './date-filter'
import { FilterDropdown } from './filter-dropdown'
import InfoTip from './info-tip'
import TagPicker from './tag-picker'

describe('DateFilter', () => {
  it('says it opens a panel, and that the panel is closed', () => {
    const html = renderToStaticMarkup(<DateFilter value={null} onChange={() => {}} />)
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('Clear date filter')
  })

  it('an active filter carries a named clear control with a 24px target', () => {
    const html = renderToStaticMarkup(<DateFilter compact value={{ type: 'today' }} onChange={() => {}} />)
    const clear = html.match(/<span role="button"[^>]*>/)?.[0] ?? ''
    expect(clear).toContain('aria-label="Clear date filter"')
    expect(clear).toContain('tabindex="0"')
    // 12px cross + 6px of padding on every side, pulled back by the same margin so the button keeps its size.
    expect(clear).toContain('p-1.5')
    expect(clear).toContain('-m-1.5')
  })
})

describe('FilterDropdown', () => {
  it('says whether its list is open', () => {
    const html = renderToStaticMarkup(<FilterDropdown options={[{ value: 'a', label: 'Design' }]} value="" onChange={() => {}} placeholder="Service" />)
    expect(html).toContain('aria-expanded="false"')
  })

  it('an active filter keeps its named clear control', () => {
    const html = renderToStaticMarkup(<FilterDropdown options={[{ value: 'a', label: 'Design' }]} value="a" onChange={() => {}} placeholder="Service" />)
    expect(html).toContain('aria-label="Clear filter"')
    expect(html).toMatch(/>Design</)
  })
})

describe('TagPicker', () => {
  it('names each remove button after its tag', () => {
    const html = renderToStaticMarkup(<TagPicker availableTags={['urgent', 'retainer']} value={['urgent', 'retainer']} onChange={() => {}} />)
    expect(html).toContain('aria-label="Remove urgent"')
    expect(html).toContain('aria-label="Remove retainer"')
  })

  it('keeps a name on the input when the placeholder is gone', () => {
    const chosen = renderToStaticMarkup(<TagPicker availableTags={[]} value={['urgent']} onChange={() => {}} placeholder="Add skill…" />)
    expect(chosen).toContain('placeholder=""')
    expect(chosen).toContain('aria-label="Add skill…"')
    const empty = renderToStaticMarkup(<TagPicker availableTags={[]} value={[]} onChange={() => {}} />)
    expect(empty).toContain('placeholder="Add tag…"')
    expect(empty).toContain('aria-label="Add tag…"')
  })
})

describe('InfoTip', () => {
  it('reads its text to a screen reader, and stays out of the Tab order', () => {
    const html = renderToStaticMarkup(<InfoTip text="Shown on the invoice" />)
    expect(html).toContain('aria-label="Info: Shown on the invoice"')
    expect(html).toContain('tabindex="-1"')
  })
})
