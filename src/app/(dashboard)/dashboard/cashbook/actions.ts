'use server'

/**
 * Cashbook server actions — all write operations go through here.
 *
 * Permission requirement: cashbook.edit
 * Admins bypass the permission check (is_admin designation).
 */

import { revalidatePath } from 'next/cache'
import { plannedCreditRows } from '@/lib/finance/credit-ledger'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePermission, requireReadPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { fetchRates } from '@/lib/fx/sync'
import { syncDraftInvoiceExpenses } from '@/lib/sync/integrity'
import type { MarkupType } from '@/lib/finance/markup'
import { logActivity } from '@/lib/activity/log'
import { retryWithoutMissingColumns, withoutKeys, type FinanceScope } from '@/lib/finance/classify'
import { computeEqualSplit } from '@/lib/finance/splits'
import { todayISO } from '@/lib/utils/local-date'
import { ENTRY_SELECT } from '@/lib/cashbook/entry-select'
import { releaseEntryFunding } from '@/lib/cashbook/release-funding'
import { cashbookLockError } from '@/lib/cashbook/lock'

const REVALIDATE = '/dashboard/cashbook'

interface ActionResult<T = void> {
  ok: boolean
  error?: string
  data?: T
}

// ─── Insert cashbook entry (possibly recurring) ───────────────────────────────

export interface CashbookEntryPayload {
  type: 'inflow' | 'outflow'
  ad_account_id?: string | null
  category_id: string | undefined
  bank_account_id: string | null
  amount: number
  currency: string
  amount_inr: number
  // FX: the rate used (rate_to_inr), where it came from, and its value date.
  exchange_rate: number
  rate_source: string
  rate_date: string
  entry_date: string
  description: string
  reference: string
  invoice_id: string | null
  client_id: string | null      // entity tag for per-client FIFO allocation
  // Finance dimension: 'client' | 'company' | null (null = leave untriaged —
  // the DB trigger may still derive it from client/employee/category).
  scope?: FinanceScope | null
  // Free-form spend tags (e.g. "Photoshop", "Design") for ad-hoc reporting.
  tags?: string[]
  // Which of Cirqle's brands a COMPANY entry belongs to (null = default/shared).
  brand_id?: string | null
  // The department it belongs to (null = shared). Needs migration 20261212100000.
  department_id?: string | null
  // Employees sharing this expense — split equally (see computeEqualSplit).
  employee_split_ids?: string[]
  // Rebill cushion for a client-tagged expense. Carried on the ENTRY so the
  // auto-copy onto the client's draft invoice applies it — see
  // syncDraftInvoiceExpenses. 'none' bills the client exactly what we paid.
  markup_type?: MarkupType
  markup_value?: number
  // Explicit split of this receipt across several invoices, in ₹ (INR) — the
  // currency `cashbook_invoice_allocations.allocated_amount` is always in.
  //
  // When present, the entry is inserted with invoice_id = NULL: the
  // `auto_create_allocation_on_entry` trigger reacts to invoice_id by dumping
  // the FULL amount_inr onto that one invoice, which is exactly what a split
  // must not do. These rows are written instead, and for a single-invoice
  // split the invoice_id link is restored afterwards (the trigger is
  // INSERT-only, so a later UPDATE can't duplicate the allocation).
  allocations?: { invoice_id: string; allocated_amount: number }[]
}

export interface SmartEffect {
  mode: 'credit_given' | 'credit_return' | null
  entity_type?: string
  entity_id?: string | null
  entity_other?: string
  credit_id?: string
}

