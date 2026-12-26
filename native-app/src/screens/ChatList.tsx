import { Image } from 'expo-image'
import { useEffect, useMemo, useState } from 'react'
import { Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { colors } from '../config'
import * as db from '../db'
import * as sync from '../sync'
import type { Conversation, Me } from '../types'
import { timeOrDay } from '../ui/format'
import { titleOf } from './Chat'

export function ChatList({ onOpen, onSignOut, me }: { onOpen: (id: string) => void; onSignOut: () => void; me: Me | null }) {
  const [rows, setRows] = useState<Conversation[]>(() => db.readConversations())
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const off = sync.onChange(() => setRows(db.readConversations()))
    return off
  }, [])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? rows.filter(c => titleOf(c).toLowerCase().includes(q)) : rows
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
            {c.pictureUrl
              ? <Image source={{ uri: c.pictureUrl }} style={styles.avatar} contentFit="cover" />
              : <View style={styles.avatar}><Text style={styles.avatarText}>{titleOf(c).slice(0, 1).toUpperCase()}</Text></View>}
            <View style={styles.fill}>
              <View style={styles.rowTop}>
                <Text style={[styles.rowTitle, c.unread > 0 && styles.bold]} numberOfLines={1}>{titleOf(c)}</Text>
                {c.lastMessage && <Text style={styles.time}>{timeOrDay(c.lastMessage.createdAt)}</Text>}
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

const styles = StyleSheet.create({
  fill: { flex: 1 }, soft: { color: colors.soft, fontSize: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, backgroundColor: colors.card },
  headerTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  link: { color: colors.brand, fontSize: 15, fontWeight: '600' },
  search: { margin: 12, backgroundColor: '#eef0f2', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, color: colors.text },
  empty: { textAlign: 'center', marginTop: 40 },
  row: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 11, alignItems: 'center' }, pressed: { backgroundColor: '#eef0f2' },
  avatar: { width: 46, height: 46, borderRadius: 23, backgroundColor: '#cfe9e6', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.brand, fontWeight: '700', fontSize: 18 },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  rowTitle: { flex: 1, fontSize: 16, color: colors.text }, bold: { fontWeight: '700' }, time: { fontSize: 12, color: colors.soft },
  preview: { flex: 1, fontSize: 14, color: colors.soft, marginTop: 2 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.badge, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
})
