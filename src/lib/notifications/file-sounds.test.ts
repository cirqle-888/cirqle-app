import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, statSync } from 'fs'
import path from 'path'
import { DEFAULT_SOUND, FILE_SOUNDS, SOUND_OPTIONS, fileSoundUrl } from './chime'

/**
 * The recorded sounds in the picker are files in public/sounds/cirqle. A name
 * offered without its file plays the fallback chime, which looks like the
 * picker being broken; a file without a name is dead weight in every deploy.
 */
describe('recorded notification sounds', () => {
  const dir = path.join(process.cwd(), 'public/sounds/cirqle')

  it('every sound offered has its file, and it is a real, small MP3', () => {
    for (const name of FILE_SOUNDS) {
      const file = path.join(process.cwd(), 'public', fileSoundUrl(name))
      expect(existsSync(file), name).toBe(true)
      const size = statSync(file).size
      expect(size, name).toBeGreaterThan(4_000)
      expect(size, name).toBeLessThan(80_000)
    }
  })

  it('every file shipped is offered', () => {
    expect(readdirSync(dir).sort()).toEqual(FILE_SOUNDS.map(n => `${n}.mp3`).sort())
  })

  it('each one is in the picker, once', () => {
    for (const name of FILE_SOUNDS) expect(SOUND_OPTIONS.filter(o => o.value === name), name).toHaveLength(1)
  })

  it('the default is one of the sounds in the picker', () => {
    expect(SOUND_OPTIONS.some(o => o.value === DEFAULT_SOUND)).toBe(true)
  })
})
