/**
 * Finance sync — writing what plan.ts decided.
 *
 * Every finance-app entry gets one finance_sync_links row (migration 035),
 * keyed by the finance app's id, so the sync is idempotent: sending the same
 * entry twice, or every entry every day, writes each one once.
 *
 *   new entry, the money is already in the cash book  → link to it, write nothing
 *   new entry, not there                              → cash book entry + credit row
 *   known entry, changed in the finance app           → the entry it CREATED follows
 *   known entry, deleted in the finance app           → that entry is soft-deleted
 *
 * An entry the sync only LINKED to belongs to whoever typed it, so it is never
 * edited or deleted from here.
 *
 * Every created entry is is_reviewed = false, so it waits on the Cash Book's
 * review filter until somebody has looked at it.
 */

import type { createAdminClient } from '@/lib/supabase/server'
import { cashbookLockError } from '@/lib/cashbook/lock'
import {
  EMI_TOLERANCE, findExisting, invalidReason, matchWindow, planFinanceItem, round2,
  type CashbookCandidate, type FinanceItem, type FinancePlan,
} from './plan'

type Admin = ReturnType<typeof createAdminClient>
/* eslint-disable @typescript-eslint/no-explicit-any */

export type SyncAction = 'created' | 'linked' | 'updated' | 'unchanged' | 'removed' | 'would_create' | 'would_link' | 'error'

export interface SyncResult {
  id: string
  action: SyncAction
  cashbookEntryId?: string | null
  /** Human sentence: why, or what to do. */
  note?: string
}

interface LinkRow {
  finance_id: string
  kind: string
  status: 'created' | 'linked' | 'skipped'
  cashbook_entry_id: string | null
  credit_ledger_id: string | null
  amount: number
  entry_date: string
  payload: any
}

const REFERENCE = 'Finance app'

/** The owner, by CQID. Every credit row is against him. */
async function ownerId(admin: Admin): Promise<string | null> {
  const cqid = (process.env.FINANCE_SYNC_OWNER_CQID || 'CQID001').trim()
  const { data } = await admin.from('employees').select('id').eq('cqid', cqid).maybeSingle()
  return (data as { id: string } | null)?.id ?? null
}

async function categoryIdFor(admin: Admin, code: string | null, type: 'inflow' | 'outflow'): Promise<{ id: string; name: string } | null> {
  if (!code) return null
  const { data } = await admin.from('cashbook_categories')
    .select('id, name').eq('account_code', code).eq('type', type).eq('is_active', true).limit(1).maybeSingle()
  return (data as { id: string; name: string } | null) ?? null
}

async function bankIdFor(admin: Admin, plan: FinancePlan): Promise<{ id: string; name: string } | null> {
  if (!plan.entry.usesBank) return null
  if (plan.entry.bankHint) {
    const { data } = await admin.from('bank_accounts')
      .select('id, name').eq('is_active', true).ilike('name', `%${plan.entry.bankHint}%`).limit(1).maybeSingle()
    if (data) return data as { id: string; name: string }
  }
  const { data } = await admin.from('bank_accounts')
    .select('id, name').eq('is_active', true).eq('is_default', true).limit(1).maybeSingle()
  return (data as { id: string; name: string } | null) ?? null
}

async function candidatesFor(admin: Admin, item: FinanceItem, type: string): Promise<CashbookCandidate[]> {
  const { from, to } = matchWindow(item.kind, item.date)
  const low = round2(item.amount)
  const high = item.emi ? round2(low * (1 + EMI_TOLERANCE)) : low
  const { data } = await admin.from('cashbook_entries')
    .select('id, type, amount_inr, entry_date, category:cashbook_categories(account_code)')
    .is('deleted_at', null).eq('type', type)
    .gte('entry_date', from).lte('entry_date', to)
    .gte('amount_inr', low).lte('amount_inr', high)
  const rows = (data ?? []) as any[]
  if (!rows.length) return []
  // Claimed means: by another finance entry of THIS kind (see findExisting).
  const { data: claimed } = await admin.from('finance_sync_links')
    .select('cashbook_entry_id').eq('kind', item.kind).in('cashbook_entry_id', rows.map(r => r.id))
  const taken = new Set(((claimed ?? []) as any[]).map(r => r.cashbook_entry_id))
  return rows.map(r => ({
    id: r.id, type: r.type, amount_inr: r.amount_inr, entry_date: r.entry_date,
    account_code: r.category?.account_code ?? null, claimed: taken.has(r.id),
  }))
}

