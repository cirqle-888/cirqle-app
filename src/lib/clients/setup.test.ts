import { describe, expect, it } from 'vitest'
import {
  cleanUrl, colorsFromText, colorsToText, describeLink, EMPTY_PROFILE, MAX_ASSET_BYTES, normalizeProfile,
  setupProgress, storageName, suggestionCount, suggestionFromAi, uploadProblem,
} from './setup'

describe('cleanUrl', () => {
  it('adds https to a bare address and keeps a full one', () => {
    expect(cleanUrl('example.com')).toBe('https://example.com/')
    expect(cleanUrl(' https://example.com/a?b=1 ')).toBe('https://example.com/a?b=1')
  })
  it('refuses anything that is not a web address', () => {
    expect(cleanUrl('javascript:alert(1)')).toBe('')
    expect(cleanUrl('just some words')).toBe('')
    expect(cleanUrl('ftp://example.com')).toBe('')
    expect(cleanUrl(42)).toBe('')
  })
})

describe('normalizeProfile', () => {
  it('returns a whole, empty profile for nothing at all', () => {
    expect(normalizeProfile(null)).toEqual(EMPTY_PROFILE)
    expect(normalizeProfile('nonsense')).toEqual(EMPTY_PROFILE)
  })

  it('keeps known keys, trims them, and drops everything else', () => {
    const p = normalizeProfile({
      legalName: '  Sea Star Foods LLP  ', website: 'seastar.example', isAdmin: true,
      agreement: { startDate: '2026-12-01', endDate: '01/12/2027', renewal: 'weekly', scope: ' 12 posts a month ' },
      contacts: [{ name: ' Owner ', role: 'Owner', phone: '98', email: '', approves: true }, { name: '', phone: '', email: '' }, 'junk'],
      competitors: [{ name: 'Rival', link: 'instagram.com/rival', note: '' }, {}],
    })
    expect(p.legalName).toBe('Sea Star Foods LLP')
    expect(p.website).toBe('https://seastar.example/')
    expect(p).not.toHaveProperty('isAdmin')
    // A date that is not a date, and a renewal that is not offered, are dropped rather than stored.
    expect(p.agreement).toMatchObject({ startDate: '2026-12-01', endDate: '', renewal: '', scope: '12 posts a month' })
    expect(p.contacts).toEqual([{ name: 'Owner', role: 'Owner', phone: '98', email: '', approves: true }])
    expect(p.competitors).toEqual([{ name: 'Rival', link: 'https://instagram.com/rival', note: '' }])
  })

  it('caps how much it will hold', () => {
    const p = normalizeProfile({ notes: 'x'.repeat(9000), contacts: Array.from({ length: 50 }, (_, i) => ({ name: `P${i}` })) })
    expect(p.notes).toHaveLength(4000)
    expect(p.contacts).toHaveLength(20)
  })

  it('is stable: normalising twice changes nothing', () => {
    const once = normalizeProfile({ website: 'a.example', contacts: [{ name: 'A' }], audience: { age: '25-40' } })
    expect(normalizeProfile(once)).toEqual(once)
  })
})

describe('colours', () => {
  it('reads names and hex codes out of the Client Card line', () => {
    expect(colorsFromText('Deep red #B91C1C, gold #f5b301 and #fff')).toEqual([
      { hex: '#B91C1C', name: 'Deep red' }, { hex: '#F5B301', name: 'gold' }, { hex: '#FFFFFF', name: '' },
    ])
  })
  it('lists a colour once', () => {
    expect(colorsFromText('#000000 black, #000')).toHaveLength(1)
  })
  it('writes the line back, and survives the round trip', () => {
    const line = colorsToText([{ hex: '#b91c1c', name: 'Deep red' }, { hex: '#F5B301', name: '' }, { hex: 'red', name: 'bad' }])
    expect(line).toBe('Deep red #B91C1C, #F5B301')
    expect(colorsFromText(line)).toEqual([{ hex: '#B91C1C', name: 'Deep red' }, { hex: '#F5B301', name: '' }])
  })
  it('finds nothing in text with no codes', () => {
    expect(colorsFromText('red and gold')).toEqual([])
    expect(colorsFromText(null)).toEqual([])
  })
})

