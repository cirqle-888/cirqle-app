/**
 * Phone numbers for India and the GCC, with an explicit country code.
 *
 * Cirqle works across India and the Gulf, so a bare 10-digit number is not
 * assumed to be Indian: a number is saved only with its country code.
 */

export interface PhoneCountry { code: string; dial: string; label: string; lengths: number[] }

export const PHONE_COUNTRIES: PhoneCountry[] = [
  { code: 'IN', dial: '91',  label: 'India +91',        lengths: [10] },
  { code: 'AE', dial: '971', label: 'UAE +971',         lengths: [8, 9] },
  { code: 'SA', dial: '966', label: 'Saudi Arabia +966', lengths: [8, 9] },
  { code: 'QA', dial: '974', label: 'Qatar +974',       lengths: [8] },
  { code: 'OM', dial: '968', label: 'Oman +968',        lengths: [8] },
  { code: 'KW', dial: '965', label: 'Kuwait +965',      lengths: [8] },
  { code: 'BH', dial: '973', label: 'Bahrain +973',     lengths: [8] },
]

/** Only the digits, with a leading 00 read as +. */
export function phoneDigits(raw: string | null | undefined): string {
  if (!raw) return ''
  const t = raw.trim()
  const digits = t.replace(/\D+/g, '')
  return t.startsWith('00') ? digits.slice(2) : digits
}

/** Split a stored number into country and national part, when it carries a known code. */
export function splitPhone(raw: string | null | undefined): { country: PhoneCountry | null; national: string } {
  const t = (raw ?? '').trim()
  const d = phoneDigits(t)
  const hasCode = t.startsWith('+') || t.startsWith('00')
  if (hasCode) {
    // Longest dial code first, so +971 is not read as +97.
    for (const c of [...PHONE_COUNTRIES].sort((a, b) => b.dial.length - a.dial.length)) {
      if (d.startsWith(c.dial)) return { country: c, national: d.slice(c.dial.length) }
    }
  }
  return { country: null, national: d }
}

export type PhoneCheck = { ok: true; value: string } | { ok: false; error: string }

/**
 * Build the stored form "+<code> <national>" from a chosen country and the
 * typed number. Empty input is a deliberate clear (null), not an error.
 */
export function buildPhone(countryCode: string, nationalRaw: string): PhoneCheck | { ok: true; value: null } {
  const national = phoneDigits(nationalRaw).replace(/^0+/, '')
  if (!national) return { ok: true, value: null }
  const c = PHONE_COUNTRIES.find(x => x.code === countryCode)
  if (!c) return { ok: false, error: 'Choose the country code.' }
  // A pasted number that already starts with the code.
  const n = national.startsWith(c.dial) && national.length > Math.max(...c.lengths) ? national.slice(c.dial.length) : national
  if (!c.lengths.includes(n.length)) {
    return { ok: false, error: `A ${c.label.split(' +')[0]} number has ${c.lengths.join(' or ')} digits after +${c.dial}.` }
  }
  return { ok: true, value: `+${c.dial} ${n}` }
}

/** Does a typed search match this phone? Compares digits, so spacing and +/00 do not matter. */
export function phoneMatches(query: string, stored: string | null | undefined): boolean {
  const q = phoneDigits(query).replace(/^0+/, '')
  if (q.length < 4) return false
  return phoneDigits(stored).includes(q)
}
