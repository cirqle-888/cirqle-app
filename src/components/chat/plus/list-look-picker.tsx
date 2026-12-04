'use client'

/**
 * "Chat list style" — pick one of the six glass looks (or a classic one),
 * tune the glass, and see it live: every change applies to the list straight
 * away and is kept on this device.
 */
import { Check, RotateCcw, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import {
  CLASSIC_LOOKS, DEFAULT_GLASS_PREFS, DEFAULT_LIST_LOOK, GLASS_MODES, GLASS_OPACITY_MAX, GLASS_OPACITY_MIN, GLASS_OPACITY_STEP,
  glassModeOf, type GlassModeMeta, type GlassPrefs, type ListLook,
} from '@/lib/chat/list-look'

export function ListLookPicker({ look, prefs, onLook, onPrefs, onClose }: {
  look: ListLook
  prefs: GlassPrefs
  onLook: (look: ListLook) => void
  onPrefs: (prefs: GlassPrefs) => void
  onClose: () => void
}) {
  const glass = glassModeOf(look) !== null
  const isDefault = look === DEFAULT_LIST_LOOK && prefs.opacity === DEFAULT_GLASS_PREFS.opacity && prefs.solid === DEFAULT_GLASS_PREFS.solid
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <section aria-label="Chat list style"
        className="max-h-[88dvh] w-full overflow-y-auto rounded-t-2xl border border-border bg-background p-4 sm:w-[34rem] sm:rounded-2xl">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="font-semibold">Chat list style</h2>
            <p className="text-xs text-muted-foreground">Changes show straight away and stay on this device.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Glass</p>
        <div role="radiogroup" aria-label="Glass look" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {GLASS_MODES.map(m => (
            <GlassCard key={m.id} mode={m} selected={look === `glass-${m.id}`} onPick={() => onLook(`glass-${m.id}`)} />
          ))}
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">In dark mode every glass look turns to Smoked Glass, so it sits well beside a dark chat.</p>

        <p className="mb-2 mt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Classic</p>
        <div role="radiogroup" aria-label="Classic look" className="grid grid-cols-3 gap-2">
          {CLASSIC_LOOKS.map(l => {
            const on = look === l.id
            return (
              <button key={l.id} type="button" role="radio" aria-checked={on} onClick={() => onLook(l.id)}
                className={`flex items-center justify-between gap-1 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${on ? 'border-primary bg-primary/10 font-semibold text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}>
                <span className="truncate">{l.label}</span>
                {on && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
              </button>
            )
          })}
        </div>

        <fieldset disabled={!glass} className="mt-4 space-y-3 rounded-xl border border-border p-3 disabled:opacity-50">
          <legend className="px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Fine-tune the glass</legend>
          <label className="block">
            <span className="flex items-center justify-between text-sm">
              Glass opacity <span className="tabular-nums text-xs text-muted-foreground">{prefs.opacity}%</span>
            </span>
            <input type="range" min={GLASS_OPACITY_MIN} max={GLASS_OPACITY_MAX} step={GLASS_OPACITY_STEP} value={prefs.opacity}
              onChange={e => onPrefs({ ...prefs, opacity: Number(e.target.value) })}
              aria-label="Glass opacity" className="mt-1 w-full accent-primary" />
            <span className="flex justify-between text-[10px] text-muted-foreground"><span>More see-through</span><span>More solid</span></span>
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
            <span>
              Reduced transparency
              <span className="block text-xs text-muted-foreground">An almost solid panel — easiest to read.</span>
            </span>
            <input type="checkbox" role="switch" checked={prefs.solid} onChange={e => onPrefs({ ...prefs, solid: e.target.checked })}
              className="h-5 w-9 shrink-0 cursor-pointer accent-primary" />
          </label>
        </fieldset>

        <div className="mt-4 flex items-center justify-between">
          <button type="button" disabled={isDefault} onClick={() => { onLook(DEFAULT_LIST_LOOK); onPrefs(DEFAULT_GLASS_PREFS) }}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40">
            <RotateCcw className="h-3.5 w-3.5" /> Reset to default
          </button>
          <button type="button" onClick={onClose} className="rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90">Done</button>
        </div>
      </section>
    </ModalOverlay>
  )
}

/** A miniature of the look: its atmosphere, a glass capsule with an accent avatar and two text lines. */
function GlassCard({ mode, selected, onPick }: { mode: GlassModeMeta; selected: boolean; onPick: () => void }) {
  const [a1, a2, a3] = mode.ambient
  const dark = !!mode.dark
  return (
    <button type="button" role="radio" aria-checked={selected} onClick={onPick} title={mode.hint}
      className={`group overflow-hidden rounded-2xl border text-left transition-[box-shadow,transform] duration-200 active:scale-[0.98] ${selected ? 'border-primary shadow-[0_0_0_2px_var(--color-primary)]' : 'border-border hover:shadow-md'}`}>
      <span aria-hidden className="relative block h-20"
        style={{ backgroundColor: a1, backgroundImage: `radial-gradient(70% 60% at 10% 0%, ${a3}, transparent 72%), radial-gradient(70% 60% at 100% 100%, ${a2}, transparent 72%), linear-gradient(135deg, ${a1}, ${a2} 55%, ${a3})` }}>
        <span className="absolute inset-x-3 top-1/2 flex -translate-y-1/2 items-center gap-2 rounded-[18px] border px-2.5 py-2"
          style={dark
            ? { background: 'linear-gradient(155deg, #c9aaff35, #ffffff09)', borderColor: '#d1bbff66', boxShadow: 'inset 0 1px 1px #d3bdff65, 0 4px 16px #00000033' }
            : { background: 'linear-gradient(155deg, #ffffffb5, #ffffff30)', borderColor: '#ffffffa0', boxShadow: 'inset 0 2px 2px #ffffff, inset 0 -2px 3px #ffffff77, 0 5px 12px #5445a42a' }}>
          <span className="h-5 w-5 shrink-0 rounded-full" style={{ background: mode.accent, boxShadow: `0 0 6px ${mode.accent}88` }} />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="h-1.5 w-4/5 rounded-full" style={{ background: dark ? '#f4eeffcc' : '#29243ebb' }} />
            <span className="h-1.5 w-1/2 rounded-full" style={{ background: dark ? '#c9c1df88' : '#625c7977' }} />
          </span>
        </span>
      </span>
      <span className="flex items-center justify-between gap-1 px-2.5 py-2">
        <span className="min-w-0">
          <span className="block truncate text-xs font-semibold">{mode.label}</span>
          <span className="block truncate text-[10px] text-muted-foreground">{mode.hint}</span>
        </span>
        {selected && <Check className="h-4 w-4 shrink-0 text-primary" />}
      </span>
    </button>
  )
}
