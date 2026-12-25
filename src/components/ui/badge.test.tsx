import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Badge } from './badge'
import { BatchActionBar } from './batch-action-bar'

describe('tinted labels', () => {
  it('a badge is dark text in light mode and keeps the bright shade for dark mode', () => {
    const html = renderToStaticMarkup(<Badge variant="warning">Pending</Badge>)
    expect(html).toContain('text-yellow-800')
    expect(html).toContain('dark:text-yellow-400')
  })

  it('the bulk bar clears the phone tab bar, names its close button and is readable in light mode', () => {
    const html = renderToStaticMarkup(
      <BatchActionBar count={2} onClear={() => {}}
        actions={[{ key: 'done', label: 'Mark done', icon: null, tint: 'emerald', onClick: () => {} }]} />,
    )
    expect(html).toContain('--bottom-nav-h')
    expect(html).toContain('aria-label="Clear selection"')
    expect(html).toContain('text-emerald-700')
    expect(html).toContain('dark:text-emerald-400')
  })

  it('the bulk bar takes the width it needs, up to 95% of the screen', () => {
    // Measured in a browser at 390px wide: pinned at left-1/2 with no width the
    // bar was 195px (half the screen) and three actions stacked into a column
    // 164px tall. With w-max it is 371px wide and two rows.
    const html = renderToStaticMarkup(
      <BatchActionBar count={3} onClear={() => {}}
        actions={[{ key: 'done', label: 'Mark done', icon: null, tint: 'emerald', onClick: () => {} }]} />,
    )
    expect(html).toMatch(/class="fixed [^"]*left-1\/2[^"]*\bw-max\b/)
    expect(html).toContain('max-w-[95vw]')
  })

  it('the bulk bar shows nothing when no row is selected', () => {
    expect(renderToStaticMarkup(<BatchActionBar count={0} onClear={() => {}} actions={[]} />)).toBe('')
  })
})
