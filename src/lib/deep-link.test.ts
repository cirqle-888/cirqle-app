import { describe, expect, it } from 'vitest'
import { routeForDeepLink } from './deep-link'

describe('routeForDeepLink', () => {
  it('opens a shared web link to the app at the same page', () => {
    expect(routeForDeepLink('https://app.cirqle.work/dashboard/chat?c=abc')).toBe('/dashboard/chat?c=abc')
    expect(routeForDeepLink('https://app.cirqle.work/dashboard/tasks?task=1#x')).toBe('/dashboard/tasks?task=1#x')
  })

  it('ignores other sites, other pages and plain http', () => {
    expect(routeForDeepLink('https://evil.example.com/dashboard/chat?c=abc')).toBeNull()
    expect(routeForDeepLink('https://app.cirqle.work.evil.com/dashboard')).toBeNull()
    expect(routeForDeepLink('https://app.cirqle.work/login')).toBeNull()
    expect(routeForDeepLink('http://app.cirqle.work/dashboard')).toBeNull()
  })

  it('still reads cirqle:// links', () => {
    expect(routeForDeepLink('cirqle://tasks/123')).toBe('/dashboard/tasks?task=123')
    expect(routeForDeepLink('cirqle://invoices/inv-1')).toBe('/dashboard/invoices?id=inv-1')
    expect(routeForDeepLink('cirqle://quotations/q-1')).toBe('/dashboard/quotations/q-1')
    expect(routeForDeepLink('cirqle://payroll/2026-11')).toBe('/dashboard/payroll')
    expect(routeForDeepLink('cirqle://chat')).toBe('/dashboard/chat')
    expect(routeForDeepLink('cirqle://open?path=/dashboard/chat')).toBe('/dashboard/chat')
    expect(routeForDeepLink('cirqle://open?path=//evil.com')).toBeNull()
  })
})
