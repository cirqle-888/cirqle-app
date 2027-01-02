import { useState } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput } from 'react-native'
import { colors } from '../config'
import { supabase } from '../supabase'

export function Login({ onDone, problem }: { onDone: () => void; problem: string | null }) {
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

const styles = StyleSheet.create({
  login: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  brand: { fontSize: 34, fontWeight: '700', color: colors.text }, soft: { color: colors.soft, fontSize: 14 },
  field: { borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, color: colors.text },
  button: { backgroundColor: colors.brand, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 15 }, dim: { opacity: 0.5 }, error: { color: colors.danger, fontSize: 13 },
})
