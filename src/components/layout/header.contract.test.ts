import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

const SRC = readFileSync(join(process.cwd(), 'src/components/layout/header.tsx'), 'utf8')

describe('header', () => {
  it('never gives one element two dark-mode text colours (the later class name wins, not the intended one)', () => {
    expect(SRC).not.toMatch(/dark:text-[a-z]+-\d+ dark:text-[a-z]+-\d+/)
  })

  it('names the icon-only home link and says whether the account menu is open', () => {
    expect(SRC).toContain('aria-label="Home"')
    expect(SRC).toContain('aria-expanded={profileOpen}')
  })
})
