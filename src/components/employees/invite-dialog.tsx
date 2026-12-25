'use client'

import { useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { useDialogFocus } from '@/lib/hooks/use-dialog-focus'
import { useBackClose } from '@/lib/mobile/back-stack'
import { expiryLabel, btn } from './bits'

/**
 * Shows a freshly prepared invitation link once, with an explicit Copy. The
 * link is never stored in the page or preloaded for the directory; closing
 * this drops it. Cirqle does not send it: the person shares it themselves.
 */
export function InviteLinkDialog({ cqid, url, expiresAt, onClose }: { cqid: string; url: string; expiresAt: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useDialogFocus(panel, { isConfirmation: false })
  useBackClose(true, onClose)
  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="invite-title" tabIndex={-1}
        className="w-full max-w-md rounded-t-2xl bg-background p-5 shadow-2xl focus:outline-none sm:rounded-2xl">
        <h3 id="invite-title" className="text-sm font-semibold">Invitation for {cqid} is ready</h3>
        <p className="mt-1 text-xs text-muted-foreground">{expiryLabel(expiresAt)}. Share it yourself; Cirqle does not email or WhatsApp it. Making a new link stops this one working.</p>
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-2">
          <code className="min-w-0 flex-1 truncate text-xs">{url}</code>
          <button type="button" className={btn.primary} onClick={() => { void navigator.clipboard?.writeText(url).then(() => setCopied(true)) }}>
            {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>
        <div className="mt-5 flex justify-end">
          <button type="button" className={btn.secondary} onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  )
}
