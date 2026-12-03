'use client'

/** Pick what a swipe on a message does, each direction separately. Kept on this device. */
import { ArrowLeft, ArrowRight, X } from 'lucide-react'
import { ModalOverlay } from '@/components/ui/modal-overlay'
import { SWIPE_ACTIONS, type SwipeActionId, type SwipeActions } from '@/lib/chat/swipe-actions'

export function SwipeActionsDialog({ value, onChange, onClose }: {
  value: SwipeActions
  onChange: (next: SwipeActions) => void
  onClose: () => void
}) {
  const column = (dir: 'right' | 'left') => (
    <div className="min-w-0 flex-1">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {dir === 'right' ? <ArrowRight className="h-3.5 w-3.5" /> : <ArrowLeft className="h-3.5 w-3.5" />}
        {dir === 'right' ? 'Swipe right' : 'Swipe left'}
      </p>
      <div role="radiogroup" aria-label={dir === 'right' ? 'Swipe right does' : 'Swipe left does'} className="space-y-1">
        {SWIPE_ACTIONS.map(a => {
          const on = value[dir] === a.id
          return (
            <button key={a.id} type="button" role="radio" aria-checked={on}
              onClick={() => onChange({ ...value, [dir]: a.id as SwipeActionId })}
              className={`block w-full rounded-lg px-3 py-1.5 text-left text-sm ${on ? 'bg-violet-600 text-white' : 'hover:bg-muted'}`}>
              <span className="block font-medium">{a.label}</span>
              <span className={`block text-[11px] ${on ? 'text-white/80' : 'text-muted-foreground'}`}>{a.hint}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
  return (
    <ModalOverlay onClose={onClose} sheetOnMobile>
      <div className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <div>
            <h2 className="text-sm font-semibold">Swipe actions</h2>
            <p className="text-xs text-muted-foreground">What a sideways swipe on a message does. Saved on this device.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex min-h-0 flex-1 gap-4 overflow-y-auto px-5 py-4">
          {column('right')}
          {column('left')}
        </div>
      </div>
    </ModalOverlay>
  )
}
