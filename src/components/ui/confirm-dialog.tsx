'use client'

import React, { useEffect, useId, useState, useRef } from 'react'
import { useDialogFocus } from '@/lib/hooks/use-dialog-focus'
import { useScrollGuard } from '@/lib/ui/use-scroll-guard'
import { useBackClose } from '@/lib/mobile/back-stack'

export interface ConfirmModalProps {
  title: string
  body: string
  confirmLabel: string
  danger?: boolean
  /**
   * When set, the confirm button stays disabled until the user types this
   * exact text. For actions that destroy data irreversibly — where the cost of
   * a mis-click is not a corrected mistake but a lost record — and especially
   * where the destructive button sits next to a benign one.
   *
   * Optional, so every existing caller keeps its single-click behaviour.
   */
  requireTypedText?: string
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  title, body, confirmLabel, danger, requireTypedText, onConfirm, onCancel,
}: ConfirmModalProps) {
  const [typed, setTyped] = useState('')
  // Trap Tab inside the dialog and hand focus back on close. Neither happened
  // before: Tab walked into the page behind the confirmation, and closing one
  // left keyboard users at <body>. `danger` dialogs focus the container, so a
  // held Enter cannot complete a destructive action.
  const panelRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  useScrollGuard(rootRef)
  useDialogFocus(panelRef, { isConfirmation: !!danger || !!requireTypedText })
  // The phone's Back button is "Cancel", as on any phone dialog.
  useBackClose(true, onCancel)
  // Trailing whitespace from a paste or an autocorrected space should not be
  // the thing standing between someone and a deliberate action.
  const unlocked = !requireTypedText || typed.trim() === requireTypedText.trim()
  const titleId = useId()
  const bodyId = useId()
  const inputId = useId()

  // Escape is "Cancel". Capture phase and stopped here: when this question sits
  // on top of a form, the form's ModalOverlay also listens for Escape on the
  // document and used to close instead, dropping what had been typed in it.
  const onCancelRef = useRef(onCancel)
  useEffect(() => { onCancelRef.current = onCancel })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onCancelRef.current()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])

  // One confirm per second. A double-click ran the action twice wherever the
  // caller keeps the dialog open while it works. A time window, not a latch,
  // so an action that failed can be confirmed again.
  const lastConfirmRef = useRef(0)
  const confirmOnce = () => {
    const now = Date.now()
    if (now - lastConfirmRef.current < 1000) return
    lastConfirmRef.current = now
    onConfirm()
  }

  return (
    <div ref={rootRef} className="fixed inset-0 z-[100] bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in"
      onMouseDown={e => { if (e.target === e.currentTarget) onCancel() }}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className="bg-background rounded-xl shadow-2xl p-6 max-w-sm w-full animate-in zoom-in-95 focus:outline-none"
      >
        <h3 id={titleId} className="font-semibold text-sm mb-2">{title}</h3>
        <p id={bodyId} className="text-sm text-muted-foreground mb-5 leading-relaxed">{body}</p>

        {requireTypedText && (
          <div className="mb-5">
            <label htmlFor={inputId} className="block text-xs text-muted-foreground mb-1.5">
              Type <span className="font-semibold text-foreground">{requireTypedText}</span> to confirm
            </label>
            <input
              id={inputId}
              autoFocus
              value={typed}
              onChange={e => setTyped(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && unlocked) confirmOnce() }}
              className="w-full bg-secondary border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20"
              placeholder={requireTypedText}
            />
          </div>
        )}

        <div className="flex justify-end gap-3">
          <button onClick={onCancel}
            className="px-4 py-2 text-sm font-medium hover:bg-muted rounded-md transition-colors">
            Cancel
          </button>
          <button onClick={confirmOnce} disabled={!unlocked}
            className={`px-4 py-2 text-sm font-medium text-white rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
              danger
                ? 'bg-red-600 hover:bg-red-700'
                : 'bg-primary hover:bg-primary/90'
            }`}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
