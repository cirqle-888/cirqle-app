'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, Sparkles, Wand2 } from 'lucide-react'
import { usePermissions } from '@/contexts/permission-context'
import { copyToClipboard } from '@/lib/clipboard'
import { copyImage } from '@/lib/copy-image'
import {
  aiPromptForBrief, postPromptWithCard, readyPostPrompt, readyPostValues, type BriefForPrompt,
} from '@/lib/content-brief-prompt'
import { renderClientCard } from '@/lib/prompt-studio/render'
import type { ClientCard } from '@/lib/prompt-studio/types'
import { loadClientCard } from '@/app/(dashboard)/dashboard/prompt-studio/actions'
import {
  CREATIVE_OPTIONS_KEY, CREATIVE_STUDY_KEY, HANDOFF_STORAGE_KEY, creativeValuesFromPost, type CreativeHandoff,
} from '@/lib/prompt-studio/creative'

/** How long a loaded card is reused before it is fetched again (an edit in Prompt Studio shows up after this). */
const FRESH_MS = 60_000
/** The card as printed in prompts ('' = no card), its logo link, and the card itself for the ready-to-post template. */
interface LoadedCard { text: string; logo: string; card: ClientCard | null }
const NO_CARD: LoadedCard = { text: '', logo: '', card: null }
/** clientId → its loaded card, shared by every button on the page. */
const cards = new Map<string, { at: number; card: Promise<LoadedCard> }>()

function loadCard(clientId: string): Promise<LoadedCard> {
  const hit = cards.get(clientId)
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.card
  const card = loadClientCard(clientId).then(
    (r): LoadedCard => {
      const saved = r.ok ? r.data?.card ?? null : null
      return saved ? { text: renderClientCard(saved), logo: (saved.logo ?? '').trim(), card: saved } : NO_CARD
    },
    () => NO_CARD,
  )
  cards.set(clientId, { at: Date.now(), card })
  return card
}

const isLink = (v: string | null | undefined) => /^https?:\/\/\S+$/i.test(v ?? '')

/**
 * "Copy AI prompt": everything a fresh ChatGPT, Gemini or Claude chat needs
 * to make this post's visual (the client's card, the post's details and the
 * prompt). "Prompt only" copies just the prompt, for Firefly or another
 * image tool with a small prompt box. Both make the picture only.
 *
 * "Ready-to-post design" copies the finished post instead (Prompt Studio's
 * template, filled from the brief): the exact words, the right size and the
 * logo, for ChatGPT images or Gemini. That prompt says the logo is attached,
 * so Copy logo then reads "Next: copy logo", as in Prompt Studio.
 *
 * The card is loaded once the button shows, so the click copies at once.
 * People without Prompt Studio, and clients with no card yet, get the prompt
 * alone.
 */
