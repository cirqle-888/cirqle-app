import Ionicons from '@expo/vector-icons/Ionicons'
import { Image } from 'expo-image'
import * as Haptics from 'expo-haptics'
import { memo, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Alert, Animated, Linking, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native'
import { colors } from '../config'
import * as files from '../files'
import * as sync from '../sync'
import type { Attachment, Message } from '../types'
import { clockOf, timeOf } from './format'
import { VoiceBubble } from './VoiceBubble'

/** What a bubble can ask the chat to do. One object for the whole chat, so bubbles do not redraw for it. */
export interface BubbleActions {
  menu: (m: Message) => void
  reply: (m: Message) => void
  picture: (m: Message, a: Attachment) => void
  quote: (messageId: string) => void
  react: (m: Message, emoji: string) => void
  failed: (m: Message) => void
}

const isPicture = (a: Attachment) => (a.mimeType ?? '').startsWith('image/')
const LINK = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g

function useUploadProgress(clientId: string, sending: boolean): number {
  return useSyncExternalStore(
    fn => (sending ? sync.onUploadProgress((id) => { if (id === clientId) fn() }) : () => {}),
    () => (sending ? sync.uploadProgress(clientId) : 0),
  )
}

/** Words, with web addresses that open when tapped. */
function Words({ text, style }: { text: string; style: object | object[] }) {
  const parts = useMemo(() => text.split(LINK), [text])
  if (parts.length === 1) return <Text style={style}>{text}</Text>
  return (
    <Text style={style}>
      {parts.map((p, i) => (i % 2 === 1
        ? <Text key={i} style={styles.link} onPress={() => void Linking.openURL(p).catch(() => undefined)}>{p}</Text>
        : p))}
    </Text>
  )
}

function Picture({ m, a, onPress, onLongPress }: { m: Message; a: Attachment; onPress: () => void; onLongPress: () => void }) {
  const fraction = useUploadProgress(m.id, m.local === 'sending')
  /** A link the server gave again, after the kept one stopped working. */
  const [renewed, setRenewed] = useState<string | null>(null)
  const asked = useRef(false)
  const local = files.onPhone(a)
  const uri = local ?? renewed ?? a.thumbUrl ?? a.url
  const ratio = a.width && a.height ? a.width / a.height : 1
  const width = Math.min(250, Math.max(140, ratio >= 1 ? 250 : 320 * ratio))
  const height = Math.min(320, Math.max(110, width / ratio))
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} delayLongPress={280} style={[styles.picture, { width, height }]}>
      {uri && (
        <Image
          // The same picture under a new link is still the copy the phone kept.
          source={local ? { uri } : { uri, cacheKey: a.id }} style={StyleSheet.absoluteFill} contentFit="cover" transition={120}
          recyclingKey={a.id}
          onError={() => {
            if (local || asked.current) return
            asked.current = true
            void files.freshLink(a).then((url) => { if (url) setRenewed(url) })
          }}
        />
      )}
      {m.local === 'sending' && (
        <View style={styles.pictureShade}>
          <ActivityIndicator color="#fff" />
          {fraction > 0 && fraction < 1 && <Text style={styles.pictureProgress}>{Math.round(fraction * 100)}%</Text>}
        </View>
      )}
    </Pressable>
  )
}

function FileRow({ m, a, mine }: { m: Message; a: Attachment; mine: boolean }) {
  const [busy, setBusy] = useState(false)
  const fraction = useUploadProgress(m.id, m.local === 'sending')
  const open = async () => {
    if (busy || m.local === 'failed') return
    setBusy(true)
    try { await files.open(a) } catch { Alert.alert('Could not open', 'Check your connection and try again.') }
    setBusy(false)
  }
  const size = files.readableSize(a.sizeBytes)
  return (
    <Pressable onPress={open} style={[styles.file, mine ? styles.fileMine : styles.fileTheirs]}>
      {busy || m.local === 'sending' ? <ActivityIndicator color={colors.brand} style={styles.fileIcon} /> : <Ionicons name="document-text" size={30} color={colors.brand} style={styles.fileIcon} />}
      <View style={styles.fill}>
        <Text style={styles.fileName} numberOfLines={2}>{a.fileName}</Text>
        <Text style={styles.fileSize}>
          {m.local === 'sending' && fraction > 0 && fraction < 1 ? `${Math.round(fraction * 100)}% · ` : ''}{size || files.extensionOf(a).toUpperCase()}
        </Text>
      </View>
    </Pressable>
  )
}

