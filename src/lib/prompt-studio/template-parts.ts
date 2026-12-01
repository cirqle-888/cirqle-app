/**
 * Prompt Studio — the pieces more than one template file uses. Kept apart so
 * templates.ts and the files it gathers (templates-more.ts,
 * templates-business.ts) can share them without importing each other.
 */
import type { PromptField } from './types'

export const NEED: PromptField = {
  key: 'need', label: 'What you need (your own words)', type: 'textarea', required: true,
  placeholder: 'Write it like you would tell a friend. English or Malayalam is fine.',
  help: 'Who is in it, where, what happens, the feeling, and what to avoid.',
}

export const SOCIAL_SAFE = `Skip politics, religious disputes, deaths, accidents and anything that could embarrass a local business.
Use the idea of a film, song or meme, never the footage, the audio or a celebrity's photo.
Prices, offers and dates only from the Client Card or what I give you; if one is missing, write [ask client] in its place.`

export const AVOID_LINE = 'Then one line starting "Avoid:" with 5 short things to avoid.'

/** A message a person sends: the tone they pick. */
export const TONE: PromptField = {
  key: 'tone', label: 'Tone', type: 'select',
  options: ['Friendly', 'Polite and formal', 'Short and direct', 'Warm and personal'],
}

/** Where a message is sent, which decides its length and shape. */
export const CHANNEL: PromptField = {
  key: 'channel', label: 'Send by', type: 'select', options: ['WhatsApp', 'Email', 'Instagram message', 'SMS'],
}

/** The last rule of every message template: nothing goes out unread. */
export const DRAFT_RULE = 'This is a draft for a person to read and approve before sending.'
