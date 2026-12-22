import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator, Alert, AppState, BackHandler, FlatList, KeyboardAvoidingView, Platform,
  Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native'
import NetInfo from '@react-native-community/netinfo'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { api, SignedOut } from './src/api'
import { colors } from './src/config'
import * as account from './src/account'
import * as db from './src/db'
import { supabase } from './src/supabase'
import * as sync from './src/sync'
import type { Conversation, Me, Message } from './src/types'

/** Messages on screen when a chat opens, and how many more each time you scroll back. */
const FIRST_SHOWN = 60
const MORE_SHOWN = 50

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

function Login({ onDone, problem }: { onDone: () => void; problem: string | null }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(problem)
  const submit = async () => {
    if (!email.trim() || !password || busy) return
    setBusy(true); setError(null)
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (err) setError(err.status === 400 ? 'Wrong email or password.' : err.status === 429 ? 'Too many tries. Wait a minute.' : 'No connection. Try again.')
    else onDone()
  }
  return (
    <KeyboardAvoidingView style={styles.login} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Text style={styles.brand}>Cirqle</Text>
      <Text style={styles.soft}>Sign in to chat</Text>
      <TextInput style={styles.field} placeholder="Email" placeholderTextColor={colors.soft} autoCapitalize="none"
        autoComplete="email" keyboardType="email-address" value={email} onChangeText={setEmail} />
      <TextInput style={styles.field} placeholder="Password" placeholderTextColor={colors.soft} secureTextEntry
        autoComplete="password" value={password} onChangeText={setPassword} onSubmitEditing={submit} />
      {error && <Text style={styles.error}>{error}</Text>}
      <Pressable style={[styles.button, busy && styles.dim]} onPress={submit} disabled={busy}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Sign in</Text>}
      </Pressable>
    </KeyboardAvoidingView>
  )
}

const title = (c: Conversation) => c.customName || c.name || c.clientName || 'Chat'
const clock = (iso: string) => {
  const d = new Date(iso); const now = new Date()
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' })
}

function ChatList({ onOpen, onSignOut, me }: { onOpen: (id: string) => void; onSignOut: () => void; me: Me | null }) {
  const [rows, setRows] = useState<Conversation[]>(() => db.readConversations())
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const off = sync.onChange(() => setRows(db.readConversations()))
    return off
  }, [])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? rows.filter(c => title(c).toLowerCase().includes(q)) : rows
  }, [rows, query])
  const refresh = async () => { setRefreshing(true); await Promise.all([sync.pull(), sync.refreshConversations()]); setRefreshing(false) }
  const confirmOut = () => {
    const unsent = db.readOutbox().length
    Alert.alert('Sign out?', `Chats kept on this phone will be removed.${unsent ? ` ${unsent} not sent yet will be lost.` : ''}`, [
      { text: 'Cancel', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: onSignOut }])
  }
  return (
    <View style={styles.fill}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Chats</Text>
        <Pressable onPress={confirmOut} hitSlop={12}><Text style={styles.link}>{me?.cqid ?? 'Sign out'}</Text></Pressable>
      </View>
      <TextInput style={styles.search} placeholder="Search" placeholderTextColor={colors.soft} value={query} onChangeText={setQuery} />
      <FlatList
        data={shown} keyExtractor={c => c.id} onRefresh={refresh} refreshing={refreshing}
        initialNumToRender={14} windowSize={7} keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<Text style={[styles.soft, styles.empty]}>{rows.length ? 'No chat matches.' : 'No chats yet.'}</Text>}
        renderItem={({ item: c }) => (
          <Pressable style={({ pressed }) => [styles.row, pressed && styles.pressed]} onPress={() => onOpen(c.id)}>
            <View style={styles.avatar}><Text style={styles.avatarText}>{title(c).slice(0, 1).toUpperCase()}</Text></View>
            <View style={styles.fill}>
              <View style={styles.rowTop}>
                <Text style={[styles.rowTitle, c.unread > 0 && styles.bold]} numberOfLines={1}>{title(c)}</Text>
                {c.lastMessage && <Text style={styles.time}>{clock(c.lastMessage.createdAt)}</Text>}
              </View>
              <View style={styles.rowTop}>
                <Text style={styles.preview} numberOfLines={1}>
                  {c.lastMessage ? `${c.lastMessage.senderCqid ? c.lastMessage.senderCqid + ': ' : ''}${c.lastMessage.body || 'Attachment'}` : ' '}
                </Text>
                {c.unread > 0 && <View style={styles.badge}><Text style={styles.badgeText}>{c.unread > 99 ? '99+' : c.unread}</Text></View>}
              </View>
            </View>
          </Pressable>
        )}
      />
    </View>
  )
}

