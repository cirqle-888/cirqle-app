import { readFileSync } from 'fs'
import { join } from 'path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ToastContainer } from './toast'

describe('ToastContainer', () => {
  it('keeps the live region mounted when empty, and click-through', () => {
    const html = renderToStaticMarkup(<ToastContainer toasts={[]} onDismiss={() => {}} />)
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain('pointer-events-none')
  })

  it('announces an error at once and names the dismiss button', () => {
    const html = renderToStaticMarkup(
      <ToastContainer toasts={[{ id: '1', type: 'error', title: 'Could not save', body: 'Check the amount.' }]} onDismiss={() => {}} />,
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('aria-label="Dismiss"')
    expect(html).toContain('Could not save')
  })

  it('does not interrupt for a success', () => {
    const html = renderToStaticMarkup(
      <ToastContainer toasts={[{ id: '2', type: 'success', title: 'Saved' }]} onDismiss={() => {}} />,
    )
    expect(html).not.toContain('role="alert"')
  })

  it('leaves an error on screen twice as long as a success', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/ui/toast.tsx'), 'utf8')
    expect(src).toContain("duration ?? (type === 'error' ? 6000 : 3000)")
  })
})
