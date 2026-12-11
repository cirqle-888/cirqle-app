'use client'
/* eslint-disable @next/next/no-img-element -- blob: and data: pictures made in the browser; nothing for next/image to optimise */

import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { Download, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import AppSelect from '@/components/ui/app-select'
import { QR_KINDS, qrPayload, qrFileName, type QrKind, type QrInput } from '@/lib/design-tools/qr'
import { INPUT, AREA, PANEL, Field, download, copyText } from './shared'

const LEVELS = [
  { id: 'M', label: 'Normal' },
  { id: 'Q', label: 'Strong (for print)' },
  { id: 'H', label: 'Strongest (logo on top)' },
] as const

export default function QrTool() {
  const [kind, setKind] = useState<QrKind>('whatsapp')
  const [input, setInput] = useState<QrInput>({ security: 'WPA' })
  const [dark, setDark] = useState('#000000')
  const [light, setLight] = useState('#FFFFFF')
  const [level, setLevel] = useState<'M' | 'Q' | 'H'>('Q')
  // The picture of the code, tagged with what it encodes, so a stale one is never shown.
  const [made, setMade] = useState<{ key: string; url: string }>({ key: '', url: '' })
  const [copied, setCopied] = useState(false)
  const set = (k: keyof QrInput) => (e: { target: { value: string } }) => setInput(v => ({ ...v, [k]: e.target.value }))

  const payload = useMemo(() => qrPayload(kind, input), [kind, input])

  const key = payload.ok ? [payload.data, level, dark, light].join('|') : ''
  const png = key && made.key === key ? made.url : ''

  useEffect(() => {
    if (!payload.ok) return
    let live = true
    QRCode.toDataURL(payload.data, { errorCorrectionLevel: level, margin: 2, width: 1024, color: { dark, light } })
      .then(url => { if (live) setMade({ key, url }) })
      .catch(() => { if (live) setMade({ key, url: '' }) })
    return () => { live = false }
  }, [payload, key, level, dark, light])

  const saveSvg = async () => {
    if (!payload.ok) return
    const svg = await QRCode.toString(payload.data, { type: 'svg', errorCorrectionLevel: level, margin: 2, color: { dark, light } })
    download(new Blob([svg], { type: 'image/svg+xml' }), qrFileName(kind, input) + '.svg')
  }

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_320px]">
      <div className={PANEL + ' space-y-3'}>
        <Field label="What the QR code opens">
          <AppSelect value={kind} onChange={e => setKind(e.target.value as QrKind)} aria-label="QR code type">
            {QR_KINDS.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}
          </AppSelect>
        </Field>

        {kind === 'link' && <Field label="Link"><input className={INPUT} value={input.url || ''} onChange={set('url')} placeholder="cirqle.work or a Google review link" /></Field>}
        {(kind === 'whatsapp' || kind === 'phone') && (
          <Field label="Phone number" hint="A 10-digit Indian number gets +91 added.">
            <input className={INPUT} inputMode="tel" value={input.phone || ''} onChange={set('phone')} placeholder="98470 12345" />
          </Field>
        )}
        {kind === 'whatsapp' && (
          <Field label="Message typed in for them (optional)" hint="Name the offer, so the shop knows which flyer brought the customer.">
            <textarea className={AREA} rows={2} value={input.message || ''} onChange={set('message')} placeholder="Hi, I saw the Onam offer flyer" />
          </Field>
        )}
        {kind === 'upi' && (
          <>
            <Field label="UPI id"><input className={INPUT} value={input.upiId || ''} onChange={set('upiId')} placeholder="shopname@okaxis" /></Field>
            <Field label="Name shown to the payer (optional)"><input className={INPUT} value={input.payee || ''} onChange={set('payee')} placeholder="Sea Star Hypermarket" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount in ₹ (optional)" hint="Leave empty to let them type it."><input className={INPUT} inputMode="decimal" value={input.amount || ''} onChange={set('amount')} /></Field>
              <Field label="Note (optional)"><input className={INPUT} value={input.note || ''} onChange={set('note')} placeholder="Advance for order" /></Field>
            </div>
          </>
        )}
        {kind === 'wifi' && (
          <>
            <Field label="Wi-Fi name"><input className={INPUT} value={input.ssid || ''} onChange={set('ssid')} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Security">
                <AppSelect value={input.security || 'WPA'} onChange={e => setInput(v => ({ ...v, security: e.target.value as QrInput['security'] }))} aria-label="Security">
                  <option value="WPA">WPA / WPA2</option>
                  <option value="WEP">WEP</option>
                  <option value="nopass">No password</option>
                </AppSelect>
              </Field>
              {input.security !== 'nopass' && <Field label="Password"><input className={INPUT} value={input.password || ''} onChange={set('password')} /></Field>}
            </div>
          </>
        )}
        {kind === 'text' && <Field label="Text"><textarea className={AREA} rows={3} value={input.text || ''} onChange={set('text')} /></Field>}

        <div className="grid grid-cols-3 gap-3 pt-1">
          <Field label="Dots"><input type="color" className="h-9 w-full rounded-lg border border-border bg-secondary" value={dark} onChange={e => setDark(e.target.value)} /></Field>
          <Field label="Background"><input type="color" className="h-9 w-full rounded-lg border border-border bg-secondary" value={light} onChange={e => setLight(e.target.value)} /></Field>
          <Field label="Strength">
            <AppSelect value={level} onChange={e => setLevel(e.target.value as 'M' | 'Q' | 'H')} aria-label="Error correction">
              {LEVELS.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </AppSelect>
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">Keep the dots darker than the background, and print it at least 2.5 cm wide. Scan it with a phone before sending to print.</p>
      </div>

      <div className={PANEL + ' flex flex-col items-center gap-3'}>
        {png
          ? <img src={png} alt="QR code preview" className="w-full max-w-[260px] aspect-square rounded-lg border border-border" />
          : <div className="w-full max-w-[260px] aspect-square rounded-lg border border-dashed border-border grid place-items-center text-sm text-muted-foreground p-4 text-center">{payload.ok ? 'Making…' : payload.error}</div>}
        {payload.ok && <p className="text-xs text-muted-foreground break-all text-center">{payload.data}</p>}
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="sm" disabled={!png} onClick={() => download(png, qrFileName(kind, input) + '.png')}><Download className="w-4 h-4 mr-1.5" /> PNG</Button>
          <Button size="sm" variant="outline" disabled={!payload.ok} onClick={saveSvg}><Download className="w-4 h-4 mr-1.5" /> SVG for print</Button>
          <Button size="sm" variant="outline" disabled={!payload.ok} onClick={async () => { if (payload.ok && await copyText(payload.data)) { setCopied(true); setTimeout(() => setCopied(false), 1500) } }}>
            <Copy className="w-4 h-4 mr-1.5" /> {copied ? 'Copied' : 'Copy link'}
          </Button>
        </div>
      </div>
    </div>
  )
}
