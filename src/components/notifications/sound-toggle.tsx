'use client'

/**
 * <SoundToggle> — mute/unmute the app-wide notification sound and pick which
 * sound plays (device-local, stored in localStorage). Sits beside <PushToggle>
 * in the bell dropdown. Changing anything plays the result once so the user
 * hears what they chose. The "Custom" option only appears when the workspace
 * ships a file at /sounds/notification.mp3 (see public/sounds/README.md).
 */

import { useEffect, useState } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import {
  CHIME_PREF_EVENT, CUSTOM_SOUND_URL, DEFAULT_SOUND, SOUND_OPTIONS, type NotifyVolume, type SoundName,
  getSoundName, getVolume, isChimeEnabled, isRinging, playAlert, playChime, setChimeEnabled, setSoundName, setVolume, stopRinging,
} from '@/lib/notifications/chime'
import { ALERT_LABEL, type AlertKind } from '@/lib/notifications/alert-kinds'
import Select from '@/components/ui/select'

export function SoundToggle({ className = '', children }: { className?: string; children?: React.ReactNode }) {
  const [on, setOn] = useState(true)
  const [sound, setSound] = useState<SoundName>(DEFAULT_SOUND)
  const [hasCustom, setHasCustom] = useState(false)
  const [volume, setVol] = useState<NotifyVolume>('normal')
  const [ringing, setRinging] = useState(false)

  useEffect(() => {
    // Deferred — no sync setState in an effect body (react-compiler lint rule).
    const t = setTimeout(() => { setOn(isChimeEnabled()); setSound(getSoundName()); setVol(getVolume()) }, 0)
    const onPref = () => { setOn(isChimeEnabled()); setSound(getSoundName()); setVol(getVolume()) }
    window.addEventListener(CHIME_PREF_EVENT, onPref)
    // Offer "Custom" only when the workspace actually ships the file.
    fetch(CUSTOM_SOUND_URL, { method: 'HEAD' })
      .then(r => setHasCustom(r.ok))
      .catch(() => setHasCustom(false))
    return () => { clearTimeout(t); window.removeEventListener(CHIME_PREF_EVENT, onPref) }
  }, [])

  const toggle = () => {
    const next = !on
    setChimeEnabled(next)
    if (next) playChime({ force: true })
  }

  const pick = (name: SoundName) => {
    setSoundName(name)
    playChime({ force: true, sound: name })
  }

  const pickVolume = (v: NotifyVolume) => {
    setVolume(v)
    playChime({ force: true })
  }

  /** Hear the tone one kind of alert makes (a reminder rings; tap again to stop it). */
  const preview = (kind: AlertKind) => {
    if (kind === 'reminder' && isRinging()) { stopRinging(); setRinging(false); return }
    playAlert(kind, { force: true })
    if (kind === 'reminder') {
      setRinging(true)
      // The ring stops itself after REMINDER_RING_MS; put the label back then.
      const poll = setInterval(() => { if (!isRinging()) { setRinging(false); clearInterval(poll) } }, 500)
    }
  }

  const options = SOUND_OPTIONS.filter(o => o.value !== 'custom' || hasCustom)
  const previews: AlertKind[] = ['mention', 'urgent', 'reminder', 'alert']

  // One grid, so every control lines up with the one above it: sound on/off
  // beside push (passed in as `children`), the tone beside the volume, and the
  // four previews as equal chips underneath.
  const chip = 'inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors'
  const field = `${chip} justify-between border-0 bg-muted text-muted-foreground hover:text-foreground focus:outline-none`

  return (
    <div className={`grid grid-cols-2 gap-1.5 [&>[data-push-cell]:empty]:hidden [&:has(>[data-push-cell]:empty)>[data-sound-btn]]:col-span-2 ${className}`}>
      <button
        data-sound-btn
        onClick={toggle}
        title={on ? 'Notification sound on — click to mute' : 'Notification sound muted — click to unmute'}
        className={`${chip} ${on
          ? 'bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/20'
          : 'bg-muted text-muted-foreground hover:text-foreground'}`}
      >
        {on ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
        {on ? 'Sound on' : 'Muted'}
      </button>
      {/* Its own cell, so the grid holds its shape even when push is unsupported and renders nothing. */}
      <div data-push-cell className="min-w-0">{children}</div>
      {on && (
        <>
          <Select value={sound} onChange={e => pick(e.target.value as SoundName)} title="Notification sound" className={field}>
            {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Select value={volume} onChange={e => pickVolume(e.target.value as NotifyVolume)} title="How loud alerts play on this device" className={field}>
            <option value="normal">Normal volume</option>
            <option value="loud">Loud</option>
          </Select>
          <p className="col-span-2 pt-1 text-[11px] font-medium text-muted-foreground">Tap to hear each alert</p>
          <div className="col-span-2 grid grid-cols-4 gap-1.5">
            {previews.map(kind => {
              const live = kind === 'reminder' && ringing
              return (
                <button key={kind} type="button" onClick={() => preview(kind)}
                  title={kind === 'reminder' ? 'A reminder rings until you tap it' : `The ${ALERT_LABEL[kind].toLowerCase()} tone`}
                  className={`inline-flex h-7 items-center justify-center rounded-md px-1 text-[11px] font-medium transition-colors ${live ? 'bg-violet-500 text-white' : 'bg-muted text-muted-foreground hover:text-foreground'}`}>
                  {live ? 'Stop' : ALERT_LABEL[kind]}
                </button>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
