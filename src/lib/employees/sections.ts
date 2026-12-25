/**
 * Section-specific edits for one employee. Each section writes only its own
 * columns, so changing a phone can never touch pay, designation, login,
 * avatar or assignments.
 *
 * A patch carries ONLY the fields the editor changed: an absent key means
 * "leave as is", `null` means "clear it". Unknown keys are refused, not
 * dropped, so a stale or tampered form cannot write a column by accident.
 */
import { buildPhone, splitPhone } from './phone'
import { round2 } from '@/lib/calculations/currency'

export type Section = 'contact' | 'personal' | 'work' | 'role' | 'pay'

export const SECTION_FIELDS: Record<Section, readonly string[]> = {
  contact: ['phone', 'email'],
  personal: ['date_of_birth', 'emergency_contact_name', 'emergency_contact_phone'],
  work: ['joined_date'],
  role: ['designation_id'],
  pay: ['salary_type', 'base_salary', 'hourly_rate', 'salary_day'],
}

/** Sections that need an admin, matching PRIVILEGE_ESCALATING_FIELDS. */
export const ADMIN_SECTIONS: ReadonlySet<Section> = new Set<Section>(['role', 'pay'])

export const KNOWN_SALARY_TYPES = ['fixed', 'commission_only', 'fixed_plus_commission'] as const

export const SALARY_TYPE_LABEL: Record<string, string> = {
  fixed: 'Fixed monthly',
  commission_only: 'Commission only',
  fixed_plus_commission: 'Fixed + commission',
}

export type SectionCheck = { ok: true; patch: Record<string, string | number | null> } | { ok: false; error: string; field?: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID = /^[0-9a-f-]{36}$/i

function phoneValue(field: string, label: string, raw: unknown): { ok: true; value: string | null } | { ok: false; error: string; field: string } {
  if (raw === null || (typeof raw === 'string' && !raw.trim())) return { ok: true, value: null }
  if (typeof raw !== 'string') return { ok: false, error: `${label} is not valid.`, field }
  const { country, national } = splitPhone(raw)
  if (!country) return { ok: false, error: `${label}: choose the country code.`, field }
  const b = buildPhone(country.code, national)
  return b.ok ? { ok: true, value: b.value } : { ok: false, error: b.error, field }
}

function money(raw: unknown, label: string, field: string): { ok: true; value: number | null } | { ok: false; error: string; field: string } {
  if (raw === null || raw === '') return { ok: true, value: null }
  const n = typeof raw === 'number' ? raw : Number(raw)
  // Zero is a real value (commission-only), so only negatives and junk are refused.
  if (!Number.isFinite(n) || n < 0) return { ok: false, error: `${label} must be zero or more.`, field }
  return { ok: true, value: round2(n) }
}

export function checkSectionPatch(
  section: Section,
  patch: Record<string, unknown>,
  ctx: { hasAccount: boolean; currentSalaryType?: string | null; salaryDaySupported?: boolean },
): SectionCheck {
  const allowed = SECTION_FIELDS[section]
  if (!allowed) return { ok: false, error: 'Unknown section.' }
  const keys = Object.keys(patch ?? {})
  if (!keys.length) return { ok: false, error: 'Nothing changed.' }
  const out: Record<string, string | number | null> = {}
  for (const k of keys) {
    if (!allowed.includes(k)) return { ok: false, error: 'That detail cannot be changed in this section.', field: k }
    const v = patch[k]
    switch (k) {
      case 'phone': case 'emergency_contact_phone': {
        const r = phoneValue(k, k === 'phone' ? 'Phone' : 'Emergency phone', v)
        if (!r.ok) return r
        out[k] = r.value; break
      }
      case 'email': {
        // After registration this is the sign-in identity, which needs a verified change.
        if (ctx.hasAccount) return { ok: false, error: 'This person signs in with this email. Changing it needs a verified sign-in change, which is not available here yet.', field: k }
        const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
        if (!EMAIL.test(s)) return { ok: false, error: 'Enter a valid email.', field: k }
        out[k] = s; break
      }
      case 'date_of_birth': case 'joined_date': {
        if (v === null || v === '') { out[k] = null; break }
        if (typeof v !== 'string' || !DATE.test(v)) return { ok: false, error: 'Use a full date.', field: k }
        out[k] = v; break
      }
      case 'emergency_contact_name': {
        const s = typeof v === 'string' ? v.trim() : v === null ? '' : null
        if (s === null || s.length > 120) return { ok: false, error: 'Emergency contact name is not valid.', field: k }
        out[k] = s || null; break
      }
      case 'designation_id': {
        if (v !== null && (typeof v !== 'string' || !UUID.test(v))) return { ok: false, error: 'Choose a designation.', field: k }
        out[k] = v as string | null; break
      }
      case 'salary_type': {
        if (typeof v !== 'string' || !v) return { ok: false, error: 'Choose a pay arrangement.', field: k }
        // An unfamiliar stored value may be kept as it is, never converted silently.
        if (!(KNOWN_SALARY_TYPES as readonly string[]).includes(v) && v !== ctx.currentSalaryType) {
          return { ok: false, error: 'Choose a pay arrangement.', field: k }
        }
        out[k] = v; break
      }
      case 'base_salary': case 'hourly_rate': {
        const r = money(v, k === 'base_salary' ? 'Base salary' : 'Hourly rate', k)
        if (!r.ok) return r
        out[k] = r.value; break
      }
      case 'salary_day': {
        if (!ctx.salaryDaySupported) return { ok: false, error: 'Pay day cannot be saved until the pay-day database update is applied.', field: k }
        const n = Number(v)
        if (!Number.isInteger(n) || n < 1 || n > 31) return { ok: false, error: 'Pay day is a day of the month, 1 to 31.', field: k }
        out[k] = n; break
      }
    }
  }
  return { ok: true, patch: out }
}
