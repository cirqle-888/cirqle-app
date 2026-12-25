import Link from 'next/link'
import { NO_ACCOUNT, type BrandAccounts } from '@/lib/brands/accounts'

const inr = (n: number) => `${n < 0 ? '−' : ''}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const monthLabel = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return new Date(y, mo - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
}
const tone = (n: number) => (n < 0 ? 'text-red-500' : 'text-emerald-600 dark:text-emerald-400')
const SECTION_TITLE: Record<string, string> = { revenue: 'Sales and income', cogs: 'Cost of the gifts', opex: 'Running costs', unclassified: 'No category yet' }

const card = 'rounded-xl border border-border bg-card overflow-hidden'
const head = 'border-b border-border px-4 py-3'
const empty = 'px-4 py-6 text-sm text-muted-foreground'
const row = 'flex items-center justify-between gap-3 px-4 py-2 text-sm'

/** A brand's profit and loss and the rest of its accounts. Data in, no reads. */
export function AccountsView({ accounts: a, brandName, since }: { accounts: BrandAccounts; brandName: string; since: string }) {
  const { pnl } = a
  const num = 'px-3 py-2 text-right tabular-nums whitespace-nowrap'
  const kpis: [string, string, string, string][] = [
    ['Sales and income', inr(a.salesInr), '', 'Received, from the Cash Book'],
    ['All costs', inr(a.directInr + a.runningInr), '', a.reusableInr ? `Includes ${inr(a.reusableInr)} of tools you keep` : 'Paid, from the Cash Book'],
    [a.profitInr < 0 ? 'Loss' : 'Profit', inr(Math.abs(a.profitInr)), tone(a.profitInr), 'Income minus all costs'],
    ['Customers still owe', inr(a.owedInr), '', `${a.owed.length} order${a.owed.length === 1 ? '' : 's'} with a balance`],
    ['To pay back', inr(a.toPayBackInr), '', 'Loans and costs others paid'],
  ]
  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-6xl">
      <dl className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {kpis.map(([label, value, cls, hint]) => (
          <div key={label} className="rounded-xl border border-border bg-card px-4 py-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className={`mt-1 text-lg font-semibold tabular-nums ${cls}`}>{value}</dd>
            <dd className="mt-0.5 text-[11px] text-muted-foreground">{hint}</dd>
          </div>
        ))}
      </dl>

      <section className={card} aria-labelledby="pnl-heading">
        <div className={head}>
          <h2 id="pnl-heading" className="text-sm font-semibold">Profit and loss</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Money received and paid for {brandName}, from {since}. Shared company costs are not included.
          </p>
        </div>
        {pnl.sections.length === 0 ? <p className={empty}>No {brandName} entries in the Cash Book yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th scope="col" className="text-left px-4 py-2 font-medium">Item</th>
                  {pnl.months.map(m => <th key={m} scope="col" className="text-right px-3 py-2 font-medium whitespace-nowrap">{monthLabel(m)}</th>)}
                  <th scope="col" className="text-right px-4 py-2 font-medium">Total</th>
                </tr>
              </thead>
              {pnl.sections.map(s => {
                // Costs are stored negative; the statement shows them as amounts.
                const show = (n: number) => inr(n === 0 ? 0 : s.section === 'revenue' ? n : -n)
                return (
                  <tbody key={s.section}>
                    <tr className="bg-muted/40 font-medium">
                      <th scope="row" className="text-left px-4 py-2 font-medium">{SECTION_TITLE[s.section] ?? s.label}</th>
                      {pnl.months.map(m => <td key={m} className={num}>{show(s.byMonth[m] ?? 0)}</td>)}
                      <td className={`${num} pr-4`}>{show(s.totalInr)}</td>
                    </tr>
                    {s.rows.map(r => (
                      <tr key={r.accountCode} className="border-b border-border/50 text-muted-foreground">
                        <td className="pl-8 pr-4 py-2">{r.label}</td>
                        {pnl.months.map(m => <td key={m} className={num}>{r.byMonth[m] != null ? show(r.byMonth[m]) : '—'}</td>)}
                        <td className={`${num} pr-4`}>{show(r.totalInr)}</td>
                      </tr>
                    ))}
                  </tbody>
                )
              })}
              <tfoot>
                <tr className="border-t-2 border-border font-semibold">
                  <th scope="row" className="text-left px-4 py-2.5">Profit or loss</th>
                  {pnl.months.map(m => <td key={m} className={`${num} ${tone(pnl.netByMonth[m] ?? 0)}`}>{inr(pnl.netByMonth[m] ?? 0)}</td>)}
                  <td className={`${num} pr-4 ${tone(pnl.netTotalInr)}`}>{inr(pnl.netTotalInr)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className={card} aria-labelledby="types-heading">
          <div className={head}>
            <h2 id="types-heading" className="text-sm font-semibold">What the costs were for</h2>
            <p className="text-xs text-muted-foreground mt-0.5">From the item lines on each bill.</p>
          </div>
          {a.costTypes.length === 0 ? <p className={empty}>No costs yet.</p> : (
            <ul className="divide-y divide-border">
              {a.costTypes.map(t => <li key={t.label} className={row}><span>{t.label}</span><span className="tabular-nums">{inr(t.totalInr)}</span></li>)}
            </ul>
          )}
        </section>

        <section className={card} aria-labelledby="owed-heading">
          <div className={head}>
            <h2 id="owed-heading" className="text-sm font-semibold">Customers still owe</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              From <Link href="/dashboard/orders" className="underline">Orders</Link>. A payment counts as income once it is in the Cash Book.
            </p>
          </div>
          {a.owed.length === 0 ? <p className={empty}>No balance to collect.</p> : (
            <ul className="divide-y divide-border">
              {a.owed.map(o => (
                <li key={o.id} className={row}>
                  <span className="min-w-0 truncate">{o.order_no} · {o.customer_name}</span>
                  <span className="tabular-nums whitespace-nowrap">{inr(o.dueInr)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={card} aria-labelledby="banks-heading">
          <div className={head}>
            <h2 id="banks-heading" className="text-sm font-semibold">Money by bank account</h2>
            <p className="text-xs text-muted-foreground mt-0.5">What came in minus what was paid. Set the account on each Cash Book entry.</p>
          </div>
          {a.byAccount.length === 0 ? <p className={empty}>No money moved yet.</p> : (
            <ul className="divide-y divide-border">
              {a.byAccount.map(b => (
                <li key={b.label} className={row}>
                  <span className={b.label === NO_ACCOUNT ? 'text-amber-600 dark:text-amber-400' : ''}>{b.label}</span>
                  <span className={`tabular-nums whitespace-nowrap ${tone(b.netInr)}`}>{inr(b.netInr)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={card} aria-labelledby="payback-heading">
          <div className={head}>
            <h2 id="payback-heading" className="text-sm font-semibold">To pay back: {inr(a.toPayBackInr)}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Someone paid for {brandName}, or lent to it: add “Loan Received”. When you pay it back, add “Loan Repaid”.
            </p>
          </div>
          {a.loans.length === 0 ? <p className={empty}>Nothing to pay back.</p> : (
            <ul className="divide-y divide-border">
              {a.loans.map(l => (
                <li key={l.id} className={row}>
                  <span className="min-w-0">{l.date} · {l.label}</span>
                  <span className="tabular-nums whitespace-nowrap">{inr(l.amountInr)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={`${card} lg:col-span-2`} aria-labelledby="capital-heading">
          <div className={head}>
            <h2 id="capital-heading" className="text-sm font-semibold">Money put in or taken out</h2>
            <p className="text-xs text-muted-foreground mt-0.5">Investment and withdrawals. They are not profit or loss.</p>
          </div>
          {a.moneyIn.length === 0 ? <p className={empty}>None recorded. Use the category “Capital Introduced” for an investment.</p> : (
            <ul className="divide-y divide-border">
              {a.moneyIn.map(l => (
                <li key={l.id} className={row}>
                  <span className="min-w-0 truncate">{l.date} · {l.label}</span>
                  <span className={`tabular-nums whitespace-nowrap ${tone(l.amountInr)}`}>{inr(l.amountInr)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}
