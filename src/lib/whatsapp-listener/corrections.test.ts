import { describe, expect, it } from 'vitest'
import { changeCounts, changeKind, changeMark, contributionHint } from './corrections'

describe('client corrections', () => {
  it('names the changes Al Nahda asked for on 15 Dec', () => {
    expect(changeKind('4.99')).toBe('price')
    expect(changeKind('11.99')).toBe('price')
    expect(changeKind('Photo change')).toBe('photo')
    expect(changeKind('Remove')).toBe('remove')
    expect(changeKind('1pc / customer')).toBe('limit')
    expect(changeKind('Minimum parches aed 50dhr supermarket items')).toBe('limit')
    expect(changeKind('2days')).toBe('days')
    expect(changeKind('Fresh chicken kg 10.99  2days thu Fri')).toBe('days')
    expect(changeKind('Date 17 to 20')).toBe('date')
    expect(changeKind('No cleaning')).toBeNull()
    expect(changeKind('')).toBeNull()
  })

  it('counts the checklist and suggests the contributions', () => {
    const lines = [
      `- 8:49 pm ${changeMark('price')} photo, it reads: 4.99`,
      `- 8:50 pm ${changeMark('price')} photo, it reads: 7.99`,
      `- 8:52 pm ${changeMark('photo')} photo, it reads: Photo change`,
      `- 9:00 pm ${changeMark('limit')} 1pc / customer`,
      `- 9:01 pm ${changeMark('days')} 2days`,
      '- 9:05 pm No cleaning',
    ]
    expect(changeCounts(lines)).toEqual({ price: 2, photo: 1, limit: 1, days: 1 })
    expect(contributionHint(changeCounts(lines))).toBe('Suggested contributions (check, then enter on the task): Price Updating 2 · Photo Updating 1 · Limit Updating 2.')
    expect(contributionHint({})).toBe('')
  })
})