function Chat({ id, me, onBack }: { id: string; me: Me; onBack: () => void }) {
  const conversation = useMemo(() => db.readConversation(id), [id])
  // Newest first: an inverted list opens at the bottom with no scroll jump.
  const [rows, setRows] = useState<Message[]>(() => db.readMessages(id, FIRST_SHOWN).reverse())
  // How many are on screen: grows as you scroll back, so a long history never loads at once.
  const shown = useRef(FIRST_SHOWN)
  const [text, setText] = useState('')
  const [older, setOlder] = useState<'idle' | 'loading' | 'done'>('idle')
  const [error, setError] = useState<string | null>(null)
  const loadingOlder = useRef(false)

  useEffect(() => {
    const off = sync.onChange((changedId) => { if (changedId === id) setRows(db.readMessages(id, shown.current).reverse()) })
    void sync.openChatNow(id).then(setError)
    return off
  }, [id])

  const sendNow = () => { if (!text.trim()) return; sync.send(id, text); setText('') }
  const more = async () => {
    if (loadingOlder.current) return
    loadingOlder.current = true
    let known: boolean | null = true
    if (older !== 'done' && db.countMessages(id) <= shown.current) {
      setOlder('loading')
      known = await sync.loadOlder(id)
      setOlder(known === false ? 'done' : 'idle') // null: no connection, scrolling again asks again
    }
    if (known && db.countMessages(id) > shown.current) {
      shown.current += MORE_SHOWN
      setRows(db.readMessages(id, shown.current).reverse())
    }
    loadingOlder.current = false
  }
  const onFailed = (m: Message) => Alert.alert('Not sent', 'This message was not sent.', [
    { text: 'Delete', style: 'destructive', onPress: () => sync.discard(m.id, id) },
    { text: 'Try again', onPress: () => sync.retry(m.id, id) }])
  const canPost = conversation ? conversation.canPost && !conversation.blocked : true

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={12}><Text style={styles.link}>‹ Chats</Text></Pressable>
        <Text style={[styles.headerTitle, styles.chatTitle]} numberOfLines={1}>{conversation ? title(conversation) : 'Chat'}</Text>
      </View>
      {error && rows.length === 0 && <Text style={[styles.error, styles.empty]}>{error}</Text>}
      <FlatList
        inverted data={rows} keyExtractor={m => m.id} style={styles.thread} contentContainerStyle={styles.threadPad}
        onEndReached={more} onEndReachedThreshold={0.4} initialNumToRender={20} maxToRenderPerBatch={20} windowSize={9}
        keyboardShouldPersistTaps="handled"
        ListFooterComponent={older === 'loading' ? <ActivityIndicator color={colors.brand} style={styles.pad} /> : undefined}
        renderItem={({ item: m }) => <Bubble m={m} mine={m.senderId === me.employeeId} onFailed={onFailed} />}
      />
      {canPost ? (
        <View style={styles.composer}>
          <TextInput style={styles.input} placeholder="Message" placeholderTextColor={colors.soft} multiline value={text} onChangeText={setText} />
          <Pressable style={[styles.send, !text.trim() && styles.dim]} onPress={sendNow} disabled={!text.trim()}>
            <Text style={styles.buttonText}>Send</Text>
          </Pressable>
        </View>
      ) : <Text style={[styles.soft, styles.pad]}>You cannot send messages in this chat.</Text>}
    </KeyboardAvoidingView>
  )
}