// ─── Receipt number generator ─────────────────────────────────────────────────
//
// Format:  RCPT-{YYMM}-CQ{ClientCode}-{NNN}
//   e.g.   RCPT-2606-CQ042-001
//
// Delegates to the PostgreSQL function `generate_receipt_number` (created by
// migration 011) via supabase.rpc(). The function atomically increments a
// per-month counter in `receipt_number_sequences` using INSERT … ON CONFLICT
// DO UPDATE … RETURNING, so two simultaneous server actions can never receive
// the same sequence value — no advisory locks or application retries required.
//
// The UNIQUE index on cashbook_entries.receipt_number is an additional safety
// net: if the DB function somehow returned a duplicate (e.g. a manual DB edit
// corrupted the counter), the INSERT would fail rather than silently create a
// duplicate receipt.
async function generateReceiptNumber(
  admin: ReturnType<typeof createAdminClient>,
  entryDate: string,
  clientCode: string,
): Promise<string | null> {
  const { data, error } = await (admin as any).rpc('generate_receipt_number', {
    p_entry_date:  entryDate,
    p_client_code: clientCode || null,
  })
  if (error || !data) {
    // Log and return null — insert will proceed without a receipt number
    // rather than blocking the cashbook entry creation entirely.
    console.error('[receipt-number] generate_receipt_number RPC failed:', error)
    return null
  }
  return data as string
}

// ─── Tags & employee cost splits ──────────────────────────────────────────────
// Both are best-effort against the optional 20260714160000 migration: on a
// pre-migration DB, saving still succeeds — the entry just has no tags/splits.

/** Find-or-create tags by name (case-insensitive), returning their ids. */
async function resolveOrCreateTagIds(
  admin: ReturnType<typeof createAdminClient>,
  names: string[],
): Promise<string[]> {
  const cleaned = [...new Set(names.map(n => n.trim()).filter(Boolean))]
  if (cleaned.length === 0) return []

  const ids: string[] = []
  for (const name of cleaned) {
    const { data: existing } = await admin
      .from('cashbook_tags').select('id').ilike('name', name).limit(1).maybeSingle()
    if (existing) { ids.push((existing as any).id); continue }

    const { data: created, error } = await admin
      .from('cashbook_tags').insert({ name }).select('id').single()
    if (created) {
      ids.push((created as any).id)
    } else if (error?.code === '23505') {
      // Lost a race to create the same new tag — use the winner's row.
      const { data: retry } = await admin
        .from('cashbook_tags').select('id').ilike('name', name).limit(1).maybeSingle()
      if (retry) ids.push((retry as any).id)
    }
  }
  return ids
}

/** Replace an entry's tag set. No-op (not an error) if the tags tables aren't migrated yet. */
async function saveEntryTags(
  admin: ReturnType<typeof createAdminClient>,
  entryId: string,
  tagNames: string[],
): Promise<void> {
  try {
    await admin.from('cashbook_entry_tags').delete().eq('cashbook_entry_id', entryId)
    const tagIds = await resolveOrCreateTagIds(admin, tagNames)
    if (tagIds.length > 0) {
      await admin.from('cashbook_entry_tags')
        .insert(tagIds.map(tag_id => ({ cashbook_entry_id: entryId, tag_id })))
    }
  } catch { /* tags tables not migrated yet */ }
}

/**
 * Replace an entry's employee cost splits with a fresh equal split of its
 * current amount. No-op (not an error) if the splits table isn't migrated yet.
 */
async function saveEntryEmployeeSplits(
  admin: ReturnType<typeof createAdminClient>,
  entryId: string,
  employeeIds: string[],
  amount: number,
  amountInr: number,
): Promise<void> {
  try {
    await admin.from('cashbook_entry_employee_splits').delete().eq('cashbook_entry_id', entryId)
    if (employeeIds.length === 0) return

    const nativeShares = computeEqualSplit(amount, employeeIds)
    const inrByEmployee = new Map(computeEqualSplit(amountInr, employeeIds).map(s => [s.employeeId, s.amount]))
    const rows = nativeShares.map(s => ({
      cashbook_entry_id: entryId,
      employee_id: s.employeeId,
      amount: s.amount,
      amount_inr: inrByEmployee.get(s.employeeId) ?? s.amount,
    }))
    if (rows.length > 0) await admin.from('cashbook_entry_employee_splits').insert(rows)
  } catch { /* splits table not migrated yet */ }
}

