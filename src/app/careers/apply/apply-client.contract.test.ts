import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * The job application form is opened by people outside Cirqle, on their own
 * phone, in whichever theme it is set to. Measured in a browser on the light
 * page, the reference number an applicant is told to keep was 2.54:1 and the
 * faded captions 3.48:1 (4.5:1 is the line). The pale violet now has a dark
 * shade beside it for light mode, and the captions use the theme's own muted
 * colour instead of a faded one: nothing below the line in either theme.
 */
const SRC = readFileSync(join(process.cwd(), 'src/app/careers/apply/apply-client.tsx'), 'utf8')

describe('job application form in light mode', () => {
  it('uses a pale text shade only for the dark theme', () => {
    const paleInLightMode = [...SRC.matchAll(/(?<![\w:-])((?:hover:)?text-[a-z]+-(?:100|200|300|400)(?:\/\d+)?)/g)]
      .map(match => match[1])
    expect(paleInLightMode).toEqual([])
  })

  it('shows the reference number in a shade that reads in both themes', () => {
    expect(SRC).toContain('text-violet-700 dark:text-violet-400')
  })

  it('does not fade a caption (a placeholder hint may stay faint)', () => {
    const faded = [...SRC.matchAll(/(?<![\w:-])text-muted-foreground\/\d+/g)].map(match => match[0])
    expect(faded).toEqual([])
  })
})
