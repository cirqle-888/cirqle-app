import Ionicons from '@expo/vector-icons/Ionicons'
import { memo, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native'
import { colors } from '../config'
import * as db from '../db'
import * as player from '../player'
import * as sync from '../sync'
import type { Message } from '../types'
import { barsFrom, clockOf } from './format'

const BARS = 34

/**
 * A voice note as WhatsApp shows one: play or pause, a waveform that fills as
 * it plays and can be dragged, the time, the speed. It plays from the phone's
 * own copy; the first play downloads it once.
 */
export const VoiceBubble = memo(function VoiceBubble({ m, mine }: { m: Message; mine: boolean }) {
  // The blue mic: someone listened to my note, or I listened to theirs (remembered on this phone).
  const heard = useSyncExternalStore(sync.onChange, () => !mine && db.wasPlayed(m.id))
  const played = mine ? (m.playedByIds?.length ?? 0) > 0 : heard
  const now = player.useVoice(m.id)
  const left = player.useLeftAt(m.id)
  const rate = player.useRate()
  const bars = useMemo(() => barsFrom(m.metadata?.peaks ?? [], BARS), [m.metadata?.peaks])
  const width = useRef(1)
  /** While a finger drags the waveform, the bars follow it, not the sound. */
  const [drag, setDrag] = useState<number | null>(null)

  const active = now.id === m.id
  const total = active && now.duration > 0 ? now.duration : (m.metadata?.durationMs ?? 0) / 1000
  const at = active ? now.position : left
  const fraction = drag ?? (total > 0 ? Math.min(1, at / total) : 0)
  const sending = m.local === 'sending'

  const press = () => {
    if (m.local === 'failed') return
    if (!active || !now.playing) sync.played(m)
    void player.toggle(m)
  }
  const place = (e: GestureResponderEvent) => Math.max(0, Math.min(1, e.nativeEvent.locationX / width.current))

  return (
    <View style={styles.row}>
      <Pressable onPress={press} hitSlop={10} style={styles.play} accessibilityRole="button"
        accessibilityLabel={active && now.playing ? 'Pause voice message' : 'Play voice message'}>
        {active && now.loading
          ? <ActivityIndicator color={colors.brand} />
          : <Ionicons name={now.failed ? 'refresh' : active && now.playing ? 'pause' : 'play'} size={30} color={mine ? '#4a6b47' : colors.soft} />}
      </Pressable>
      <View style={styles.fill}>
        <View
          style={styles.wave}
          onLayout={e => { width.current = Math.max(1, e.nativeEvent.layout.width) }}
          onStartShouldSetResponder={() => !sending}
          onMoveShouldSetResponder={() => !sending}
          // A drag along the waveform is a seek, not the bubble's swipe-to-reply.
          onResponderTerminationRequest={() => false}
          onResponderGrant={e => setDrag(place(e))}
          onResponderMove={e => setDrag(place(e))}
          onResponderRelease={(e) => { player.seek(m, place(e)); setDrag(null) }}
          onResponderTerminate={() => setDrag(null)}
        >
          <View style={styles.bars} pointerEvents="none">
            {bars.map((p, i) => (
              <View key={i} style={[styles.bar, { height: 4 + p * 22, backgroundColor: i / BARS < fraction ? colors.brand : mine ? '#9dbf98' : '#c5cad1' }]} />
            ))}
          </View>
        </View>
        <View style={styles.under}>
          <Text style={styles.time}>{clockOf(active || at > 0 ? at : total)}</Text>
          {now.failed && <Text style={styles.failed}>Could not load. Tap to try again.</Text>}
        </View>
      </View>
      {active
        ? <Pressable onPress={player.nextRate} hitSlop={8} style={styles.rate} accessibilityLabel="Playback speed"><Text style={styles.rateText}>{rate}×</Text></Pressable>
        : <Ionicons name="mic" size={20} color={played ? '#34b7f1' : mine ? '#8aa886' : colors.brand} style={styles.mic} />}
    </View>
  )
})

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 230, paddingTop: 2 },
  fill: { flex: 1 },
  play: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center' },
  wave: { height: 30, justifyContent: 'center' },
  bars: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  bar: { width: 3, borderRadius: 1.5 },
  under: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  time: { fontSize: 11, color: colors.soft, fontVariant: ['tabular-nums'] },
  failed: { fontSize: 11, color: colors.danger },
  rate: { minWidth: 38, paddingVertical: 4, paddingHorizontal: 6, borderRadius: 12, backgroundColor: '#00000014', alignItems: 'center' },
  rateText: { fontSize: 12, fontWeight: '700', color: colors.text },
  mic: { width: 24, textAlign: 'center' },
})
