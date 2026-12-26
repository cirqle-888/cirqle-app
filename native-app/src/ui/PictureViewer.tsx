import Ionicons from '@expo/vector-icons/Ionicons'
import { Image } from 'expo-image'
import * as Sharing from 'expo-sharing'
import { useEffect, useState } from 'react'
import { ActivityIndicator, Alert, Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as files from '../files'
import type { Attachment } from '../types'

/** A picture on the whole screen. It is brought to the phone in full, so it opens again with no connection. */
export function PictureViewer({ a, title, onClose }: { a: Attachment; title: string; onClose: () => void }) {
  const [uri, setUri] = useState<string | null>(() => files.onPhone(a))
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (uri) return
    let here = true
    files.bring(a).then(u => { if (here) setUri(u) }, () => { if (here) setFailed(true) })
    return () => { here = false }
  }, [a, uri])

  const share = async () => {
    if (!uri) return
    try { await Sharing.shareAsync(uri, { mimeType: a.mimeType ?? undefined, dialogTitle: a.fileName }) }
    catch { Alert.alert('Could not share', 'Try again.') }
  }
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <SafeAreaView style={styles.root}>
        <View style={styles.bar}>
          <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close"><Ionicons name="arrow-back" size={26} color="#fff" /></Pressable>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          <Pressable onPress={share} hitSlop={12} disabled={!uri} accessibilityLabel="Share or save"><Ionicons name="share-outline" size={24} color={uri ? '#fff' : '#666'} /></Pressable>
        </View>
        <View style={styles.stage}>
          {/* The small copy shows at once; the full one takes its place when it is here. */}
          {(uri ?? a.thumbUrl ?? a.url) && <Image source={uri ? { uri } : { uri: (a.thumbUrl ?? a.url)!, cacheKey: a.id }} style={styles.fill} contentFit="contain" />}
          {!uri && !failed && <ActivityIndicator color="#fff" style={styles.wait} />}
          {failed && <Text style={styles.failed}>Could not load the full picture. Check your connection.</Text>}
        </View>
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' }, fill: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 12 },
  title: { flex: 1, color: '#fff', fontSize: 16, fontWeight: '600' },
  stage: { flex: 1 },
  wait: { position: 'absolute', alignSelf: 'center', top: '48%' },
  failed: { position: 'absolute', bottom: 40, alignSelf: 'center', color: '#fff', fontSize: 13 },
})