export async function insertCashbookEntries(
  baseDates: string[],
  basePayload: Omit<CashbookEntryPayload, 'entry_date'>,
  baseDescription: string,
  smartEffect: SmartEffect,
): Promise<ActionResult<{ entries: any[]; allocationError?: string }>> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const lockErr = await cashbookLockError(admin, baseDates)
  if (lockErr) return { ok: false, error: lockErr }

  // Tags, employee splits and invoice allocations aren't columns on
  // cashbook_entries — pull them out before building the insert payload and
  // apply them afterward.
  const { tags: entryTags, employee_split_ids: splitEmployeeIds, allocations, ...tableFields } = basePayload

  // A split receipt allocates itself explicitly (see `allocations` above);
  // anything without a positive ₹ amount is dropped rather than written as a
  // no-op row.
  const splitAllocations = (allocations ?? [])
    .filter(a => a.invoice_id && a.allocated_amount > 0)
  const isSplit = splitAllocations.length > 0

  // Resolve the client code once (used for all dates in a recurring series).
  // Lookup order: linked invoice (or the first invoice of a split) → its
  // client's code → the entry's own client tag → fallback 'GEN'.
  let clientCode = 'GEN'
  const receiptInvoiceId = basePayload.invoice_id || splitAllocations[0]?.invoice_id || null
  if (basePayload.type === 'inflow' && receiptInvoiceId) {
    const { data: invRow } = await admin
      .from('invoices')
      .select('client:clients(code)')
      .eq('id', receiptInvoiceId)
      .maybeSingle()
    const code = (invRow as any)?.client?.code
    if (code) clientCode = String(code).toUpperCase()
  }
  if (basePayload.type === 'inflow' && clientCode === 'GEN' && basePayload.client_id) {
    const { data: clientRow } = await admin
      .from('clients')
      .select('code')
      .eq('id', basePayload.client_id)
      .maybeSingle()
    const code = clientRow?.code
    if (code) clientCode = String(code).toUpperCase()
  }

  // Generate receipt numbers for inflow entries only. Each date in a recurring
  // series gets its own number so they are individually identifiable.
  const receiptNumbers: (string | null)[] = await Promise.all(
    baseDates.map(date =>
      basePayload.type === 'inflow'
        ? generateReceiptNumber(admin, date, clientCode)
        : Promise.resolve(null)
    )
  )

  const rows = baseDates.map((entry_date, i) => ({
    ...tableFields,
    // A split receipt writes its own allocation rows below — see `allocations`.
    invoice_id: isSplit ? null : tableFields.invoice_id,
    entry_date,
    receipt_number: receiptNumbers[i],
    // `created_by` means "a human typed this row into the cash book by hand" —
    // it is what the per-entry ownership basis counts, so only the row the user
    // actually typed carries it. The generated copies of a recurring series
    // were not typed, so they stay NULL and fall out of the count for free.
    created_by: i === 0 ? guard.employeeId : null,
    description: i > 0 && baseDates.length > 1
      ? `${baseDescription}${baseDescription ? ' ' : ''}(recurring ${i + 1}/${baseDates.length})`
      : baseDescription,
  }))

  // These rows carry two generations of optional column — `scope` and the
  // markup pair — so the retry learns the missing name from the error rather
  // than being told which one to strip. An unapplied migration costs the
  // feature, never the entry.
  const { data, error } = await retryWithoutMissingColumns(omit =>
    admin
      .from('cashbook_entries')
      .insert(rows.map(r => withoutKeys(r, omit.filter(k => k !== 'ad_account_id'))))
      .select(ENTRY_SELECT)
  )

  if (error) return { ok: false, error: error.message }

  const allInserted = Array.isArray(data) ? data : data ? [data] : []
  const firstEntry = allInserted[0]

  // ── Explicit invoice split ──────────────────────────────────────────────────
  // Only the FIRST entry of a recurring series is allocated: the split names
  // specific invoices, and re-applying it to every copy would pay them several
  // times over. The DB's over-allocation trigger is the final authority — if it
  // rejects, the entry still stands and the error is surfaced so the user can
  // fix the split from the entry's allocation panel.
  let allocationError: string | undefined
  if (isSplit && firstEntry) {
    const entryId = (firstEntry as unknown as { id: string }).id
    const { error: allocErr } = await admin
      .from('cashbook_invoice_allocations')
      .insert(splitAllocations.map(a => ({
        cashbook_entry_id: entryId,
        invoice_id:        a.invoice_id,
        allocated_amount:  a.allocated_amount,
      })))

    if (allocErr) {
      allocationError = allocErr.message
      console.error('[cashbook] invoice allocation insert failed:', allocErr)
    } else {
      // A single-invoice split still deserves the direct invoice_id link that
      // the invoice page and reconciliation read. Safe here: the auto-allocate
      // trigger fires on INSERT only, so this can't duplicate the row above.
      if (splitAllocations.length === 1) {
        await admin
          .from('cashbook_entries')
          .update({ invoice_id: splitAllocations[0].invoice_id })
          .eq('id', entryId)
      }
      // Re-read the row so the caller renders the new allocation chips without
      // a refresh.
      const { data: refreshed } = await admin
        .from('cashbook_entries')
        .select(ENTRY_SELECT)
        .eq('id', entryId)
        .maybeSingle()
      if (refreshed) allInserted[0] = refreshed
    }
  }

  // Tags + employee splits apply to every occurrence in a recurring series
  // (same labels, split recomputed per-entry from that row's own amount).
  if (entryTags?.length || splitEmployeeIds?.length) {
    for (const entry of allInserted) {
      const entryId = (entry as any)?.id
      if (typeof entryId !== 'string') continue
      if (entryTags?.length) await saveEntryTags(admin, entryId, entryTags)
      if (splitEmployeeIds?.length) {
        await saveEntryEmployeeSplits(
          admin, entryId, splitEmployeeIds,
          Number((entry as any).amount ?? basePayload.amount),
          Number((entry as any).amount_inr ?? basePayload.amount_inr),
        )
      }
    }
  }

  // ── The credit ledger ────────────────────────────────────────────────
  //
  // THE CATEGORY DECIDES, NOT THE FORM. This used to be gated on smart mode
  // having named an entity — save a Credit Given without touching smart
  // mode and no ledger row was written, with no error and no warning. Two
  // ₹50,000 withdrawals went out that way: the cashbook had them, the
  // Credits tab never heard of either, and the only thing that would ever
  // have revealed it is somebody asking.
  //
  // Now any entry in a credit category writes rows, from whichever of
  // smart mode / the employee split / nothing-at-all it actually has. See
  // plannedCreditRows for why the nothing-at-all case still writes one.
  if (firstEntry) {
    const { data: cat } = await admin
      .from('cashbook_categories')
      .select('account_code')
      .eq('id', basePayload.category_id)
      .maybeSingle()

    const rows = plannedCreditRows({
      accountCode: cat?.account_code,
      amountInr: Number(basePayload.amount_inr ?? basePayload.amount) || 0,
      entryDate: baseDates[0],
      bankAccountId: basePayload.bank_account_id ?? null,
      description: baseDescription || null,
      smart: {
        mode: smartEffect.mode,
        entityType: smartEffect.entity_type,
        entityId: smartEffect.entity_id,
        entityOther: smartEffect.entity_other,
      },
      // Split evenly and rounded, the same shares saveEntryEmployeeSplits wrote.
      splits: computeEqualSplit(Number(basePayload.amount_inr ?? basePayload.amount) || 0, splitEmployeeIds ?? [])
        .map(sh => ({ employeeId: sh.employeeId, amountInr: sh.amount })),
    })

    if (rows.length) {
      // No cashbook_entry_id column on credit_ledger, so the two are linked
      // only by date, amount and bank. Good enough to reconcile by eye and
      // not good enough to dedupe on — which is why this runs on the create
      // path alone.
      const { error: creditErr } = await admin
        .from('credit_ledger')
        .insert(rows)
      // Loud, not silent: the entry itself is saved and correct, and a
      // ledger row that failed to write is exactly the thing whose absence
      // nobody notices.
      if (creditErr) console.error('[cashbook] credit_ledger insert failed:', creditErr.message)
    }
  }

  // Auto-sync outflows to draft invoices if they have a client_id
  if (basePayload.type === 'outflow' && basePayload.client_id) {
    for (const entry of allInserted) {
      const entryId = (entry as any)?.id
      if (typeof entryId === 'string') {
        await syncDraftInvoiceExpenses(entryId)
      }
    }
  }

  // Timeline: expense / inflow recorded (one row for the series)
  if (firstEntry) {
    void logActivity({
      actorId: guard.employeeId, entityType: 'cashbook', entityId: (firstEntry as any).id,
      action: basePayload.type === 'outflow' ? 'expense_added' : 'payment_received',
      category: 'finance', clientId: basePayload.client_id ?? null,
      detail: { label: baseDescription || basePayload.type, amount: basePayload.amount, currency: basePayload.currency, count: baseDates.length },
    })
  }

  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/advertising')
  revalidatePath('/dashboard/advertising/funds')
  return { ok: true, data: { entries: allInserted, allocationError } }
}

