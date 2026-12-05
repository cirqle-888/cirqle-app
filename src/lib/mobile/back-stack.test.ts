import { afterEach, describe, expect, it } from 'vitest'
import { closeTopLayer, onBack, openLayers } from './back-stack'

afterEach(() => { while (closeTopLayer()) { /* empty the stack between tests */ } })

describe('back stack', () => {
  it('has nothing to close when nothing is open', () => {
    expect(closeTopLayer()).toBe(false)
  })
  it('closes what was opened last, first', () => {
    const closed: string[] = []
    onBack(() => closed.push('sheet'))
    onBack(() => closed.push('picture'))
    expect(closeTopLayer()).toBe(true)
    expect(closed).toEqual(['picture'])
    expect(closeTopLayer()).toBe(true)
    expect(closed).toEqual(['picture', 'sheet'])
    expect(closeTopLayer()).toBe(false)
  })
  it('forgets a layer that closed by itself', () => {
    const closed: string[] = []
    onBack(() => closed.push('sheet'))
    const remove = onBack(() => closed.push('menu'))
    remove()
    expect(openLayers()).toBe(1)
    closeTopLayer()
    expect(closed).toEqual(['sheet'])
  })
  it('never lets one layer trap Back', () => {
    onBack(() => { throw new Error('refuses to close') })
    expect(closeTopLayer()).toBe(true)
    expect(closeTopLayer()).toBe(false)
  })
})
