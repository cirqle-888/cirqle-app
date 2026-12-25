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
})