// ─── Update cashbook entry (inline edit) ─────────────────────────────────────

export interface CashbookEntryUpdate {
  ad_account_id?: string | null
  entry_date: string
  type?: 'inflow' | 'outflow'
  amount: number
  amount_inr: number
  currency: string
  exchange_rate: number
  rate_source: string
  rate_date: string
  category_id: string | undefined
  bank_account_id: string | null
  description: string
  reference: string
  client_id?: string | null
  scope?: FinanceScope | null
  tags?: string[]
  /** Which of Cirqle's brands a company entry belongs to (null = default/shared). */
  brand_id?: string | null
  /** The department it belongs to (null = shared). */
  department_id?: string | null
  employee_split_ids?: string[]
  markup_type?: MarkupType
  markup_value?: number
}

export async function updateCashbookEntry(
  id: string,
  changes: CashbookEntryUpdate,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  // This path must NEVER write `created_by`. It marks who hand-typed a row for
  // the per-entry ownership basis; setting it on an edit would let the long
  // backlog of unattributed rows be claimed retroactively by touching them.
  const { tags: entryTags, employee_split_ids: splitEmployeeIds, ...tableFields } = changes

  // Was the rebill cushion itself changed? Then it replaces whatever cushion
  // the entry's draft-invoice line carries; any other edit leaves that alone.
  const { data: before, error: beforeErr } = await admin.from('cashbook_entries')
    .select('*').eq('id', id).maybeSingle()
  if (beforeErr) return { ok: false, error: beforeErr.message }
  if (!before) return { ok: false, error: 'Entry not found' }
  const prev = before as Record<string, unknown> & { markup_type?: string; markup_value?: number; entry_date?: string; reversal_of?: string | null }

  // A locked month is closed both ways: an entry can't be moved out of it or into it.
  const lockErr = await cashbookLockError(admin, [prev.entry_date, changes.entry_date])
  if (lockErr) return { ok: false, error: lockErr }

  // A reversal and the entry it reverses must keep cancelling: only the
  // wording may change. Undo the reversal (delete it) to change the money.
  const { data: liveReversal } = await admin.from('cashbook_entries')
    .select('id').eq('reversal_of', id).is('deleted_at', null).limit(1)
  if (prev.reversal_of || (liveReversal ?? []).length > 0) {
    const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null)
    const sameNum = (a: unknown, b: unknown) => Math.abs(Number(a ?? 0) - Number(b ?? 0)) < 0.005
    const moneyChanged =
      !sameNum(changes.amount, prev.amount) || !sameNum(changes.amount_inr, prev.amount_inr) ||
      !same(changes.entry_date, prev.entry_date) || !same(changes.currency, prev.currency) ||
      !same(changes.category_id ?? null, prev.category_id) || !same(changes.bank_account_id, prev.bank_account_id) ||
      (changes.type !== undefined && !same(changes.type, prev.type)) ||
      (changes.client_id !== undefined && !same(changes.client_id, prev.client_id))
    if (moneyChanged) {
      return { ok: false, error: 'This entry is part of a reversal. Only the description can change — delete the reversal first to change the amount, date, account or category.' }
    }
  }
  const cushionEdited = !!prev && (
    (changes.markup_type !== undefined && changes.markup_type !== (prev.markup_type ?? 'none')) ||
    (changes.markup_value !== undefined && Number(changes.markup_value) !== Number(prev.markup_value ?? 0)))

  const { error } = await retryWithoutMissingColumns(omit =>
    admin
      .from('cashbook_entries')
      .update(withoutKeys(tableFields, omit.filter(k => k !== 'ad_account_id')))
      .eq('id', id)
  )
  if (error) return { ok: false, error: error.message }

  // Tags/splits are always replaced with the submitted set (including an
  // empty array — clearing all tags on edit is a valid, explicit action).
  if (entryTags !== undefined) await saveEntryTags(admin, id, entryTags)
  if (splitEmployeeIds !== undefined) {
    await saveEntryEmployeeSplits(admin, id, splitEmployeeIds, changes.amount, changes.amount_inr)
  }

  // Sync potential expense changes to draft invoice
  await syncDraftInvoiceExpenses(id, { cushionEdited })

  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/advertising')
  revalidatePath('/dashboard/advertising/funds')
  return { ok: true }
}

