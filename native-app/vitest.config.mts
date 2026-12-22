import path from 'node:path'
import { defineConfig } from 'vitest/config'

// The app's rules (sync, outbox, sign-in, the phone's database) without a
// phone: expo-sqlite is stood in for by Node's own SQLite, which is the same
// engine. Screens are not tested here.
export default defineConfig({
  root: import.meta.dirname,
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
  resolve: {
    alias: {
      'expo-sqlite': path.resolve(import.meta.dirname, 'test/expo-sqlite.ts'),
      'expo-crypto': path.resolve(import.meta.dirname, 'test/expo-crypto.ts'),
    },
  },
})
