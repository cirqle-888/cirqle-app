import { describe, expect, it } from 'vitest'
import { leavingHref } from './leave-guard'

const here = { origin: 'https://app.example.test', pathname: '/dashboard/invoices' }
const at = (href: string, more: Partial<Parameters<typeof leavingHref>[0]> = {}) => leavingHref({ href, ...more }, here)

describe('leaving a started form by a link', () => {
  it('asks for a link to another page of the app', () => {
    expect(at('https://app.example.test/dashboard/cashbook')).toBe('/dashboard/cashbook')
    expect(at('https://app.example.test/dashboard/invoices/follow-ups')).toBe('/dashboard/invoices/follow-ups')
  })

  it('keeps the query and the hash of where the link goes', () => {
    expect(at('https://app.example.test/dashboard/cashbook?focus=e-1#row')).toBe('/dashboard/cashbook?focus=e-1#row')
  })

  it('resolves a relative address against the app', () => {
    expect(at('/dashboard/tasks')).toBe('/dashboard/tasks')
  })

  it('does not ask for the same page with other filters', () => {
    expect(at('https://app.example.test/dashboard/invoices?status=overdue')).toBeNull()
    expect(at('https://app.example.test/dashboard/invoices/')).toBeNull()
    expect(at('https://app.example.test/dashboard/invoices#top')).toBeNull()
  })

  it('does not ask when the form stays open behind a new tab or window', () => {
    expect(at('https://app.example.test/dashboard/cashbook', { target: '_blank' })).toBeNull()
    expect(at('https://app.example.test/dashboard/cashbook', { metaKey: true })).toBeNull()
    expect(at('https://app.example.test/dashboard/cashbook', { ctrlKey: true })).toBeNull()
    expect(at('https://app.example.test/dashboard/cashbook', { shiftKey: true })).toBeNull()
    expect(at('https://app.example.test/dashboard/cashbook', { button: 1 })).toBeNull()
  })

  it('treats target _self as this tab', () => {
    expect(at('https://app.example.test/dashboard/cashbook', { target: '_self' })).toBe('/dashboard/cashbook')
  })

  it('does not ask for a download', () => {
    expect(at('https://app.example.test/api/invoices/export', { download: true })).toBeNull()
  })

  it('leaves another site to the browser', () => {
    expect(at('https://wa.me/910000000000?text=hello')).toBeNull()
    expect(at('mailto:someone@example.test')).toBeNull()
    expect(at('tel:+910000000000')).toBeNull()
  })

  it('does not ask for an address it cannot read', () => {
    expect(at('http://[')).toBeNull()
  })
})