/**
 * A cost the sync wrote (Farooq fronted it, nothing in the cash book yet)
 * that has since been typed into the cash book by hand — the usual habit is
 * to book it on the day Cirqle pays him back. Two expenses for one cost is
 * the failure to prevent: the sync's copy is withdrawn and the link moves to
 * the hand-typed entry. Runs before each batch, over the last 120 days.
 */
export async function relinkTypedCosts(admin: Admin): Promise<number> {
  const since = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10)
  const { data } = await admin.from('finance_sync_links')
    .select('*').eq('kind', 'paid_for_cirqle').eq('status', 'created').gte('entry_date', since)
  let moved = 0
  for (const link of (data ?? []) as LinkRow[]) {
    if (!link.cashbook_entry_id) continue
    const item: FinanceItem = { id: link.finance_id, kind: 'paid_for_cirqle', date: link.entry_date, amount: Number(link.amount), emi: !!link.payload?.emi }
    const candidates = (await candidatesFor(admin, item, 'outflow'))
      // Our own entry, and anything not paid from a Cirqle bank, is not a hand-typed booking.
      .filter(c => c.id !== link.cashbook_entry_id)
    const ids = candidates.map(c => c.id)
    if (!ids.length) continue
    const { data: banked } = await admin.from('cashbook_entries').select('id').in('id', ids).not('bank_account_id', 'is', null)
    const bankedIds = new Set(((banked ?? []) as any[]).map(r => r.id))
    const hit = findExisting(item, planFinanceItem(item), candidates.filter(c => bankedIds.has(c.id)))
    if (!hit) continue
    if (await cashbookLockError(admin, [link.entry_date])) continue
    await admin.from('cashbook_entries').update({ deleted_at: new Date().toISOString() }).eq('id', link.cashbook_entry_id)
    if (link.credit_ledger_id) await admin.from('credit_ledger').delete().eq('id', link.credit_ledger_id)
    await admin.from('finance_sync_links').update({
      status: 'linked', cashbook_entry_id: hit.id, credit_ledger_id: null, updated_at: new Date().toISOString(),
    }).eq('finance_id', link.finance_id)
    moved++
  }
  return moved
}

function payloadOf(item: FinanceItem) {
  return { kind: item.kind, date: item.date, amount: round2(item.amount), remarks: item.remarks ?? null, method: item.method ?? null, category: item.category ?? null, emi: !!item.emi }
}

