import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, AppState, BackHandler, StyleSheet, Text, View } from 'react-native'
import NetInfo from '@react-native-community/netinfo'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { api, SignedOut } from './src/api'
import { colors } from './src/config'
import * as account from './src/account'
import * as player from './src/player'
import * as push from './src/push'
import { Chat } from './src/screens/Chat'
import { ChatList } from './src/screens/ChatList'
import { Login } from './src/screens/Login'
import { supabase } from './src/supabase'
import * as sync from './src/sync'
import type { Me } from './src/types'

type Screen = { name: 'loading' } | { name: 'login' } | { name: 'list' } | { name: 'chat'; id: string }

export default function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'loading' })
  const [me, setMe] = useState<Me | null>(null)
  const [isOnline, setIsOnline] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)

  // Who is signed in is remembered on the phone, so the list shows before any
  // request, and with no connection at all.
  const enter = useCallback(async () => {
    const show = (who: Me) => {
      sync.setMe(who)
      setMe(old => (old?.employeeId === who.employeeId && old.cqid === who.cqid ? old : who))
      setScreen(s => (s.name === 'chat' ? s : { name: 'list' }))
    }
    const kept = account.remembered()
    if (kept) show(kept)
    try {
      const res = await api.get<Me>('me')
      if (!res.ok) throw new Error(res.error)
      account.isNow(res.data)
      show(res.data)
    } catch (e) {
      if (e instanceof SignedOut) { account.refused(); setMe(null); setScreen({ name: 'login' }) }
      else if (!kept) { setProblem('Could not reach Cirqle. Check your connection and try again.'); setScreen({ name: 'login' }) }
    }
  }, [])

  const signOut = useCallback(async () => {
    player.stop(); push.forget()
    account.leave(); setMe(null); setScreen({ name: 'login' })
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }, [])

  useEffect(() => {
    // Someone this phone remembers goes straight in. Only the server's own "no" sends them to sign in again.
    if (account.remembered()) void enter()
    else void supabase.auth.getSession().catch(() => null).then(r => { if (r?.data.session) void enter(); else setScreen({ name: 'login' }) })
    const net = NetInfo.addEventListener(s => sync.setOnline(s.isConnected !== false))
    const offs = [
      sync.onOnline(v => { setIsOnline(v); if (v) { void sync.flushOutbox(); void sync.pull() } }),
      // One request was refused: ask once more who this is before anything is taken off the phone.
      sync.onSignedOut(() => void enter()),
    ]
    return () => { net(); offs.forEach(off => off()) }
  }, [enter])

  // Android Back: from a chat to the list; from the list, leave the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen.name === 'chat') { setScreen({ name: 'list' }); return true }
      return false
    })
    return () => sub.remove()
  }, [screen])

  // The chat on screen, while the app itself is on screen: only then does what arrives count as read.
  const openId = screen.name === 'chat' ? screen.id : null
  useEffect(() => {
    sync.setOpenChat(AppState.currentState === 'active' ? openId : null)
    const app = AppState.addEventListener('change', s => sync.setOpenChat(s === 'active' ? openId : null))
    return () => { app.remove(); sync.setOpenChat(null) }
  }, [openId])

  // Live: one connection for as long as this person is signed in, whatever is
  // on screen. An event only says "something moved"; the phone then asks for
  // everything after its position, so a lost event costs nothing.
  const myId = me?.employeeId
  useEffect(() => {
    if (!myId) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const pullSoon = () => { timer ??= setTimeout(() => { timer = null; void sync.pull() }, 150) }
    const channel = supabase.channel(`native-chat-${myId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, pullSoon)
      // Connected, or connected again: whatever happened in between was not announced.
      .subscribe(status => { if (status === 'SUBSCRIBED') pullSoon() })
    void sync.pull(); void sync.flushOutbox()
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') { void sync.flushOutbox(); pullSoon() }
    })
    return () => { if (timer) clearTimeout(timer); app.remove(); void supabase.removeChannel(channel) }
  }, [myId])

  // Phone alerts: this phone's address goes to the server once someone is signed
  // in, and a tapped alert opens its chat.
  useEffect(() => {
    if (!myId) return
    void push.register()
    return push.onTap(id => setScreen({ name: 'chat', id }))
  }, [myId])

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        {!isOnline && screen.name !== 'login' && <Text style={styles.offline}>No connection. Messages will send when you are back online.</Text>}
        {screen.name === 'loading' && <View style={styles.center}><ActivityIndicator color={colors.brand} /></View>}
        {screen.name === 'login' && <Login onDone={enter} problem={problem} />}
        {screen.name === 'list' && <ChatList onOpen={id => setScreen({ name: 'chat', id })} onSignOut={signOut} me={me} />}
        {screen.name === 'chat' && me && <Chat id={screen.id} me={me} onBack={() => setScreen({ name: 'list' })} />}
      </SafeAreaView>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg }, center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  offline: { backgroundColor: '#fef3c7', color: '#92400e', fontSize: 12, textAlign: 'center', paddingVertical: 6, paddingHorizontal: 12 },
})
