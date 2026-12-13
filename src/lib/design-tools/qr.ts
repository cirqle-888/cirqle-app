/**
 * Design Tools → QR code: what each kind of QR code encodes.
 *
 * Pure strings only; drawing is done by the `qrcode` package in the browser.
 * The kinds are the ones a Kerala shop's flyer actually needs: a link, a
 * WhatsApp chat that opens with a message typed in, a phone call, a UPI
 * payment and the shop's Wi-Fi.
 */

export type QrKind = 'link' | 'whatsapp' | 'phone' | 'upi' | 'wifi' | 'text'

export const QR_KINDS: { id: QrKind; label: string }[] = [
  { id: 'link', label: 'Link' },
  { id: 'whatsapp', label: 'WhatsApp chat' },
  { id: 'phone', label: 'Phone call' },
  { id: 'upi', label: 'UPI payment' },
  { id: 'wifi', label: 'Wi-Fi' },
  { id: 'text', label: 'Plain text' },
]

export interface QrInput {
  url?: string
  phone?: string
  message?: string
  upiId?: string
  payee?: string
  amount?: string
  note?: string
  ssid?: string
  password?: string
  security?: 'WPA' | 'WEP' | 'nopass'
  text?: string
}

/** What to encode, or the reason it cannot be made yet. */
export type QrPayload = { ok: true; data: string } | { ok: false; error: string }

/**
 * A phone number as digits with the country code. A 10-digit Indian mobile
 * (with or without a leading 0) gets 91 in front; anything already longer is
 * taken as written.
 */
export function phoneDigits(raw: string | undefined): string {
  let d = (raw || '').replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (d.length === 10) d = '91' + d
  return d
}

/** A link with https:// added when it was typed without one. */
export function normaliseUrl(raw: string | undefined): string {
  const v = (raw || '').trim()
  if (!v) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return v
  return 'https://' + v
}

/** Wi-Fi QR fields escape \ ; , : and " with a backslash. */
const wifiEscape = (s: string) => s.replace(/([\\;,:"])/g, '\\$1')

/** UPI ids look like name@bank. */
export const isUpiId = (v: string) => /^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,63}$/i.test(v.trim())

export function qrPayload(kind: QrKind, input: QrInput): QrPayload {
  switch (kind) {
    case 'link': {
      const url = normaliseUrl(input.url)
      if (!url) return { ok: false, error: 'Type the link.' }
      return { ok: true, data: url }
    }
    case 'whatsapp': {
      const d = phoneDigits(input.phone)
      if (d.length < 11 || d.length > 15) return { ok: false, error: 'Type the WhatsApp number with the country code, or a 10-digit Indian number.' }
      const msg = (input.message || '').trim()
      return { ok: true, data: `https://wa.me/${d}${msg ? '?text=' + encodeURIComponent(msg) : ''}` }
    }
    case 'phone': {
      const d = phoneDigits(input.phone)
      if (d.length < 11 || d.length > 15) return { ok: false, error: 'Type the phone number with the country code, or a 10-digit Indian number.' }
      return { ok: true, data: `tel:+${d}` }
    }
    case 'upi': {
      const pa = (input.upiId || '').trim()
      if (!isUpiId(pa)) return { ok: false, error: 'Type a UPI id like shopname@okaxis.' }
      const params = new URLSearchParams({ pa })
      const pn = (input.payee || '').trim()
      if (pn) params.set('pn', pn)
      const am = (input.amount || '').trim()
      if (am) {
        const n = Number(am)
        if (!Number.isFinite(n) || n <= 0) return { ok: false, error: 'The amount must be a number above 0, or left empty.' }
        params.set('am', n.toFixed(2))
      }
      params.set('cu', 'INR')
      const tn = (input.note || '').trim()
      if (tn) params.set('tn', tn)
      // URLSearchParams writes spaces as "+"; UPI apps expect %20.
      return { ok: true, data: 'upi://pay?' + params.toString().replace(/\+/g, '%20') }
    }
    case 'wifi': {
      const ssid = (input.ssid || '').trim()
      if (!ssid) return { ok: false, error: 'Type the Wi-Fi name.' }
      const sec = input.security || 'WPA'
      const pass = input.password || ''
      if (sec !== 'nopass' && !pass) return { ok: false, error: 'Type the Wi-Fi password, or choose "No password".' }
      return { ok: true, data: `WIFI:T:${sec};S:${wifiEscape(ssid)};${sec === 'nopass' ? '' : `P:${wifiEscape(pass)};`};` }
    }
    case 'text': {
      const t = (input.text || '').trim()
      if (!t) return { ok: false, error: 'Type the text.' }
      return { ok: true, data: t }
    }
  }
}

/** A file name for the download: kind plus a short readable part. */
export function qrFileName(kind: QrKind, input: QrInput): string {
  const part = (kind === 'link' ? input.url : kind === 'wifi' ? input.ssid : kind === 'upi' ? input.upiId : kind === 'text' ? input.text : input.phone) || ''
  const slug = part.toLowerCase().replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
  return `qr-${kind}${slug ? '-' + slug : ''}`
}