/** Add or update one finance entry. Never throws. */
export async function upsertFinanceItem(admin: Admin, raw: FinanceItem, opts: { dryRun?: boolean } = {}): Promise<SyncResult> {
  const bad = invalidReason(raw)
  const id = String((raw as any)?.id ?? '')
  if (bad) return { id, action: 'error', note: bad }
  const item: FinanceItem = { ...raw, amount: round2(raw.amount) }
  const plan = planFinanceItem(item)

  try {
    const { data: linkData, error: linkErr } = await admin.from('finance_sync_links').select('*').eq('finance_id', item.id).maybeSingle()
    if (linkErr) return { id, action: 'error', note: `Finance sync is not set up yet (run migration 035): ${linkErr.message}` }
    const link = linkData as LinkRow | null

    if (link && link.status === 'linked') {
      return { id, action: 'unchanged', cashbookEntryId: link.cashbook_entry_id, note: 'Already in the cash book (an entry typed there); left as it is.' }
    }
    if (link && link.status === 'created' && link.cashbook_entry_id) {
      return await updateCreated(admin, link, item, plan, opts)
    }

    // New (or removed earlier and back again).
    const candidates = await candidatesFor(admin, item, plan.entry.type)
    const hit = findExisting(item, plan, candidates)
    if (hit) {
      if (opts.dryRun) return { id, action: 'would_link', cashbookEntryId: hit.id, note: `Matches a cash book entry of ${hit.entry_date}.` }
      const { error } = await admin.from('finance_sync_links').upsert({
        finance_id: item.id, kind: item.kind, status: 'linked', cashbook_entry_id: hit.id, credit_ledger_id: null,
        amount: item.amount, entry_date: item.date, payload: payloadOf(item), updated_at: new Date().toISOString(),
      })
      if (error) return { id, action: 'error', note: error.message }
      return { id, action: 'linked', cashbookEntryId: hit.id, note: `Already in the cash book (${hit.entry_date}); linked, nothing added.` }
    }

    const lockErr = await cashbookLockError(admin, [item.date])
    if (lockErr) return { id, action: 'error', note: lockErr }

    const [owner, category, bank] = await Promise.all([
      ownerId(admin), categoryIdFor(admin, plan.entry.accountCode, plan.entry.type), bankIdFor(admin, plan),
    ])
    if (!owner) return { id, action: 'error', note: 'The owner (FINANCE_SYNC_OWNER_CQID, default CQID001) is not an employee.' }
    if (plan.entry.usesBank && !bank) return { id, action: 'error', note: 'No Cirqle bank account to put it in — set a default bank in Settings.' }
    if (plan.entry.accountCode?.startsWith('financial.') && !category) {
      return { id, action: 'error', note: `The cash book has no active category with code ${plan.entry.accountCode}.` }
    }

    if (opts.dryRun) {
      return { id, action: 'would_create', note: `${plan.entry.description} · ${category?.name ?? 'no category yet'}${bank ? ` · ${bank.name}` : ' · paid personally'}` }
    }

    let receipt: string | null = null
    if (plan.entry.type === 'inflow') {
      try {
        const { data } = await (admin as any).rpc('generate_receipt_number', { p_entry_date: item.date, p_client_code: null })
        receipt = (data as string | null) || null
      } catch { /* numbered later from the Cash Book */ }
    }

    const { data: entry, error: entryErr } = await admin.from('cashbook_entries').insert({
      type: plan.entry.type,
      category_id: category?.id ?? null,
      bank_account_id: bank?.id ?? null,
      amount: item.amount,
      currency: 'INR',
      amount_inr: item.amount,
      exchange_rate: 1,
      rate_source: 'manual',
      rate_date: item.date,
      entry_date: item.date,
      description: plan.entry.description.slice(0, 500),
      reference: REFERENCE,
      receipt_number: receipt,
      employee_id: plan.entry.ownerOnEntry ? owner : null,
      paid_via: plan.entry.paidVia,
      notes: `From the finance app (${item.id}).`,
      is_reviewed: false,
      scope: 'company',
      invoice_id: null,
      client_id: null,
    }).select('id').single()
    if (entryErr) return { id, action: 'error', note: entryErr.message }
    const entryId = (entry as { id: string }).id

    const { data: credit, error: creditErr } = await admin.from('credit_ledger').insert({
      entity_type: 'employee', entity_id: owner, credit_type: plan.credit.direction,
      amount: item.amount, credit_date: item.date, bank_account_id: bank?.id ?? null, notes: plan.credit.notes.slice(0, 500),
    }).select('id').single()

    const { error: saveErr } = await admin.from('finance_sync_links').upsert({
      finance_id: item.id, kind: item.kind, status: 'created', cashbook_entry_id: entryId,
      credit_ledger_id: (credit as { id: string } | null)?.id ?? null,
      amount: item.amount, entry_date: item.date, payload: payloadOf(item), updated_at: new Date().toISOString(),
    })
    if (saveErr) {
      // Without its link the next sync would write this entry again. Undo it.
      await admin.from('cashbook_entries').update({ deleted_at: new Date().toISOString() }).eq('id', entryId)
      if (credit) await admin.from('credit_ledger').delete().eq('id', (credit as { id: string }).id)
      return { id, action: 'error', note: saveErr.message }
    }
    const note = [
      creditErr ? `Entry saved, but the credit row failed: ${creditErr.message}` : null,
      !category ? 'Saved without a category — pick one in the Cash Book.' : null,
    ].filter(Boolean).join(' ') || undefined
    return { id, action: 'created', cashbookEntryId: entryId, note }
  } catch (e: any) {
    return { id, action: 'error', note: e?.message || 'Server error.' }
  }
}