// ─── Soft-delete cashbook entry ───────────────────────────────────────────────

/**
 * Soft-delete an entry, and everything that only makes sense alongside it:
 *
 *   · a TRANSFER leg takes its other leg with it — half a transfer is a
 *     one-sided movement that no account statement contains;
 *   · an entry that has been REVERSED takes its reversal with it — the two
 *     record one payment and its return, and a reversal left on its own
 *     would net against nothing;
 *   · deleting a REVERSAL undoes it: the allocations it released go back on
 *     the original's invoice / payslip.
 *
 * Payroll allocations are released here as well as by the database cascade
 * (migration 20261016100000), so a deleted salary payment stops counting
 * toward its payslip whether or not that migration has been applied.
 *
 * Returns every id that was deleted, so the list can drop all of them.
 */
export async function softDeleteCashbookEntry(id: string): Promise<ActionResult<{ deletedIds: string[] }>> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { data: entry, error: loadErr } = await admin
    .from('cashbook_entries').select('*').eq('id', id).maybeSingle()
  if (loadErr) return { ok: false, error: loadErr.message }
  if (!entry) return { ok: false, error: 'Entry not found' }
  const row = entry as { id: string; transfer_ref?: string | null; reversal_of?: string | null }

  // Everything going together, found BEFORE anything is written.
  const ids = new Set<string>([row.id])
  if (row.transfer_ref) {
    const { data: legs } = await admin.from('cashbook_entries')
      .select('id').eq('transfer_ref', row.transfer_ref).is('deleted_at', null)
    for (const l of (legs ?? []) as { id: string }[]) ids.add(l.id)
  }
  // Pre-migration the column does not exist and this simply finds nothing.
  const { data: reversals, error: revErr } = await admin.from('cashbook_entries')
    .select('id').in('reversal_of', [...ids]).is('deleted_at', null)
  if (!revErr) for (const r of (reversals ?? []) as { id: string }[]) ids.add(r.id)

  const now = new Date().toISOString()
  const idList = [...ids]
  const { data: dateRows } = await admin.from('cashbook_entries').select('entry_date').in('id', idList)
  const lockErr = await cashbookLockError(admin, ((dateRows ?? []) as { entry_date: string | null }[]).map(r => r.entry_date))
  if (lockErr) return { ok: false, error: lockErr }

  const { error } = await admin
    .from('cashbook_entries')
    .update({ deleted_at: now })
    .in('id', idList)
    .is('deleted_at', null)
  if (error) return { ok: false, error: error.message }

  await admin.from('cashbook_payroll_allocations')
    .update({ deleted_at: now })
    .in('cashbook_entry_id', idList)
    .is('deleted_at', null)

  // Undoing a reversal whose original stays: put back what it released.
  if (row.reversal_of && !ids.has(row.reversal_of)) {
    await restoreReleasedAllocations(admin, row.id)
    await syncDraftInvoiceExpenses(row.reversal_of)
  }

  for (const entryId of idList) await releaseEntryFunding(admin, entryId)

  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/advertising')
  revalidatePath('/dashboard/advertising/funds')
  return { ok: true, data: { deletedIds: idList } }
}

