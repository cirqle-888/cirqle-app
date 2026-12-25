'use client'

import AppSelect from '@/components/ui/app-select'
import { PHONE_COUNTRIES, buildPhone, splitPhone } from '@/lib/employees/phone'
import { inputCls } from './bits'

export interface PhoneDraft { country: string; national: string }

export function phoneDraft(stored: string | null | undefined): PhoneDraft {
  const s = splitPhone(stored)
  // A stored number without a code keeps its digits, with no country guessed.
  return { country: s.country?.code ?? '', national: s.national }
}

/** The stored form for a draft, or an error. Empty = cleared. */
export function phoneFromDraft(d: PhoneDraft): { ok: true; value: string | null } | { ok: false; error: string } {
  if (!d.national.trim()) return { ok: true, value: null }
  if (!d.country) return { ok: false, error: 'Choose the country code.' }
  const r = buildPhone(d.country, d.national)
  return r.ok ? { ok: true, value: r.value } : r
}

export function PhoneField({ id, label, value, onChange, error }: { id: string; label: string; value: PhoneDraft; onChange: (v: PhoneDraft) => void; error?: string | null }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted-foreground">{label}</label>
      <div className="flex gap-2">
        <AppSelect aria-label={`${label} country code`} value={value.country} onChange={e => onChange({ ...value, country: e.target.value })} wrapperClassName="w-40 shrink-0">
          <option value="">Country</option>
          {PHONE_COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.label}</option>)}
        </AppSelect>
        <input id={id} className={inputCls} inputMode="tel" value={value.national} aria-invalid={!!error}
          aria-describedby={error ? `${id}-err` : undefined}
          onChange={e => onChange({ ...value, national: e.target.value })} />
      </div>
      {error && <p id={`${id}-err`} className="mt-1 text-xs text-rose-700 dark:text-rose-300">{error}</p>}
    </div>
  )
}
