import Ionicons from '@expo/vector-icons/Ionicons'
import * as DocumentPicker from 'expo-document-picker'
import { Image } from 'expo-image'
import * as ImagePicker from 'expo-image-picker'
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import {
  Alert, Animated, Modal, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native'
import { colors } from '../config'
import * as presence from '../presence'
import * as sync from '../sync'
import type { Me, Message } from '../types'
import { clockOf } from './format'
import { useRecorder } from './useRecorder'

/** Slide this far left to throw a recording away, this far up to lock it. */
const CANCEL_AT = 110
const LOCK_AT = 70

/**
 * The bottom of a chat: words, pictures and files, and the microphone.
 * With nothing typed the round button is the mic; with words or files it sends.
 */
export function Composer({ conversationId, me, replyTo, onCancelReply, editing, onCancelEdit, onSent }: {
  conversationId: string; me: Me
  replyTo: Message | null; onCancelReply: () => void
  editing: Message | null; onCancelEdit: () => void
  /** Something of mine was just put in the chat: show the bottom. */
  onSent: () => void
}) {
  const [text, setText] = useState('')
  const [staged, setStaged] = useState<sync.PickedFile[]>([])
  const [sheet, setSheet] = useState(false)
  const [busy, setBusy] = useState(false)
  const input = useRef<ComponentRef<typeof TextInput>>(null)

  // "Edit" puts the old words in the box.
  useEffect(() => { if (editing) { setText(editing.body); input.current?.focus() } }, [editing])
  // A reply is answered by typing: bring up the keyboard.
  useEffect(() => { if (replyTo) input.current?.focus() }, [replyTo])

  const rec = useRecorder({
    onDone: (recording) => { sync.sendVoice(conversationId, recording, replyTo); onCancelReply(); onSent() },
    onTick: () => presence.active(conversationId, me, true),
    onEnd: () => presence.quiet(conversationId, me),
  })
  const recording = rec.phase !== 'idle' && rec.phase !== 'starting'
  const handsFree = rec.phase === 'locked' || rec.phase === 'paused'

  // The mic under the finger: the text beside it slides with the finger, and the finger's path decides.
  const slide = useRef(new Animated.Value(0)).current
  const tapped = useRef(false)
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      const p = rec.phaseRef.current
      tapped.current = p === 'locked' || p === 'paused'
      if (p === 'idle') { slide.setValue(0); void rec.begin() }
    },
    onPanResponderMove: (_, g) => {
      const p = rec.phaseRef.current
      if (tapped.current || (p !== 'holding' && p !== 'starting')) return
      slide.setValue(Math.max(-CANCEL_AT, Math.min(0, g.dx)))
      if (g.dx < -CANCEL_AT) void rec.finish('cancel')
      else if (g.dy < -LOCK_AT) rec.lock()
    },
    onPanResponderRelease: () => {
      const p = rec.phaseRef.current
      // Locked: the round button is now "send". Held: letting go sends.
      if (tapped.current || p === 'holding' || p === 'starting') void rec.finish('send')
      tapped.current = false
      slide.setValue(0)
    },
    // Something took the touch away (a call, a system gesture): keep what is recorded, hands free.
    onPanResponderTerminate: () => { tapped.current = false; slide.setValue(0); rec.lock() },
  // The recorder's functions keep their identity for the life of the screen.
  }), [rec.begin, rec.finish, rec.lock, rec.phaseRef, slide])

  const hasWords = text.trim().length > 0
  const sendsNow = hasWords || staged.length > 0

  const send = async () => {
    if (busy) return
    if (editing) {
      setBusy(true)
      const problem = await sync.editMessage(editing, text)
      setBusy(false)
      if (problem) { Alert.alert('Not saved', problem); return }
      setText(''); onCancelEdit()
      return
    }
    if (staged.length) { sync.sendFiles(conversationId, staged, text); setStaged([]) }
    else if (hasWords) sync.send(conversationId, text, replyTo)
    else return
    setText(''); onCancelReply(); onSent()
    presence.quiet(conversationId, me)
  }

  const pick = async (from: 'camera' | 'photos' | 'files') => {
    setSheet(false)
    try {
      if (from === 'files') {
        const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
        if (res.canceled) return
        setStaged(prev => [...prev, ...res.assets.map(a => ({ uri: a.uri, fileName: a.name, mimeType: a.mimeType ?? 'application/octet-stream', sizeBytes: a.size }))].slice(0, 10))
        return
      }
      if (from === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync()
        if (!perm.granted) { Alert.alert('Camera', 'Allow the camera for Cirqle in the phone’s settings.'); return }
      }
      const res = from === 'camera'
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 10, orderedSelection: true, quality: 0.7 })
      if (res.canceled) return
      setStaged(prev => [...prev, ...res.assets.map((a, i) => ({
        uri: a.uri, fileName: a.fileName ?? `photo-${Date.now()}-${i}.jpg`, mimeType: a.mimeType ?? 'image/jpeg',
        sizeBytes: a.fileSize, width: a.width, height: a.height,
      }))].slice(0, 10))
    } catch {
      Alert.alert('Could not open', 'Try again.')
    }
  }

  return (
    <View style={styles.wrap}>
      {rec.hint && <View style={styles.hint} pointerEvents="none"><Text style={styles.hintText}>{rec.hint}</Text></View>}

      {(replyTo || editing) && !recording && (
        <View style={styles.context}>
          <View style={styles.contextBar} />
          <View style={styles.fill}>
            <Text style={styles.contextWho} numberOfLines={1}>{editing ? 'Edit message' : replyTo?.senderId === me.employeeId ? 'You' : replyTo?.senderCqid ?? ''}</Text>
            <Text style={styles.contextWhat} numberOfLines={1}>{sync.preview((editing ?? replyTo)!)}</Text>
          </View>
          <Pressable hitSlop={10} onPress={() => { if (editing) { setText(''); onCancelEdit() } else onCancelReply() }} accessibilityLabel="Cancel">
            <Ionicons name="close" size={20} color={colors.soft} />
          </Pressable>
        </View>
      )}

      {staged.length > 0 && !recording && (
        <ScrollView horizontal style={styles.staged} contentContainerStyle={styles.stagedIn} keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}>
          {staged.map((f, i) => (
            <View key={f.uri} style={styles.stagedItem}>
              {f.mimeType.startsWith('image/')
                ? <Image source={{ uri: f.uri }} style={styles.stagedPicture} contentFit="cover" />
                : <View style={[styles.stagedPicture, styles.stagedFile]}><Ionicons name="document-text-outline" size={26} color={colors.soft} /><Text style={styles.stagedName} numberOfLines={2}>{f.fileName}</Text></View>}
              <Pressable style={styles.stagedRemove} hitSlop={8} onPress={() => setStaged(prev => prev.filter((_, j) => j !== i))} accessibilityLabel="Remove">
                <Ionicons name="close" size={14} color="#fff" />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      )}

      <View style={styles.row}>
        {handsFree ? (
          <>
            <Pressable style={styles.side} hitSlop={8} onPress={() => void rec.finish('cancel')} accessibilityLabel="Delete recording">
              <Ionicons name="trash-outline" size={24} color={colors.danger} />
            </Pressable>
            <View style={styles.live}>
              <View style={[styles.dot, rec.phase === 'paused' && styles.dotPaused]} />
              <Text style={styles.liveTime}>{clockOf(rec.elapsed / 1000)}</Text>
              <View style={styles.liveBars}>
                {rec.levels.map((l, i) => <View key={i} style={[styles.liveBar, { height: 3 + l * 20 }]} />)}
              </View>
            </View>
            <Pressable style={styles.side} hitSlop={8} onPress={rec.phase === 'paused' ? rec.resume : rec.pause}
              accessibilityLabel={rec.phase === 'paused' ? 'Continue recording' : 'Pause recording'}>
              <Ionicons name={rec.phase === 'paused' ? 'mic-outline' : 'pause'} size={24} color={colors.danger} />
            </Pressable>
          </>
        ) : recording ? (
          <View style={styles.live}>
            <View style={styles.dot} />
            <Text style={styles.liveTime}>{clockOf(rec.elapsed / 1000)}</Text>
            <Animated.View style={[styles.slide, { transform: [{ translateX: slide }] }]}>
              <Ionicons name="chevron-back" size={16} color={colors.soft} />
              <Text style={styles.slideText}>Slide to cancel</Text>
            </Animated.View>
          </View>
        ) : (
          <>
            {!editing && (
              <Pressable style={styles.side} hitSlop={6} onPress={() => setSheet(true)} accessibilityLabel="Attach">
                <Ionicons name="add" size={28} color={colors.soft} />
              </Pressable>
            )}
            <TextInput
              ref={input} style={styles.input} placeholder={staged.length ? 'Add a caption' : 'Message'} placeholderTextColor={colors.soft}
              multiline value={text}
              onChangeText={(v) => { setText(v); if (v.trim()) presence.active(conversationId, me) }}
            />
          </>
        )}

        {sendsNow || editing ? (
          <Pressable style={[styles.round, (busy || (editing && !hasWords)) && styles.dim]} onPress={send} disabled={busy || (!!editing && !hasWords)} accessibilityLabel={editing ? 'Save' : 'Send'}>
            <Ionicons name={editing ? 'checkmark' : 'send'} size={20} color="#fff" />
          </Pressable>
        ) : (
          <View>
            {rec.phase === 'holding' && (
              <View style={styles.lock} pointerEvents="none">
                <Ionicons name="lock-closed" size={16} color={colors.soft} />
                <Ionicons name="chevron-up" size={16} color={colors.soft} />
              </View>
            )}
            <View {...pan.panHandlers} style={[styles.round, rec.phase === 'holding' && styles.roundHeld]}
              accessible accessibilityRole="button"
              accessibilityLabel={handsFree ? 'Send voice message' : 'Hold to record a voice message'}>
              <Ionicons name={handsFree ? 'send' : 'mic'} size={rec.phase === 'holding' ? 28 : 22} color="#fff" />
            </View>
          </View>
        )}
      </View>

      <Modal visible={sheet} transparent animationType="fade" onRequestClose={() => setSheet(false)}>
        <Pressable style={styles.shade} onPress={() => setSheet(false)}>
          <View style={styles.sheet}>
            {([['camera', 'camera-outline', 'Camera'], ['photos', 'images-outline', 'Photos'], ['files', 'document-outline', 'File']] as const).map(([key, icon, label]) => (
              <Pressable key={key} style={({ pressed }) => [styles.sheetRow, pressed && styles.pressed]} onPress={() => void pick(key)}>
                <Ionicons name={icon} size={24} color={colors.brand} />
                <Text style={styles.sheetText}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  fill: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 6, paddingHorizontal: 6, paddingVertical: 6 },
  side: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, minHeight: 44, maxHeight: 130, backgroundColor: '#eef0f2', borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10, fontSize: 16, color: colors.text },
  round: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' },
  roundHeld: { transform: [{ scale: 1.5 }], backgroundColor: '#0d5f59' },
  dim: { opacity: 0.5 },
  lock: { position: 'absolute', bottom: 74, alignSelf: 'center', alignItems: 'center', gap: 2, paddingVertical: 10, paddingHorizontal: 8, borderRadius: 18, backgroundColor: colors.card, elevation: 3, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  live: { flex: 1, height: 46, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger },
  dotPaused: { backgroundColor: colors.soft },
  liveTime: { fontSize: 16, color: colors.text, fontVariant: ['tabular-nums'], minWidth: 42 },
  liveBars: { flex: 1, height: 26, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 2, overflow: 'hidden' },
  liveBar: { width: 3, borderRadius: 1.5, backgroundColor: colors.brand },
  slide: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2 },
  slideText: { fontSize: 15, color: colors.soft },
  hint: { position: 'absolute', top: -40, alignSelf: 'center', backgroundColor: '#111418e6', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16 },
  hintText: { color: '#fff', fontSize: 13 },
  context: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingTop: 8 },
  contextBar: { width: 3, alignSelf: 'stretch', borderRadius: 2, backgroundColor: colors.brand },
  contextWho: { fontSize: 13, fontWeight: '700', color: colors.brand },
  contextWhat: { fontSize: 13, color: colors.soft },
  staged: { maxHeight: 96 }, stagedIn: { gap: 8, paddingHorizontal: 10, paddingTop: 8 },
  stagedItem: { width: 76, height: 76 },
  stagedPicture: { width: 76, height: 76, borderRadius: 10, backgroundColor: '#eef0f2' },
  stagedFile: { alignItems: 'center', justifyContent: 'center', padding: 4 },
  stagedName: { fontSize: 9, color: colors.soft, textAlign: 'center' },
  stagedRemove: { position: 'absolute', top: -4, right: -4, width: 20, height: 20, borderRadius: 10, backgroundColor: '#111418cc', alignItems: 'center', justifyContent: 'center' },
  shade: { flex: 1, backgroundColor: '#00000055', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingVertical: 10, paddingBottom: 28 },
  sheetRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 22, paddingVertical: 14 },
  sheetText: { fontSize: 16, color: colors.text },
  pressed: { backgroundColor: '#eef0f2' },
})