/** Re-attach the allocations a reversal took off its original. */
async function restoreReleasedAllocations(
  admin: ReturnType<typeof createAdminClient>,
  reversalId: string,
): Promise<void> {
  for (const table of ['cashbook_invoice_allocations', 'cashbook_payroll_allocations'] as const) {
    await admin.from(table)
      .update({ deleted_at: null, released_by_entry_id: null })
      .eq('released_by_entry_id', reversalId)
  }
}

// ─── Toggle Review Status ─────────────────────────────────────────────────────

export async function toggleCashbookEntryReview(id: string, is_reviewed: boolean): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { error } = await admin
    .from('cashbook_entries')
    .update({ is_reviewed })
    .eq('id', id)
  if (error) return { ok: false, error: error.message }

  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/advertising')
  revalidatePath('/dashboard/advertising/funds')
  return { ok: true }
}

// ─── Allocation Rebuild Actions (admin only) ──────────────────────────────────
//
// Safe rebuild workflow:
//   1. backupAndResetAllocations() - snapshots existing rows, then soft-deletes
//      them all (triggers cascade to fix invoice paid_amounts to 0).
//   2. commitAllocationRebuild(proposals) - inserts the approved proposals so
//      the triggers fire and rebuild all invoice statuses from scratch.
//
// NOTHING is written until the user approves the preview in the UI.