function Bubble({ m, mine, onFailed }: { m: Message; mine: boolean; onFailed: (m: Message) => void }) {
  if (m.kind === 'system') return <Text style={styles.system}>{m.body}</Text>
  const body = m.deletedAt ? 'This message was deleted' : m.body || (m.attachments.length ? `📎 ${m.attachments[0].fileName}` : '')
  const state = m.local === 'failed' ? 'Not sent. Tap' : m.local === 'sending' ? 'Sending…' : mine ? (m.readerIds.length ? '✓✓ Read' : m.deliveredIds.length ? '✓✓' : '✓') : ''
  return (
    <Pressable disabled={m.local !== 'failed'} onPress={() => onFailed(m)}
      style={[styles.bubble, mine ? styles.mine : styles.theirs, m.local === 'failed' && styles.failed]}>
      {!mine && !!m.senderCqid && <Text style={styles.sender}>{m.senderCqid}</Text>}
      <Text style={[styles.body, !!m.deletedAt && styles.deleted]}>{body}</Text>
      <Text style={styles.meta}>{m.editedAt && !m.deletedAt ? 'edited · ' : ''}{clock(m.createdAt)}{state ? ` · ${state}` : ''}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg }, fill: { flex: 1 }, center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  offline: { backgroundColor: '#fef3c7', color: '#92400e', fontSize: 12, textAlign: 'center', paddingVertical: 6, paddingHorizontal: 12 },
  login: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  brand: { fontSize: 34, fontWeight: '700', color: colors.text }, soft: { color: colors.soft, fontSize: 14 },
  field: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, color: colors.text },
  button: { backgroundColor: colors.brand, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 15 }, dim: { opacity: 0.5 }, error: { color: colors.danger, fontSize: 13 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, backgroundColor: colors.card },
  headerTitle: { fontSize: 20, fontWeight: '700', color: colors.text }, chatTitle: { flex: 1, fontSize: 17, textAlign: 'right' },
  link: { color: colors.brand, fontSize: 15, fontWeight: '600' },
  search: { margin: 12, backgroundColor: '#eef0f2', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, color: colors.text },
  empty: { textAlign: 'center', marginTop: 40 }, pad: { padding: 14, textAlign: 'center' },
  row: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 11, alignItems: 'center' }, pressed: { backgroundColor: '#eef0f2' },
  avatar: { width: 46, height: 46, borderRadius: 23, backgroundColor: '#cfe9e6', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.brand, fontWeight: '700', fontSize: 18 },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowTitle: { flex: 1, fontSize: 16, color: colors.text }, bold: { fontWeight: '700' }, time: { fontSize: 12, color: colors.soft },
  preview: { flex: 1, fontSize: 14, color: colors.soft, marginTop: 2 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.badge, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  thread: { flex: 1, backgroundColor: '#efeae2' }, threadPad: { paddingHorizontal: 10, paddingVertical: 8 },
  bubble: { maxWidth: '82%', borderRadius: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 4, marginVertical: 2 },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.mine }, theirs: { alignSelf: 'flex-start', backgroundColor: colors.theirs },
  failed: { borderWidth: 1, borderColor: colors.danger },
  sender: { fontSize: 12, fontWeight: '700', color: colors.brand, marginBottom: 2 }, body: { fontSize: 15.5, color: colors.text, lineHeight: 21 },
  deleted: { fontStyle: 'italic', color: colors.soft }, meta: { fontSize: 10.5, color: colors.soft, alignSelf: 'flex-end', marginTop: 2 },
  system: { alignSelf: 'center', fontSize: 12, color: colors.soft, backgroundColor: '#ffffffcc', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, marginVertical: 6 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 8, backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  input: { flex: 1, maxHeight: 120, backgroundColor: '#eef0f2', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9, fontSize: 16, color: colors.text },
  send: { backgroundColor: colors.brand, borderRadius: 20, paddingHorizontal: 18, paddingVertical: 11 },
})
