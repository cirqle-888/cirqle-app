import { describe, it, expect } from 'vitest'
import { offerPageCount, quantityToReplace } from './task-pages'

describe('offerPageCount', () => {
  it('is the highest page a product is on', () => {
    expect(offerPageCount([{ page: 1 }, { page: 5 }, { page: 3 }])).toBe(5)
  })
  it('counts a product with no page as page 1', () => {
    expect(offerPageCount([{ page: null }, {}, { page: 0 }])).toBe(1)
    expect(offerPageCount([{ page: null }, { page: 2 }])).toBe(2)
  })
  it('is 1 for an empty list, never 0: a flyer has a page', () => {
    expect(offerPageCount([])).toBe(1)
  })
})

describe('quantityToReplace', () => {
  it('a task still at 1 takes the page count, on the first save or a later one', () => {
    expect(quantityToReplace({ quantity: 1, pagesBefore: 1, pagesNow: 5 })).toBe(1)
    // Saved before this existed: five pages all along, the task never told.
    expect(quantityToReplace({ quantity: 1, pagesBefore: 5, pagesNow: 5 })).toBe(1)
    expect(quantityToReplace({ quantity: null, pagesBefore: 1, pagesNow: 3 })).toBe(1)
  })
  it('follows the offer up and down while the task holds what the last save left', () => {
    expect(quantityToReplace({ quantity: 5, pagesBefore: 5, pagesNow: 6 })).toBe(5)
    expect(quantityToReplace({ quantity: 5, pagesBefore: 5, pagesNow: 4 })).toBe(5)
  })
  it('leaves a number a person typed', () => {
    // Seven pages on the flyer, five of them on the list: someone typed 7.
    expect(quantityToReplace({ quantity: 7, pagesBefore: 5, pagesNow: 5 })).toBeNull()
    expect(quantityToReplace({ quantity: 7, pagesBefore: 5, pagesNow: 6 })).toBeNull()
  })
  it('has nothing to do when the task already says it', () => {
    expect(quantityToReplace({ quantity: 5, pagesBefore: 5, pagesNow: 5 })).toBeNull()
    expect(quantityToReplace({ quantity: 1, pagesBefore: 1, pagesNow: 1 })).toBeNull()
  })
})