export interface AllocationProposal {
  cashbook_entry_id: string
  invoice_id: string
  allocated_amount: number   // INR
}

/**
 * Step 1 of the rebuild: soft-delete all active invoice allocations (resets
 * every invoice's paid_amount / paid_amount_inr via the trigger cascade).
 * Does NOT touch the payments table or payroll allocations.
 * ADMIN ONLY. Returns count of allocations reset.
 */
export async function backupAndResetAllocations(): Promise<ActionResult<{ backed_up: number }>> {
  const guard = await requirePermission('settings.manage_company')
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()

  // Fetch all active allocation IDs.
  const { data: active, error: fetchErr } = await admin
    .from('cashbook_invoice_allocations')
    .select('id')
    .is('deleted_at', null)
  if (fetchErr) return { ok: false, error: fetchErr.message }

  const ids = (active || []).map((r: any) => r.id)
  if (ids.length === 0) return { ok: true, data: { backed_up: 0 } }

  // Soft-delete in batches (trigger fires per-row).
  const now = new Date().toISOString()
  const batchSize = 200
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize)
    const { error: delErr } = await admin
      .from('cashbook_invoice_allocations')
      .update({ deleted_at: now })
      .in('id', batch)
      .is('deleted_at', null)
    if (delErr) return { ok: false, error: delErr.message }
  }

  revalidatePath(REVALIDATE)
  return { ok: true, data: { backed_up: ids.length } }
}

/**
 * Step 2 of the rebuild: insert the approved proposals.
 * Each insert fires the trigger -> updates the invoice's paid_amount + status.
 * ADMIN ONLY. Returns how many allocation rows were inserted.
 */
export async function commitAllocationRebuild(
  proposals: AllocationProposal[],
): Promise<ActionResult<{ inserted: number }>> {
  const guard = await requirePermission('settings.manage_company')
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!proposals.length) return { ok: true, data: { inserted: 0 } }

  const admin = createAdminClient()

  const batchSize = 200
  let inserted = 0
  for (let i = 0; i < proposals.length; i += batchSize) {
    const batch = proposals.slice(i, i + batchSize)
    const { error } = await admin.from('cashbook_invoice_allocations').insert(batch)
    if (error) return { ok: false, error: error.message }
    inserted += batch.length
  }

  revalidatePath(REVALIDATE)
  return { ok: true, data: { inserted } }
}