/** One, two (grey) or two blue ticks; a clock while it waits to go; a mark when it could not. */
function Ticks({ m, others }: { m: Message; others: number }) {
  if (m.local === 'failed') return <Ionicons name="alert-circle" size={14} color={colors.danger} />
  if (m.local === 'sending') return <Ionicons name="time-outline" size={13} color={colors.soft} />
  const read = m.readerIds.length >= others
  const delivered = read || m.readerIds.length + m.deliveredIds.length > 0
  return <Ionicons name={delivered ? 'checkmark-done' : 'checkmark'} size={15} color={read ? '#34b7f1' : colors.soft} />
}

export const Bubble = memo(function Bubble({ m, mine, meId, showSender, others, flash, actions }: {
  m: Message; mine: boolean; meId: string
  /** A group chat, and the message before this one was someone else's. */
  showSender: boolean
  /** How many other people are in the chat: all of them reading turns the ticks blue. */
  others: number
  /** Just jumped to from a reply: lit for a moment. */
  flash: boolean
  actions: BubbleActions
}) {
  // Swipe right to reply.
  const x = useRef(new Animated.Value(0)).current
  const canAct = !m.local && !m.deletedAt && m.kind !== 'system'
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => canAct && g.dx > 14 && Math.abs(g.dy) < 10,
    onPanResponderMove: (_, g) => x.setValue(Math.max(0, Math.min(72, g.dx))),
    onPanResponderRelease: (_, g) => {
      if (g.dx > 56) { void Haptics.selectionAsync().catch(() => undefined); actions.reply(m) }
      Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start()
    },
    onPanResponderTerminate: () => { Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start() },
  }), [actions, canAct, m, x])

  if (m.kind === 'system') return <Text style={styles.system}>{m.body}</Text>

  const file = m.deletedAt ? undefined : m.attachments[0]
  const voice = m.kind === 'voice' && !!file
  const picture = !voice && !!file && isPicture(file)
  const quote = m.deletedAt ? undefined : m.metadata?.replyTo
  const reactions = Object.entries(m.reactions ?? {}).filter(([emoji, who]) => who.length > 0 && emoji.length <= 16 && !emoji.includes(':'))
  const transcript = voice ? m.metadata?.transcript : undefined
  const words = m.deletedAt ? 'This message was deleted' : m.body || (!file ? `[${m.kind}]` : '')
  const hold = () => { if (canAct) { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined); actions.menu(m) } }

  return (
    <Animated.View {...pan.panHandlers} style={[styles.line, mine ? styles.lineMine : styles.lineTheirs, { transform: [{ translateX: x }] }]}>
      <Pressable
        onLongPress={hold} delayLongPress={280}
        onPress={m.local === 'failed' ? () => actions.failed(m) : undefined}
        style={[styles.bubble, mine ? styles.mine : styles.theirs, m.local === 'failed' && styles.failed, flash && styles.flash, picture && styles.bubblePicture]}
      >
        {showSender && !mine && !!m.senderCqid && <Text style={[styles.sender, picture && styles.inPicture]}>{m.senderCqid}</Text>}
        {quote && (
          <Pressable onPress={() => actions.quote(quote.messageId)} style={[styles.quote, picture && styles.inPicture]}>
            <View style={styles.quoteBar} />
            <View style={styles.fill}>
              <Text style={styles.quoteWho} numberOfLines={1}>{quote.senderId === meId ? 'You' : quote.senderCqid}</Text>
              <Text style={styles.quoteWhat} numberOfLines={2}>
                {m.metadata?.replyToUnavailable ? 'Message not available' : quote.kind === 'voice' && quote.durationMs ? `🎤 Voice message (${clockOf(quote.durationMs / 1000)})` : quote.preview}
              </Text>
            </View>
          </Pressable>
        )}
        {voice && file && <VoiceBubble m={m} mine={mine} />}
        {picture && file && <Picture m={m} a={file} onPress={() => (m.local === 'failed' ? actions.failed(m) : actions.picture(m, file))} onLongPress={hold} />}
        {!voice && !picture && file && <FileRow m={m} a={file} mine={mine} />}
        {!!words && <Words text={words} style={[styles.body, !!m.deletedAt && styles.deleted, picture && styles.inPicture]} />}
        {!!transcript && <Text style={styles.transcript}>{transcript}</Text>}
        <View style={[styles.meta, picture && !words && styles.metaOnPicture]}>
          <Text style={[styles.metaText, picture && !words && styles.metaTextOnPicture]}>
            {m.editedAt && !m.deletedAt ? 'edited · ' : ''}{m.local === 'failed' ? 'Not sent. Tap' : timeOf(m.createdAt)}
          </Text>
          {mine && !m.deletedAt && <Ticks m={m} others={others} />}
        </View>
      </Pressable>
      {reactions.length > 0 && (
        <View style={[styles.reactions, mine && styles.reactionsMine]}>
          {reactions.map(([emoji, who]) => (
            <Pressable key={emoji} onPress={() => actions.react(m, emoji)} style={[styles.reaction, who.includes(meId) && styles.reactionMine]}>
              <Text style={styles.reactionText}>{emoji}{who.length > 1 ? ` ${who.length}` : ''}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </Animated.View>
  )
})

const styles = StyleSheet.create({
  fill: { flex: 1 },
  line: { marginVertical: 2, maxWidth: '84%' },
  lineMine: { alignSelf: 'flex-end', alignItems: 'flex-end' }, lineTheirs: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  bubble: { borderRadius: 12, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 4, minWidth: 72 },
  bubblePicture: { paddingHorizontal: 3, paddingTop: 3 },
  inPicture: { paddingHorizontal: 7 },
  mine: { backgroundColor: colors.mine }, theirs: { backgroundColor: colors.theirs },
  failed: { borderWidth: 1, borderColor: colors.danger },
  flash: { backgroundColor: '#fde68a' },
  sender: { fontSize: 12, fontWeight: '700', color: colors.brand, marginBottom: 2 },
  body: { fontSize: 15.5, color: colors.text, lineHeight: 21 },
  link: { color: '#0b6bcb', textDecorationLine: 'underline' },
  deleted: { fontStyle: 'italic', color: colors.soft },
  transcript: { fontSize: 13, color: colors.soft, fontStyle: 'italic', marginTop: 4, lineHeight: 18 },
  meta: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-end', gap: 3, marginTop: 2 },
  metaText: { fontSize: 10.5, color: colors.soft },
  metaOnPicture: { position: 'absolute', right: 8, bottom: 7, backgroundColor: '#00000066', borderRadius: 9, paddingHorizontal: 6, paddingVertical: 1 },
  metaTextOnPicture: { color: '#fff' },
  system: { alignSelf: 'center', fontSize: 12, color: colors.soft, backgroundColor: '#ffffffcc', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, marginVertical: 6, overflow: 'hidden' },
  quote: { flexDirection: 'row', gap: 8, backgroundColor: '#0000000d', borderRadius: 8, padding: 6, marginBottom: 4, minWidth: 170 },
  quoteBar: { width: 3, borderRadius: 2, backgroundColor: colors.brand },
  quoteWho: { fontSize: 12, fontWeight: '700', color: colors.brand },
  quoteWhat: { fontSize: 13, color: colors.soft },
  picture: { borderRadius: 10, overflow: 'hidden', backgroundColor: '#dfe3e7' },
  pictureShade: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: '#00000055', alignItems: 'center', justifyContent: 'center', gap: 6 },
  pictureProgress: { color: '#fff', fontSize: 12, fontWeight: '600' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 8, padding: 8, minWidth: 220, marginBottom: 2 },
  fileMine: { backgroundColor: '#c5eebd' }, fileTheirs: { backgroundColor: '#f1f3f5' },
  fileIcon: { width: 32 },
  fileName: { fontSize: 14, color: colors.text, fontWeight: '500' },
  fileSize: { fontSize: 11, color: colors.soft, marginTop: 2 },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: -4, marginLeft: 6, marginBottom: 2 },
  reactionsMine: { marginLeft: 0, marginRight: 6, justifyContent: 'flex-end' },
  reaction: { backgroundColor: colors.card, borderRadius: 12, paddingHorizontal: 7, paddingVertical: 2, borderWidth: 1, borderColor: colors.line },
  reactionMine: { borderColor: colors.brand, backgroundColor: '#e3f4f2' },
  reactionText: { fontSize: 13, color: colors.text },
})
