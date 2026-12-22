import 'react-native-url-polyfill/auto'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { createClient } from '@supabase/supabase-js'
import * as SecureStore from 'expo-secure-store'
import { AppState } from 'react-native'
import { SUPABASE_KEY, SUPABASE_URL } from './config'
import { createSessionStore } from './session-store'

// Readable after the phone was unlocked once, and never copied to another phone by a backup.
const where = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }
const storage = createSessionStore({
  getItemAsync: k => SecureStore.getItemAsync(k, where),
  setItemAsync: (k, v) => SecureStore.setItemAsync(k, v, where),
  deleteItemAsync: k => SecureStore.deleteItemAsync(k, where),
}, AsyncStorage)

// The app keeps its own sign-in on the phone and renews it itself.
export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { storage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
})

// Renew only while the app is in front: a renewal timer in the background
// wastes battery and Android stops it anyway.
AppState.addEventListener('change', (state) => {
  if (state === 'active') supabase.auth.startAutoRefresh()
  else supabase.auth.stopAutoRefresh()
})
