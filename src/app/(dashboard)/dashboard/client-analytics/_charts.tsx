'use client'

// Recharts is ~95 KB min+gz. Pulled in lazily via next/dynamic from
// client-analytics-client.tsx, so the page's controls and figures draw without
// waiting for it.

import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend,
} from 'recharts'
import type { MultiRow } from '@/lib/analytics/client-series'

const TOOLTIP_STYLE = {
  contentStyle: {
    background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8,
    fontSize: 11, boxShadow: '0 4px 12px rgba(0,0,0,0.12)',
  },
  labelStyle: { color: 'var(--muted-foreground)' },
  wrapperStyle: { zIndex: 50 },
}

// ── One line per picked client; the period before as a dashed twin ──────────
export function ClientTrendLines({
  rows, lines, compare, money, fmt,
}: {
  /** alignClientSeries output: `c_<id>` this period, `p_<id>` the one before. */
  rows: MultiRow[]
  lines: { id: string; name: string; colour: string }[]
  compare: boolean
  /** The metric is an amount in rupees (shortens the axis to ₹12k). */
  money: boolean
  fmt: (n: number) => string
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--muted-foreground)' }} minTickGap={16} />
        <YAxis tick={{ fontSize: 10, fill: 'var(--muted-foreground)' }} width={56}
          tickFormatter={(v: number) => money
            ? '₹' + (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v)) : String(v)} />
        <Tooltip {...TOOLTIP_STYLE} formatter={(v: unknown) => fmt(Number(v ?? 0))} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {lines.map(s => (
          <Line key={`c_${s.id}`} type="monotone" dataKey={`c_${s.id}`} name={s.name}
            stroke={s.colour} strokeWidth={2} dot={false} connectNulls />
        ))}
        {compare && lines.map(s => (
          <Line key={`p_${s.id}`} type="monotone" dataKey={`p_${s.id}`} name={`${s.name} (prev)`}
            stroke={s.colour} strokeWidth={1.5} strokeDasharray="4 3" dot={false} connectNulls opacity={0.55} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  )
}