/** A finance entry the sync wrote earlier changed: its cash book entry follows. */
async function updateCreated(admin: Admin, link: LinkRow, item: FinanceItem, plan: FinancePlan, opts: { dryRun?: boolean }): Promise<SyncResult> {
  const id = item.id
  const before = link.payload ?? {}
  const same = round2(Number(link.amount)) === item.amount && link.entry_date === item.date
    && (before.remarks ?? null) === (item.remarks ?? null) && (before.method ?? null) === (item.method ?? null)
    && link.kind === item.kind
  if (same) return { id, action: 'unchanged', cashbookEntryId: link.cashbook_entry_id }
  if (link.kind !== item.kind) {
    // A different kind is a different entry (other category, other bank, other
    // credit direction). Remove and write it fresh rather than half-edit it.
    if (opts.dryRun) return { id, action: 'would_create', note: 'Its kind changed; it would be replaced.' }
    const removed = await removeFinanceItem(admin, id)
    if (removed.action === 'error') return removed
    return upsertFinanceItem(admin, item, opts)
  }
  if (opts.dryRun) return { id, action: 'updated', cashbookEntryId: link.cashbook_entry_id, note: 'Would update.' }

  const lockErr = await cashbookLockError(admin, [link.entry_date, item.date])
  if (lockErr) return { id, action: 'error', note: lockErr }

  const { error } = await admin.from('cashbook_entries').update({
    amount: item.amount, amount_inr: item.amount, entry_date: item.date, rate_date: item.date,
    description: plan.entry.description.slice(0, 500), paid_via: plan.entry.paidVia,
    is_reviewed: false, updated_at: new Date().toISOString(),
  }).eq('id', link.cashbook_entry_id!)
  if (error) return { id, action: 'error', note: error.message }
  if (link.credit_ledger_id) {
    await admin.from('credit_ledger').update({
      amount: item.amount, credit_date: item.date, notes: plan.credit.notes.slice(0, 500),
    }).eq('id', link.credit_ledger_id)
  }
  await admin.from('finance_sync_links').update({
    amount: item.amount, entry_date: item.date, payload: payloadOf(item), updated_at: new Date().toISOString(),
  }).eq('finance_id', id)
  return { id, action: 'updated', cashbookEntryId: link.cashbook_entry_id }
}

/** The finance entry was deleted, or no longer belongs to Cirqle. */
export async function removeFinanceItem(admin: Admin, financeId: string): Promise<SyncResult> {
  const id = String(financeId ?? '')
  if (!id) return { id, action: 'error', note: 'Missing id.' }
  try {
    const { data } = await admin.from('finance_sync_links').select('*').eq('finance_id', id).maybeSingle()
    const link = data as LinkRow | null
    if (!link || link.status === 'skipped') return { id, action: 'unchanged' }
    if (link.status === 'linked') {
      // Not ours to delete — only let go of it.
      await admin.from('finance_sync_links').delete().eq('finance_id', id)
      return { id, action: 'removed', cashbookEntryId: link.cashbook_entry_id, note: 'Unlinked; the cash book entry stays.' }
    }
    const lockErr = await cashbookLockError(admin, [link.entry_date])
    if (lockErr) return { id, action: 'error', note: lockErr }
    if (link.cashbook_entry_id) {
      const { error } = await admin.from('cashbook_entries')
        .update({ deleted_at: new Date().toISOString() }).eq('id', link.cashbook_entry_id)
      if (error) return { id, action: 'error', note: error.message }
    }
    if (link.credit_ledger_id) await admin.from('credit_ledger').delete().eq('id', link.credit_ledger_id)
    await admin.from('finance_sync_links').update({
      status: 'skipped', cashbook_entry_id: null, credit_ledger_id: null, updated_at: new Date().toISOString(),
    }).eq('finance_id', id)
    return { id, action: 'removed', cashbookEntryId: link.cashbook_entry_id, note: 'Removed from the cash book.' }
  } catch (e: any) {
    return { id, action: 'error', note: e?.message || 'Server error.' }
  }
}

export interface LinkStatus {
  id: string
  status: 'created' | 'linked' | 'skipped' | 'none'
  cashbookEntryId: string | null
  entryDeleted: boolean
}

/** Where each finance entry stands in the cash book. */
export async function financeStatus(admin: Admin, ids: string[]): Promise<LinkStatus[]> {
  const unique = [...new Set(ids.filter(i => typeof i === 'string' && i))].slice(0, 2000)
  const out = new Map<string, LinkStatus>(unique.map(id => [id, { id, status: 'none', cashbookEntryId: null, entryDeleted: false }]))
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200)
    const { data } = await admin.from('finance_sync_links')
      .select('finance_id, status, cashbook_entry_id, entry:cashbook_entries(deleted_at)').in('finance_id', chunk)
    for (const r of (data ?? []) as any[]) {
      out.set(r.finance_id, {
        id: r.finance_id, status: r.status, cashbookEntryId: r.cashbook_entry_id,
        entryDeleted: !!r.entry?.deleted_at || (r.status !== 'skipped' && !r.cashbook_entry_id),
      })
    }
  }
  return [...out.values()]
}