/**
 * Fetch all data needed for the client-matching + allocation rebuild workflow.
 * Returns entries (with invoice client link), invoices (with INR balances),
 * and the full clients list for the matching engine.
 * ADMIN ONLY.
 */
export async function fetchRebuildData(): Promise<ActionResult<{
  entries: any[]
  invoices: any[]
  clients: any[]
}>> {
  const guard = await requireReadPermission('settings.manage_company')
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()

  const [entriesRes, invoicesRes, clientsRes] = await Promise.all([
    // Include invoice_id + the invoice's client_id so the matcher can derive
    // client from an import-time invoice link even when client_id is not set.
    admin
      .from('cashbook_entries')
      .select('id, entry_date, description, reference, amount_inr, currency, client_id, invoice_id, invoice:invoices(client_id)')
      .eq('type', 'inflow')
      .is('deleted_at', null)
      .order('entry_date', { ascending: true }),
    admin
      .from('invoices')
      .select('id, invoice_number, issue_date, due_date, currency, total_amount, paid_amount, total_amount_inr, paid_amount_inr, client_id, client:clients(id, name)')
      .not('status', 'in', '("cancelled","bad_debt")')
      .order('issue_date', { ascending: true }),
    admin
      .from('clients')
      .select('id, name, code')
      .eq('is_active', true)
      .order('name'),
  ])

  if (entriesRes.error) return { ok: false, error: entriesRes.error.message }
  if (invoicesRes.error) return { ok: false, error: invoicesRes.error.message }

  return {
    ok: true,
    data: {
      entries: entriesRes.data || [],
      invoices: invoicesRes.data || [],
      clients: clientsRes.data || [],
    },
  }
}

/**
 * Persist client_id tags to cashbook_entries after the manual review phase.
 * ADMIN ONLY.
 */
export async function saveClientTags(
  tags: { entry_id: string; client_id: string }[],
): Promise<ActionResult<{ saved: number }>> {
  const guard = await requirePermission('settings.manage_company')
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!tags.length) return { ok: true, data: { saved: 0 } }

  const admin = createAdminClient()
  let saved = 0
  for (const t of tags) {
    const { error } = await admin
      .from('cashbook_entries')
      .update({ client_id: t.client_id })
      .eq('id', t.entry_id)
    if (error) return { ok: false, error: error.message }
    saved++
  }

  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/advertising')
  revalidatePath('/dashboard/advertising/funds')
  return { ok: true, data: { saved } }
}

// ─── Live FX rate sync ────────────────────────────────────────────────────────

/**
 * Fetch the live rate for a single foreign currency from the FX API.
 * Also upserts it to exchange_rates so Settings → Exchange Rates stays fresh.
 * Returns the new rate_to_inr value and the API's rate date.
 */
export async function fetchLiveRate(
  currency: string,
): Promise<ActionResult<{ rate: number; rateDate: string }>> {
  const guard = await requirePermission(PERMS.CASHBOOK_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const fetched = await fetchRates()
  if (!fetched.ok || !fetched.rates) {
    return { ok: false, error: fetched.error || 'Failed to fetch live rates' }
  }

  const rate = fetched.rates[currency.toUpperCase()]
  if (typeof rate !== 'number' || rate <= 0) {
    return { ok: false, error: `No live rate available for ${currency}` }
  }

  const rateDate = fetched.rateDate ?? todayISO()

  // Persist so Settings / exchange_rates table stays current.
  const admin = createAdminClient()
  await admin.from('exchange_rates').upsert(
    { currency, rate_to_inr: rate, rate_source: 'api', rate_date: rateDate, last_updated: new Date().toISOString() },
    { onConflict: 'currency' },
  )

  revalidatePath(REVALIDATE)
  return { ok: true, data: { rate, rateDate } }
}
