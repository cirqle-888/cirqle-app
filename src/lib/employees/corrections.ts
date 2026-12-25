/**
 * Self-service corrections: what an employee may ask to change about their
 * own record, and how a request is checked. Pure, so it is tested directly.
 *
 * A request never edits the record. It stores, per field, the value the
 * employee saw ("from") and the value they want ("to"). On approval the
 * reviewer's write is refused when the record has moved on since ("from" no
 * longer matches), so a stale request cannot overwrite a newer edit.
 */
import { buildPhone, splitPhone } from './phone'

export const CORRECTION_FIELDS = ['phone', 'date_of_birth', 'emergency_contact_name', 'emergency_contact_phone'] as const
export type CorrectionField = typeof CORRECTION_FIELDS[number]

export const CORRECTION_LABEL: Record<CorrectionField, string> = {
  phone: 'Phone',
  date_of_birth: 'Date of birth',
  emergency_contact_name: 'Emergency contact name',
  emergency_contact_phone: 'Emergency contact phone',
}

export type CorrectionPatch = Partial<Record<CorrectionField, string | null>>

export type CheckedCorrection =
  | { ok: true; fields: Partial<Record<CorrectionField, { from: string | null; to: string | null }>> }
  | { ok: false; error: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** Validate one value for a correctable field. Returns the stored form. */
export function normalizeCorrectionValue(field: CorrectionField, raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  const v = typeof raw === 'string' ? raw.trim() : raw == null ? '' : null
  if (v === null) return { ok: false, error: `${CORRECTION_LABEL[field]} is not valid.` }
  if (v === '') return { ok: true, value: null }
  if (field === 'date_of_birth') {
    if (!DATE.test(v)) return { ok: false, error: 'Use a full date for date of birth.' }
    const year = Number(v.slice(0, 4))
    if (year < 1940 || v > new Date().toISOString().slice(0, 10)) return { ok: false, error: 'Check the date of birth.' }
    return { ok: true, value: v }
  }
  if (field === 'phone' || field === 'emergency_contact_phone') {
    const { country, national } = splitPhone(v)
    if (!country) return { ok: false, error: `${CORRECTION_LABEL[field]}: include the country code, like +91 or +971.` }
    const built = buildPhone(country.code, national)
    return built.ok ? { ok: true, value: built.value } : { ok: false, error: built.error }
  }
  if (v.length > 120) return { ok: false, error: `${CORRECTION_LABEL[field]} is too long.` }
  return { ok: true, value: v }
}

/**
 * Check a proposed correction against the current record. Unknown fields are
 * refused outright (never silently dropped into a patch), and a request that
 * changes nothing is refused.
 */
export function checkCorrection(proposed: Record<string, unknown>, current: Record<string, unknown>): CheckedCorrection {
  const keys = Object.keys(proposed ?? {})
  if (!keys.length) return { ok: false, error: 'Choose at least one detail to correct.' }
  const fields: Partial<Record<CorrectionField, { from: string | null; to: string | null }>> = {}
  for (const k of keys) {
    if (!(CORRECTION_FIELDS as readonly string[]).includes(k)) return { ok: false, error: 'That detail cannot be changed here.' }
    const f = k as CorrectionField
    const n = normalizeCorrectionValue(f, proposed[k])
    if (!n.ok) return n
    const from = (current[f] ?? null) as string | null
    if ((from ?? null) === n.value) continue
    fields[f] = { from, to: n.value }
  }
  if (!Object.keys(fields).length) return { ok: false, error: 'Nothing changed.' }
  return { ok: true, fields }
}

/** Fields whose stored value has moved on since the request was made. */
export function staleFields(
  fields: Partial<Record<CorrectionField, { from: string | null; to: string | null }>>,
  current: Record<string, unknown>,
): CorrectionField[] {
  return (Object.keys(fields) as CorrectionField[]).filter(f => ((current[f] ?? null) as string | null) !== (fields[f]?.from ?? null))
}
