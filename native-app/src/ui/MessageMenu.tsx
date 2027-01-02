import Ionicons from '@expo/vector-icons/Ionicons'
import { useState } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { colors } from '../config'
import type { Message } from '../types'

export type MenuAction = 'reply' | 'copy' | 'share' | 'edit' | 'delete'
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏']
const MORE = ['👏', '🔥', '🎉', '✅', '👌', '💯', '🤝', '👀', '😊', '😍', '🤔', '😅', '😭', '😡', '🙌', '💪', '⭐', '❌', '⏳', '📌', '☕', '🚀', '💡', '🤣']

/** Hold a message: react with one tap, or reply, copy, share, edit, delete. */
export function MessageMenu({ m, mine, meId, onReact, onPick, onClose }: {
  m: Message; mine: boolean; meId: string
  onReact: (emoji: string) => void; onPick: (action: MenuAction) => void; onClose: () => void
}) {
  const [more, setMore] = useState(false)
  const chosen = (emoji: string) => (m.reactions?.[emoji] ?? []).includes(meId)
  const rows: [MenuAction, keyof typeof Ionicons.glyphMap, string, boolean][] = [
    ['reply', 'arrow-undo-outline', 'Reply', true],
    ['copy', 'copy-outline', 'Copy', !!m.body],
    ['share', 'share-outline', 'Share', m.attachments.length > 0],
    ['edit', 'create-outline', 'Edit', mine && m.kind === 'text'],
    ['delete', 'trash-outline', 'Delete for everyone', mine],
  ]
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.shade} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <View style={styles.emojis}>
            {QUICK.map(e => (
              <Pressable key={e} onPress={() => onReact(e)} style={[styles.emoji, chosen(e) && styles.emojiChosen]} accessibilityLabel={`React ${e}`}>
                <Text style={styles.emojiText}>{e}</Text>
              </Pressable>
            ))}
            <Pressable onPress={() => setMore(v => !v)} style={styles.emoji} accessibilityLabel="More reactions">
              <Ionicons name={more ? 'chevron-up' : 'add'} size={24} color={colors.soft} />
            </Pressable>
          </View>
          {more && (
            <ScrollView style={styles.more} contentContainerStyle={styles.moreIn}>
              {MORE.map(e => (
                <Pressable key={e} onPress={() => onReact(e)} style={[styles.emoji, chosen(e) && styles.emojiChosen]}><Text style={styles.emojiText}>{e}</Text></Pressable>
              ))}
            </ScrollView>
          )}
          {rows.filter(r => r[3]).map(([key, icon, label]) => (
            <Pressable key={key} onPress={() => onPick(key)} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
              <Ionicons name={icon} size={22} color={key === 'delete' ? colors.danger : colors.text} />
              <Text style={[styles.rowText, key === 'delete' && styles.danger]}>{label}</Text>
            </Pressable>
          ))}
        </Pressable>
      </Pressable>
    </Modal>
  )
}

const styles = StyleSheet.create({
  shade: { flex: 1, backgroundColor: '#00000066', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingTop: 12, paddingBottom: 28 },
  emojis: { flexDirection: 'row', justifyContent: 'space-around', paddingHorizontal: 10, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  emoji: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  emojiChosen: { backgroundColor: '#e3f4f2' },
  emojiText: { fontSize: 26 },
  more: { maxHeight: 150 }, moreIn: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 22, paddingVertical: 14 },
  rowText: { fontSize: 16, color: colors.text }, danger: { color: colors.danger },
  pressed: { backgroundColor: '#eef0f2' },
})
