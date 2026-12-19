// Applies Cirqle's native iPhone settings on top of the project Capacitor
// generates (native apps, phase 4). Run from mobile/:  node scripts/patch-ios-native.mjs
//
// mobile/ios/ is generated (`cap add ios`) and git-ignored, like android/, so
// everything the iPhone app needs beyond the stock template lives HERE and is
// re-applied by scripts/build-ios.sh. Idempotent: running it twice changes nothing.
//
// 1. MICROPHONE. Voice notes record through the WebView. iOS closes an app
//    that asks for the microphone without saying why in Info.plist.
// 2. BACKGROUND. "remote-notification" lets a push wake the app to fetch
//    (phase 3 on iPhone); "audio" keeps a voice note playing with the screen
//    locked, as WhatsApp does.
// 3. cirqle:// LINKS open the app (the desktop app and shared links use them).
// 4. NO EXPORT QUESTION. The app uses only the system's HTTPS, so App Store
//    Connect need not ask about encryption on every TestFlight upload.
// 5. PUSH THROUGH FIREBASE. The server sends every phone push through
//    Firebase (src/lib/push/native-send.ts), which needs Firebase's token, not
//    Apple's. AppDelegate hands Apple's token to Firebase and passes Firebase's
//    token to the app. Written with `#if canImport(...)`, so the project still
//    builds before the FirebaseMessaging package is added in Xcode (then the
//    app simply registers no push).
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const APP = 'ios/App/App'
if (!existsSync(join(APP, 'Info.plist'))) {
  console.error('✗ ios/ not found — run `npx cap add ios` first.')
  process.exit(1)
}

const changed = []
async function write(path, content) {
  const before = existsSync(path) ? await readFile(path, 'utf8') : null
  if (before === content) return
  await writeFile(path, content)
  changed.push(path)
}

// ── 1-4. Info.plist ──────────────────────────────────────────────────────────
{
  const path = join(APP, 'Info.plist')
  let xml = await readFile(path, 'utf8')
  const addKey = (key, valueXml) => {
    if (xml.includes(`<key>${key}</key>`)) return
    xml = xml.replace(/<\/dict>\s*<\/plist>\s*$/, `\t<key>${key}</key>\n\t${valueXml}\n</dict>\n</plist>\n`)
  }
  addKey('NSMicrophoneUsageDescription', '<string>Cirqle uses the microphone to record voice notes in team chat.</string>')
  addKey('UIBackgroundModes', '<array>\n\t\t<string>remote-notification</string>\n\t\t<string>audio</string>\n\t</array>')
  addKey('CFBundleURLTypes', '<array>\n\t\t<dict>\n\t\t\t<key>CFBundleURLName</key>\n\t\t\t<string>work.cirqle.app</string>\n\t\t\t<key>CFBundleURLSchemes</key>\n\t\t\t<array>\n\t\t\t\t<string>cirqle</string>\n\t\t\t</array>\n\t\t</dict>\n\t</array>')
  addKey('ITSAppUsesNonExemptEncryption', '<false/>')
  await write(path, xml)
}

// ── 5. AppDelegate: Apple's push token → Firebase → the app ──────────────────
{
  const path = join(APP, 'AppDelegate.swift')
  let swift = await readFile(path, 'utf8')
  if (!swift.includes('// cirqle:firebase-imports')) {
    swift = swift.replace(/import Capacitor\n/, `import Capacitor
// cirqle:firebase-imports
#if canImport(FirebaseCore)
import FirebaseCore
#endif
#if canImport(FirebaseMessaging)
import FirebaseMessaging
#endif
`)
  }
  if (!swift.includes('// cirqle:firebase-configure')) {
    swift = swift.replace(/(didFinishLaunchingWithOptions[^{]*\{\n)/, `$1        // cirqle:firebase-configure
        #if canImport(FirebaseCore)
        if FirebaseApp.app() == nil, Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil {
            FirebaseApp.configure()
        }
        #endif
`)
  }
  if (!swift.includes('// cirqle:push-token')) {
    swift = swift.replace(/\n}\s*$/, `

    // cirqle:push-token — Firebase's token is what the server sends to.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        #if canImport(FirebaseMessaging)
        if FirebaseApp.app() != nil {
            Messaging.messaging().apnsToken = deviceToken
            Messaging.messaging().token { token, error in
                if let error = error {
                    NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
                } else if let token = token {
                    NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: token)
                }
            }
            return
        }
        #endif
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
}
`)
  }
  await write(path, swift)
}

// ── Firebase's settings file, when it is there (git-ignored, like google-services.json) ──
if (existsSync('GoogleService-Info.plist')) {
  const dest = join(APP, 'GoogleService-Info.plist')
  const same = existsSync(dest) && (await readFile(dest, 'utf8')) === (await readFile('GoogleService-Info.plist', 'utf8'))
  if (!same) { await copyFile('GoogleService-Info.plist', dest); changed.push(dest) }
} else {
  console.warn('! mobile/GoogleService-Info.plist not found: the iPhone app will build, but will not receive push.')
}

console.log(changed.length
  ? `✓ Native iPhone settings applied (${changed.length} file${changed.length === 1 ? '' : 's'} updated).`
  : '✓ Native iPhone settings already in place.')