export default function CopyAiPromptButton({ brief, clientId, className = '' }: {
  brief: BriefForPrompt
  /** The post's client: its Prompt Studio card goes above the prompt. */
  clientId?: string | null
  className?: string
}) {
  const { can } = usePermissions()
  const useCard = !!clientId && can('prompt_studio.view')
  const [card, setCard] = useState<({ id: string } & LoadedCard) | null>(null)
  const [copied, setCopied] = useState<'full' | 'prompt' | 'ready' | 'logo' | 'logo-link' | null>(null)
  const [logoFailed, setLogoFailed] = useState(false)
  /** The client whose ready-to-post prompt was just copied: its logo is the next thing to paste. */
  const [logoNextFor, setLogoNextFor] = useState('')

  useEffect(() => {
    if (!useCard || !clientId) return
    let live = true
    void loadCard(clientId).then(c => { if (live) setCard({ id: clientId, ...c }) })
    return () => { live = false }
  }, [useCard, clientId])

  const { text: prompt, fromNotes } = aiPromptForBrief(brief)
  if (!prompt.trim()) return null
  const cardFor = useCard && card?.id === clientId ? card.text : null
  const logo = useCard && card?.id === clientId ? card.logo : ''
  const logoIsLink = isLink(logo)
  const hasCard = !!cardFor
  const noCard = cardFor === ''
  /** Null when this brief cannot make one finished design (a reel, a carousel, writing, no title). */
  const ready = readyPostValues(brief)
  const logoNext = !!clientId && logoNextFor === clientId && logoIsLink

  async function copy(kind: 'full' | 'prompt' | 'ready') {
    let text = prompt
    let logoNextAfter = false
    if (kind === 'full' && useCard && clientId) text = postPromptWithCard(cardFor ?? (await loadCard(clientId)).text, brief)
    if (kind === 'ready') {
      const loaded = useCard && clientId ? (card?.id === clientId ? card : await loadCard(clientId)) : null
      text = readyPostPrompt(brief, loaded?.card)?.text ?? ''
      logoNextAfter = isLink(loaded?.logo)
    }
    if (!(await copyToClipboard(text))) return
    setCopied(kind)
    setLogoNextFor(logoNextAfter && clientId ? clientId : '')
    setTimeout(() => setCopied(null), 1600)
  }

  /** The logo picture on the clipboard, to paste into the AI chat after the prompt. If the link cannot be read as a picture, the link is copied instead. */
  async function copyLogo() {
    setLogoFailed(false)
    const done = (await copyImage(logo)) ? 'logo' : (await copyToClipboard(logo)) ? 'logo-link' : null
    if (!done) { setLogoFailed(true); return }
    setCopied(done)
    setLogoNextFor('')
    setTimeout(() => setCopied(null), 1600)
  }

  /**
   * "Make creative": opens Prompt Studio in a new tab on one of the two
   * creative templates, with this post already filled in. The post travels
   * through the browser's storage, not the link.
   */
  function handOver(templateKey: string) {
    if (!clientId) return
    const handoff: CreativeHandoff = {
      at: Date.now(), clientId, templateKey,
      title: (brief.title || '').trim().slice(0, 120),
      values: creativeValuesFromPost(brief),
    }
    try { localStorage.setItem(HANDOFF_STORAGE_KEY, JSON.stringify(handoff)) } catch { /* Storage may be disabled: Prompt Studio still opens on the template. */ }
  }
  const studio = (key: string) => `/dashboard/prompt-studio?client=${clientId}&template=${key}`
  const make = 'inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border bg-card text-[11px] font-medium text-foreground/80 hover:bg-secondary transition-colors'

  const pill = 'inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-violet-500/30 bg-violet-500/10 text-[11px] font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-500/15 transition-colors'
  const quiet = 'text-[10px] text-muted-foreground hover:text-foreground transition-colors'
  const label = fromNotes ? 'Copy AI prompt' : 'Copy as AI prompt'
  const waiting = ready?.leftOut ?? []
  return (
    <span className={`inline-flex items-center gap-1.5 flex-wrap ${className}`}>
      {noCard && clientId && (
        <Link href={`/dashboard/prompt-studio?client=${clientId}&tab=cards`}
          title="This client has no Client Card yet, so the copy has the prompt only. Add the card so every prompt carries the brand."
          className="text-[10px] text-amber-600 dark:text-amber-400 hover:underline">
          No client card: add one
        </Link>
      )}
      {logoIsLink && (
        <button type="button" onClick={() => void copyLogo()}
          title={logoNext
            ? 'The ready-to-post prompt is copied. Now copy the logo and paste it into the same message, after the prompt.'
            : 'Copies the logo picture: paste it into the AI chat after the prompt. If this link cannot be read as a picture, the link is copied instead.'}
          className={logoNext ? pill : quiet}>
          {copied === 'logo' ? 'Logo copied' : copied === 'logo-link' ? 'Logo link copied' : logoFailed ? 'Could not copy' : logoNext ? 'Next: copy logo' : 'Copy logo'}
        </button>
      )}
      {hasCard && !logo && (
        <Link href={`/dashboard/prompt-studio?client=${clientId}&tab=cards`}
          title="The card has no logo yet. Add the logo link or upload the file on the card."
          className="text-[10px] text-amber-600 dark:text-amber-400 hover:underline">
          No logo: add one
        </Link>
      )}
      {waiting.length > 0 && (
        <span className="text-[10px] text-amber-600 dark:text-amber-400"
          title={`Text on design still has ${waiting.map(w => `“${w}”`).join(', ')}, so the ready-to-post copy leaves ${waiting.length > 1 ? 'those lines' : 'that line'} off the design. Get the real words from the client first.`}>
          {waiting.length > 1 ? `${waiting.length} lines` : '1 line'} left out: ask client
        </span>
      )}
      {ready && (
        <button type="button" onClick={() => void copy('ready')}
          title={`The finished post in one go, for ChatGPT (images) or Gemini: ${ready.values.headline || ready.values.subline || ready.values.cta
            ? 'the words from Text on design, exactly'
            : 'no Text on design yet, so the AI writes a short headline from the title'}, and the size for the platforms.${logoIsLink ? ' Paste it, then copy the logo and paste it into the same message.' : ''}`}
          className={quiet}>
          {copied === 'ready' ? 'Copied' : 'Ready-to-post design'}
        </button>
      )}
      {hasCard && (
        <button type="button" onClick={() => void copy('prompt')}
          title="Just the prompt, for Firefly or another image tool with a small prompt box"
          className={quiet}>
          {copied === 'prompt' ? 'Copied' : 'Prompt only'}
        </button>
      )}
      <button type="button" onClick={() => void copy('full')}
        title={hasCard
          ? 'Copies the client card, this post\'s details and the AI prompt: paste it into a new ChatGPT, Gemini or Claude chat'
          : fromNotes ? 'Copy the AI prompt written in the notes' : 'No AI prompt in the notes: copy one built from this brief'}
        className={pill}>
        {copied === 'full' ? <Check className="w-3 h-3 text-emerald-500" /> : <Sparkles className="w-3 h-3" />}
        {copied === 'full' ? 'Copied' : hasCard ? `${label} + card` : label}
      </button>
      {useCard && clientId && (
        <>
          <a href={studio(CREATIVE_OPTIONS_KEY)} target="_blank" rel="noopener" onClick={() => handOver(CREATIVE_OPTIONS_KEY)}
            title="Opens Prompt Studio with this post filled in: several different creative ideas for it, each with an image prompt"
            className={make}>
            <Wand2 className="w-3 h-3" />Creative options
          </a>
          <a href={studio(CREATIVE_STUDY_KEY)} target="_blank" rel="noopener" onClick={() => handOver(CREATIVE_STUDY_KEY)}
            title="Opens Prompt Studio with this post filled in: one finished creative in the same pattern as this client's past posters, from their audience, best posts and competitors"
            className={make}>
            <Wand2 className="w-3 h-3" />Study and match
          </a>
        </>
      )}
    </span>
  )
}
