'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { CheckCircle2, AlertTriangle, XCircle, Wand2 } from 'lucide-react'
import { checkCaption, HOOK_LIMIT, type CheckLevel } from '@/lib/design-tools/caption-check'
import { PANEL, AREA } from './shared'

const ICON: Record<CheckLevel, { Icon: typeof CheckCircle2; cls: string }> = {
  good: { Icon: CheckCircle2, cls: 'text-emerald-600 dark:text-emerald-400' },
  warn: { Icon: AlertTriangle, cls: 'text-amber-600 dark:text-amber-400' },
  bad: { Icon: XCircle, cls: 'text-red-600 dark:text-red-400' },
}

const SAMPLE = 'Onam offer: 1 kg basmati at ₹99 till Sunday\n\nOrder on WhatsApp 98470 12345 or visit us near the bus stand.\n#kondotty #onamoffer #supermarket'

export default function CaptionTool() {
  const [text, setText] = useState(SAMPLE)
  const r = useMemo(() => checkCaption(text), [text])
  const tone = r.score >= 80 ? 'text-emerald-600 dark:text-emerald-400' : r.score >= 55 ? 'text-amber-600 dark:text-amber-400' : 'text-red-600 dark:text-red-400'
  const order: Record<CheckLevel, number> = { bad: 0, warn: 1, good: 2 }
  const checks = [...r.checks].sort((a, b) => order[a.level] - order[b.level])

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className={PANEL + ' space-y-2'}>
        <label className="block text-xs font-medium text-muted-foreground" htmlFor="caption">Caption (English, Manglish or Malayalam)</label>
        <textarea id="caption" className={AREA + ' min-h-56'} value={text} onChange={e => setText(e.target.value)} />
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span>{r.words} words</span>
          <span>{r.chars} characters</span>
          <span>First line {r.hook.length}/{HOOK_LIMIT}</span>
          <span>{r.hashtags.length} hashtags</span>
        </div>
      </div>

      <div className={PANEL}>
        <div className="flex items-baseline gap-2 mb-3">
          <span className={`text-4xl font-bold tabular-nums ${tone}`}>{r.score}</span>
          <span className="text-sm text-muted-foreground">out of 100</span>
        </div>
        <ul className="space-y-2.5">
          {checks.map(c => {
            const { Icon, cls } = ICON[c.level]
            return (
              <li key={c.id} className="flex gap-2.5">
                <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${cls}`} />
                <div>
                  <p className="text-sm font-medium">{c.label}</p>
                  <p className="text-xs text-muted-foreground">{c.detail}</p>
                </div>
              </li>
            )
          })}
        </ul>
        <div className="mt-4 pt-3 border-t border-border flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <Link href="/dashboard/prompt-studio?template=fix-humanize" className="inline-flex items-center gap-1 text-primary hover:underline"><Wand2 className="w-3.5 h-3.5" /> Make it sound human</Link>
          <Link href="/dashboard/prompt-studio?template=agency-reel-hooks" className="inline-flex items-center gap-1 text-primary hover:underline"><Wand2 className="w-3.5 h-3.5" /> Stronger hooks</Link>
        </div>
      </div>
    </div>
  )
}
