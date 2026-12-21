// Public values only: the Supabase address and its publishable key are the
// same ones every browser receives from the website. Nothing secret lives here.
export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'https://lgqarkdmlyfpacyqhfha.supabase.co'
export const SUPABASE_KEY = process.env.EXPO_PUBLIC_SUPABASE_KEY ?? ''
/** The Cirqle server. Point a test build at a preview with EXPO_PUBLIC_API_BASE. */
export const API_BASE = (process.env.EXPO_PUBLIC_API_BASE ?? 'https://app.cirqle.work').replace(/\/$/, '')
export const PROJECT_REF = SUPABASE_URL.replace(/^https:\/\//, '').split('.')[0]

export const colors = {
  bg: '#fafbfc', card: '#ffffff', line: '#e6e8eb', text: '#111418', soft: '#6b7280',
  brand: '#0f766e', mine: '#d9fdd3', theirs: '#ffffff', danger: '#b91c1c', badge: '#0f766e',
}
