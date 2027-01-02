import Ionicons from '@expo/vector-icons/Ionicons'
import * as Clipboard from 'expo-clipboard'
import { Image } from 'expo-image'
import * as Sharing from 'expo-sharing'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { colors } from '../config'
import * as db from '../db'
import * as files from '../files'
import * as player from '../player'
import * as presence from '../presence'
import * as push from '../push'
import * as sync from '../sync'
import type { Attachment, Conversation, Me, Message } from '../types'
import { Bubble, type BubbleActions } from '../ui/Bubble'
import { Composer } from '../ui/Composer'
import { dayLabel, sameDay } from '../ui/format'
import { MessageMenu, type MenuAction } from '../ui/MessageMenu'
import { PictureViewer } from '../ui/PictureViewer'

/** Messages on screen when a chat opens, and how many more each time you scroll back. */
const FIRST_SHOWN = 60
const MORE_SHOWN = 50

export const titleOf = (c: Conversation) => c.customName || c.name || c.clientName || 'Chat'

export function Chat({ id, me, onBack }: { id: string; me: Me; onBack: () => void }) {
  const [conversation, setConversation] = useState(() => db.readConversation(id))
  // Newest first: an inverted list opens at the bottom with no scroll jump.
  const [rows, setRows] = useState<Message[]>(() => db.readMessages(id, FIRST_SHOWN).reverse())
  // How many are on screen: grows as you scroll back, so a long history never loads at once.
  const shown = useRef(FIRST_SHOWN)
  const [older, setOlder] = useState<'idle' | 'loading' | 'done'>('idle')
  const [error, setError] = useState<string | null>(null)
  const loadingOlder = useRef(false)
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [editing, setEditing] = useState<Message | null>(null)
  const [menuFor, setMenuFor] = useState<Message | null>(null)
  const [viewing, setViewing] = useState<{ a: Attachment; title: string } | null>(null)
  const [activity, setActivity] = useState<presence.Activity[]>([])
  const [flash, setFlash] = useState<string | null>(null)
  const [away, setAway] = useState(false)
  const list = useRef<FlatList<Message>>(null)
  const rowsRef = useRef(rows)
  useEffect(() => { rowsRef.current = rows }, [rows])

  useEffect(() => {
    const off = sync.onChange((changedId) => {
      if (changedId === id) setRows(db.readMessages(id, shown.current).reverse())
      else if (changedId === null) setConversation(db.readConversation(id))
    })
    void sync.openChatNow(id).then(setError)
    return off
  }, [id])

  // Who is typing or recording here, and reactions others add.
  useEffect(() => presence.join(id, me, { activity: setActivity, changed: messageId => void sync.refreshMessage(messageId) }), [id, me])

  // An alert for the chat on screen is not shown over it.
  useEffect(() => { push.setOpenChat(id); return () => push.setOpenChat(null) }, [id])

  // One voice note ends: the next one after it plays by itself, as people expect.
  useEffect(() => {
    player.onEnded((endedId) => {
      const all = rowsRef.current
      const i = all.findIndex(r => r.id === endedId)
      const next = i > 0 ? all[i - 1] : null
      if (next && next.kind === 'voice' && !next.local && !next.deletedAt && next.attachments[0]) { sync.played(next); void player.toggle(next) }
    })
    return () => player.onEnded(null)
  }, [])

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

  const toBottom = useCallback(() => list.current?.scrollToOffset({ offset: 0, animated: true }), [])
  const jumpTo = useCallback((messageId: string) => {
    const index = rowsRef.current.findIndex(r => r.id === messageId)
    if (index < 0) { Alert.alert('Older message', 'Scroll up to load it.'); return }
    list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true })
    setFlash(messageId)
    setTimeout(() => setFlash(f => (f === messageId ? null : f)), 1400)
  }, [])

  const react = useCallback(async (m: Message, emoji: string) => {
    const problem = await sync.react(m, emoji)
    if (problem) Alert.alert('Reaction not saved', problem)
    else presence.announceChanged(id, m.id)
  }, [id])

  const actions = useMemo<BubbleActions>(() => ({
    menu: setMenuFor,
    reply: (m) => { setEditing(null); setReplyTo(m) },
    picture: (m, a) => setViewing({ a, title: m.senderId === me.employeeId ? 'You' : m.senderCqid ?? '' }),
    quote: jumpTo,
    react: (m, emoji) => void react(m, emoji),
    failed: m => Alert.alert('Not sent', db.readOutbox(id).find(o => o.clientId === m.id)?.failed ?? 'This message was not sent.', [
      { text: 'Delete', style: 'destructive', onPress: () => sync.discard(m.id, id) },
      { text: 'Try again', onPress: () => sync.retry(m.id, id) }]),
  }), [id, jumpTo, me.employeeId, react])

  const pick = async (action: MenuAction) => {
    const m = menuFor
    setMenuFor(null)
    if (!m) return
    if (action === 'reply') { setEditing(null); setReplyTo(m) }
    else if (action === 'copy') void Clipboard.setStringAsync(m.body)
    else if (action === 'edit') { setReplyTo(null); setEditing(m) }
    else if (action === 'share') {
      const a = m.attachments[0]
      try { await Sharing.shareAsync(await files.bring(a), { mimeType: a.mimeType?.split(';')[0], dialogTitle: a.fileName }) }
      catch { Alert.alert('Could not share', 'Check your connection and try again.') }
    } else if (action === 'delete') {
      Alert.alert('Delete this message?', 'It is removed for everyone in the chat.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: async () => { const problem = await sync.deleteMessage(m); if (problem) Alert.alert('Not deleted', problem) } },
      ])
    }
  }

  const canPost = conversation ? conversation.canPost && !conversation.blocked : true
  const direct = conversation?.type === 'dm'
  const people = conversation?.members?.length ?? 0
  const others = Math.max(1, (people || 2) - 1)
  const title = conversation ? titleOf(conversation) : 'Chat'
  const doing = presence.activityLabel(activity, direct)

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={12} accessibilityLabel="Back to chats"><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        {conversation?.pictureUrl
          ? <Image source={{ uri: conversation.pictureUrl }} style={styles.avatar} contentFit="cover" />
          : <View style={styles.avatar}><Text style={styles.avatarText}>{title.slice(0, 1).toUpperCase()}</Text></View>}
        <View style={styles.fill}>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          {doing ? <Text style={styles.doing} numberOfLines={1}>{doing}</Text>
            : !direct && people > 0 ? <Text style={styles.sub} numberOfLines={1}>{people} people</Text> : null}
        </View>
      </View>
      {error && rows.length === 0 && <Text style={styles.error}>{error}</Text>}
      <View style={styles.fill}>
        <FlatList
          ref={list} inverted data={rows} keyExtractor={m => m.id} style={styles.thread} contentContainerStyle={styles.threadPad}
          extraData={flash}
          onEndReached={more} onEndReachedThreshold={0.4} initialNumToRender={18} maxToRenderPerBatch={12} windowSize={9}
          keyboardShouldPersistTaps="handled"
          onScroll={e => setAway(e.nativeEvent.contentOffset.y > 500)} scrollEventThrottle={120}
          onScrollToIndexFailed={({ index }) => { setTimeout(() => list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true }), 250) }}
          ListFooterComponent={older === 'loading' ? <ActivityIndicator color={colors.brand} style={styles.pad} /> : undefined}
          renderItem={({ item: m, index }) => {
            const before = rows[index + 1]
            const newDay = !before || !sameDay(before.createdAt, m.createdAt)
            const mine = m.senderId === me.employeeId
            return (
              <View>
                {newDay && <Text style={styles.day}>{dayLabel(m.createdAt)}</Text>}
                <Bubble
                  m={m} mine={mine} meId={me.employeeId} others={others} flash={flash === m.id} actions={actions}
                  showSender={!direct && !mine && (newDay || before?.senderId !== m.senderId || before?.kind === 'system')}
                />
              </View>
            )
          }}
        />
        {away && (
          <Pressable style={styles.down} onPress={toBottom} accessibilityLabel="Go to the newest message">
            <Ionicons name="chevron-down" size={22} color={colors.soft} />
          </Pressable>
        )}
      </View>
      {canPost
        ? <Composer conversationId={id} me={me} replyTo={replyTo} onCancelReply={() => setReplyTo(null)} editing={editing} onCancelEdit={() => setEditing(null)} onSent={toBottom} />
        : <Text style={styles.closed}>You cannot send messages in this chat.</Text>}
      {menuFor && (
        <MessageMenu m={menuFor} mine={menuFor.senderId === me.employeeId} meId={me.employeeId}
          onReact={(emoji) => { const m = menuFor; setMenuFor(null); void react(m, emoji) }}
          onPick={action => void pick(action)} onClose={() => setMenuFor(null)} />
      )}
      {viewing && <PictureViewer a={viewing.a} title={viewing.title} onClose={() => setViewing(null)} />}
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, backgroundColor: colors.card },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#cfe9e6', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.brand, fontWeight: '700', fontSize: 16 },
  title: { fontSize: 17, fontWeight: '700', color: colors.text },
  sub: { fontSize: 12, color: colors.soft }, doing: { fontSize: 12, color: colors.brand, fontWeight: '600' },
  error: { color: colors.danger, fontSize: 13, textAlign: 'center', marginTop: 40 },
  thread: { flex: 1, backgroundColor: '#efeae2' }, threadPad: { paddingHorizontal: 10, paddingVertical: 8 },
  pad: { padding: 14 },
  day: { alignSelf: 'center', fontSize: 12, color: colors.soft, backgroundColor: '#ffffffdd', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 10, marginVertical: 8, overflow: 'hidden' },
  down: { position: 'absolute', right: 12, bottom: 12, width: 40, height: 40, borderRadius: 20, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center', elevation: 3, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  closed: { color: colors.soft, fontSize: 14, padding: 14, textAlign: 'center', backgroundColor: colors.card },
})
