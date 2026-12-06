'use client'

// Recharts is ~95 KB min+gz. Pulled in lazily via next/dynamic from
// campaign-review-tools.tsx, so opening an advertising project no longer ships
// it up front — only when the review panel has spend to draw.

import { LineChart, Line, XAxis, YAxis, Tooltip, ReferenceLine, ResponsiveContainer } from 'recharts'

// ── Daily spend, with a marker on each day a campaign change was logged ─────
export function CampaignSpendChart({
  metrics, annotations,
}: {
  metrics: { metric_date: string; spend: number }[]
  annotations: { id: string; occurred_on: string; kind: string }[]
}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={metrics}>
        <XAxis dataKey="metric_date" />
        <YAxis />
        <Tooltip />
        <Line dataKey="spend" stroke="#7c3aed" dot={false} />
        {annotations.filter(a => metrics.some(m => m.metric_date === a.occurred_on)).map(a => (
          <ReferenceLine key={a.id} x={a.occurred_on} stroke="#f59e0b" label={a.kind} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  )
}