describe('describeLink', () => {
  it('knows a Drive folder from a Drive file', () => {
    expect(describeLink('https://drive.google.com/drive/folders/abc123')).toMatchObject({ provider: 'Google Drive', isFolder: true, title: 'Google Drive folder' })
    expect(describeLink('drive.google.com/file/d/abc123/view')).toMatchObject({ provider: 'Google Drive', isFolder: false })
  })
  it('names the common places and uses a file name when the address ends in one', () => {
    expect(describeLink('https://docs.google.com/spreadsheets/d/x/edit')?.provider).toBe('Google Sheets')
    expect(describeLink('https://www.figma.com/file/x')?.provider).toBe('Figma')
    expect(describeLink('https://cdn.example.com/brand/logo%20final.svg')?.title).toBe('logo final.svg')
    expect(describeLink('https://example.com/brand')).toMatchObject({ provider: 'example.com', title: 'example.com link' })
  })
  it('returns null for something that is not an address', () => {
    expect(describeLink('see the folder I sent')).toBeNull()
    expect(describeLink('javascript:alert(1)')).toBeNull()
  })
})

describe('uploads', () => {
  it('takes design files, including SVG', () => {
    for (const name of ['logo.svg', 'logo.ai', 'guide.pdf', 'shop.jpg', 'font.otf', 'reel.mp4', 'pack.zip']) {
      expect(uploadProblem({ name, size: 1000 })).toBeNull()
    }
  })
  it('refuses what a computer or a browser would run, an empty file, and one that is too big', () => {
    expect(uploadProblem({ name: 'setup.exe', size: 10 })).toMatch(/cannot be stored/)
    expect(uploadProblem({ name: 'page.html', size: 10 })).toMatch(/cannot be stored/)
    expect(uploadProblem({ name: 'logo.svg', size: 0 })).toMatch(/empty/)
    expect(uploadProblem({ name: 'shoot.mp4', size: MAX_ASSET_BYTES + 1 })).toMatch(/larger than 25 MB/)
    expect(uploadProblem({ name: 'README', size: 10 })).toMatch(/no file type/)
  })
  it('makes a name storage cannot misread', () => {
    expect(storageName('../../Logo (final) v2.SVG')).toBe('.._.._Logo _final_ v2.svg')
    expect(storageName('  .pdf')).toBe('file.pdf')
  })
})

describe('setupProgress', () => {
  it('is nothing for a client with only a name', () => {
    const { percent, steps } = setupProgress({ client: { name: 'Sea Star' }, card: null, profile: EMPTY_PROFILE, assets: [] })
    expect(steps.find(s => s.key === 'business')).toMatchObject({ done: 1, total: 4 })
    expect(percent).toBeLessThan(10)
  })
  it('reaches 100 when every section has what it asks for', () => {
    const profile = normalizeProfile({
      website: 'a.example', agreement: { startDate: '2026-12-01', scope: 'Posts' },
      contacts: [{ name: 'Owner', approves: true }], competitors: [{ name: 'Rival' }],
    })
    const { percent, steps } = setupProgress({
      client: { name: 'A', phone: '1', address: 'Kochi', drive_folder_link: 'https://drive.google.com/drive/folders/x' },
      card: { logo: 'https://x/logo.png', colors: '#000000', look: 'Clean', business: 'Bakery', audience: 'Families', history: 'Has a feed' },
      profile, assets: [{ kind: 'agreement' }, { kind: 'logo' }, { kind: 'reference' }],
    })
    expect(steps.every(s => s.done === s.total)).toBe(true)
    expect(percent).toBe(100)
  })
})

describe('suggestionFromAi', () => {
  it('keeps what the form has a place for and nothing else', () => {
    const s = suggestionFromAi({
      name: 'Sea Star', gstin: '32abcde1234f1z5', website: 'seastar.example', role: 'admin',
      colors: [{ hex: '#b91c1c', name: 'red' }, { hex: 'blue' }],
      links: ['instagram.com/seastar', 'not a link'],
      contacts: [{ name: 'Owner', phone: '98' }],
      competitors: [{ name: 'Rival', link: 'rival.example' }],
      agreement: { start_date: '2026-12-01', end_date: 'next year', scope: '12 posts' },
      past_work: 'Has printed flyers',
    })
    expect(s.client).toEqual({ name: 'Sea Star', gstin: '32ABCDE1234F1Z5' })
    expect(s.card).toMatchObject({ colors: 'red #B91C1C', links: 'https://instagram.com/seastar', competitors: 'Rival', history: 'Has printed flyers' })
    expect(s.profile.website).toBe('https://seastar.example/')
    expect(s.profile.agreement).toEqual({ startDate: '2026-12-01', scope: '12 posts' })
    expect(s.profile.contacts).toHaveLength(1)
    expect(suggestionCount(s)).toBe(2 + 4 + 3 + 2)
  })
  it('is empty for an empty or broken answer', () => {
    expect(suggestionCount(suggestionFromAi({}))).toBe(0)
    expect(suggestionCount(suggestionFromAi('sorry, I cannot'))).toBe(0)
  })
})
