// Applies Cirqle's native Android settings on top of the project Capacitor
// generates. Run from mobile/:  node scripts/patch-android-native.mjs
//
// mobile/android/ is generated (`cap add android`) and git-ignored, so nothing
// edited in there by hand survives a regenerate. Everything the app needs that
// the stock template does not have lives HERE and is re-applied on every build
// by scripts/build-android.sh. Idempotent: running it twice changes nothing.
//
// What it fixes, and why:
//
// 1. KEYBOARD GAP. The template sets no `windowSoftInputMode`, so Android
//    picks one itself and, for a WebView, picks "pan": it slides the whole
//    window up to keep the field in view. Capacitor 8 ALSO shrinks the WebView
//    by the keyboard's height (core SystemBars plugin). Both happen, so the app
//    ends up pushed too far up with a strip of bare window between it and the
//    keyboard. `adjustResize` tells Android not to pan; Capacitor's own resize
//    is then the only thing that moves.
//
// 2. WHITE STRIP / WHITE FLASH. That bare window was white in every theme.
//    The window background now follows day/night (white / the app's dark
//    #0b0f1a), so anything not yet painted matches the app instead of flashing.
//
// 3. STRETCHED COVER. The template's launch theme set a full-screen PNG as
//    `android:background`, which Android stretches to the screen's shape — a
//    3:5 image on a 9:20 phone, so the round logo came out as an oval. The
//    launch screen is now the Android 12 splash: a solid colour, the logo
//    drawn at its own size, and (Android 12+) a wordmark at the bottom. None of
//    it is ever scaled out of proportion.
//
// 4. MICROPHONE. Voice notes record through the WebView's getUserMedia, which
//    asks Android for RECORD_AUDIO at run time. A permission the manifest does
//    not declare is refused without any prompt, so the mic button only ever
//    showed "Allow the microphone to record" with nothing to allow (the app's
//    permissions page listed none at all). Declared here, with the audio
//    settings permission the WebView wants beside it.
//
// 5. NO CLOUD BACKUP. The template allows Android's device backup, which would
//    copy the sign-in cookies, push token and last route to Google and restore
//    them onto another phone. Off.
//
// 6. cirqle:// LINKS open the app (the desktop app and shared links use the
//    scheme; the web app's MobileShell already listens for them).
//
// 7. KEYBOARD GAP, AGAIN (from the build after 0.13.0). With `adjustResize` Android shortens the
//    window for the keyboard. On Android 10 to 14 Capacitor's SystemBars
//    plugin can STILL pad the WebView by the keyboard's height on top of that
//    (it does so for any page with viewport-fit=cover), and the typing box
//    ends up at the top of the screen above a blank strip. MainActivity now
//    checks, before each frame is drawn, how much of the WebView the keyboard
//    really covers and takes away padding beyond that. It only ever removes
//    padding, so where Capacitor's padding is right (Android 15+, edge to
//    edge) nothing changes. The web app also drops viewport-fit=cover on
//    these Android versions (public/theme-init.js), which fixes builds
//    already installed; this is the same fix from the native side.
//
// 8. LIGHT MODE STAYS LIGHT. On a phone set to dark, Android (MIUI's forced
//    dark mode in particular) darkened the page even when the person had
//    picked Light in the app. The theme and the WebView now both say that
//    force-dark is not wanted; the page picks its own colours.
//
// 10. VOICE NOTES TO THE EAR. Held to the ear while a voice note plays, the
//    screen goes dark and the note carries on through the earpiece, quietly,
//    as in WhatsApp; away from the ear it goes back to the loudspeaker. The
//    WebView can only play to the loudspeaker, so a small plugin of our own
//    (native/android/java/VoiceEarPlugin.java, registered by MainActivity)
//    watches the proximity sensor and plays the note there. Needs WAKE_LOCK
//    for the dark screen.
//
// 12. CHATS FETCHED WHILE CLOSED. Cirqle's own push service draws chat alerts
//    and keeps the chat's newest messages for the page (see section 12).
import { readFile, writeFile, mkdir, copyFile, readdir, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'

const APP = 'android/app/src/main'
const RES = join(APP, 'res')
const OVERLAY = 'native/android/res'

if (!existsSync(join(APP, 'AndroidManifest.xml'))) {
  console.error('✗ android/ not found — run `npx cap add android` first.')
  process.exit(1)
}

const changed = []
async function write(path, content) {
  await mkdir(dirname(path), { recursive: true })
  const before = existsSync(path) ? await readFile(path, 'utf8') : null
  if (before === content) return
  await writeFile(path, content)
  changed.push(path)
}

// ── 1. Manifest: resize for the keyboard, never pan ────────────────────────
{
  const path = join(APP, 'AndroidManifest.xml')
  let xml = await readFile(path, 'utf8')
  const activity = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/s.exec(xml)
    ?? /<activity\b[^>]*>/s.exec(xml)
  if (!activity) { console.error('✗ No <activity> in AndroidManifest.xml'); process.exit(1) }
  let tag = activity[0]
  if (/android:windowSoftInputMode="[^"]*"/.test(tag)) {
    tag = tag.replace(/android:windowSoftInputMode="[^"]*"/, 'android:windowSoftInputMode="adjustResize"')
  } else {
    tag = tag.replace(/<activity\b/, '<activity\n            android:windowSoftInputMode="adjustResize"')
  }
  await write(path, xml.replace(activity[0], tag))
}

// ── 1b. Manifest: the microphone, no cloud backup, cirqle:// links ──────────
{
  const path = join(APP, 'AndroidManifest.xml')
  let xml = await readFile(path, 'utf8')
  for (const perm of ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS', 'android.permission.WAKE_LOCK']) {
    if (xml.includes(`android:name="${perm}"`)) continue
    xml = xml.replace(/<\/manifest>\s*$/, `    <uses-permission android:name="${perm}" />\n</manifest>\n`)
  }
  xml = /android:allowBackup="[^"]*"/.test(xml)
    ? xml.replace(/android:allowBackup="[^"]*"/, 'android:allowBackup="false"')
    : xml.replace(/<application\b/, '<application\n        android:allowBackup="false"')
  if (!xml.includes('android:scheme="cirqle"')) {
    const activity = /<activity\b[^>]*android:name="\.MainActivity"[\s\S]*?<\/activity>/.exec(xml)
    if (activity) {
      const withLinks = activity[0].replace(/<\/activity>/, `    <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="cirqle" />
            </intent-filter>
        </activity>`)
      xml = xml.replace(activity[0], withLinks)
    }
  }
  // https://app.cirqle.work/dashboard/… links (a chat link shared in WhatsApp)
  // open the app, not the browser. autoVerify makes Android check
  // /.well-known/assetlinks.json on the site, so no "open with" question.
  if (!xml.includes('android:host="app.cirqle.work"')) {
    const activity = /<activity\b[^>]*android:name="\.MainActivity"[\s\S]*?<\/activity>/.exec(xml)
    if (activity) {
      const withLinks = activity[0].replace(/<\/activity>/, `    <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="app.cirqle.work" android:pathPrefix="/dashboard" />
            </intent-filter>
        </activity>`)
      xml = xml.replace(activity[0], withLinks)
    }
  }
  for (const must of ['android.permission.RECORD_AUDIO', 'android:allowBackup="false"']) {
    if (!xml.includes(must)) { console.error(`✗ AndroidManifest.xml: could not apply ${must}`); process.exit(1) }
  }
  await write(path, xml)
}

// ── 2. Colours: the window behind the WebView follows day / night ──────────
const colors = hex => `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="cirqle_window_background">${hex}</color>
</resources>
`
await write(join(RES, 'values/cirqle_colors.xml'), colors('#FFFFFF'))
await write(join(RES, 'values-night/cirqle_colors.xml'), colors('#0B0F1A'))

// ── 3. Themes: Android 12 splash, no stretched bitmap anywhere ─────────────
const FORCE_DARK_OFF = '\n        <item name="android:forceDarkAllowed">false</item>'
const styles = (branding, noForceDark = false) => `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by mobile/scripts/patch-android-native.mjs — edit it there. -->
<resources>

    <style name="AppTheme" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="android:windowBackground">@color/cirqle_window_background</item>${noForceDark ? FORCE_DARK_OFF : ''}
    </style>

    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@null</item>
        <item name="android:windowBackground">@color/cirqle_window_background</item>${noForceDark ? FORCE_DARK_OFF : ''}
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="windowSplashScreenBackground">@color/cirqle_window_background</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/cirqle_splash_icon</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>${branding
          ? '\n        <item name="android:windowSplashScreenBrandingImage">@drawable/cirqle_splash_branding</item>'
          : ''}
    </style>
</resources>
`
await write(join(RES, 'values/styles.xml'), styles(false))
// The wordmark strip is an Android 12 (API 31) attribute; older versions get
// the same screen without it.
await write(join(RES, 'values-v31/styles.xml'), styles(true, true))

// ── 3b. Light mode stays light: no forced dark on the app's windows ────────
// `android:forceDarkAllowed` exists from Android 10 (API 29), so it lives in
// its own theme overlay that the two styles above pick up there.
await write(join(RES, 'values-v29/styles.xml'), styles(false, true))

// ── 4. Launch artwork (generated by scripts/generate-splash.mjs) ───────────
async function copyTree(from, to) {
  for (const name of await readdir(from)) {
    const src = join(from, name), dst = join(to, name)
    if ((await stat(src)).isDirectory()) { await copyTree(src, dst); continue }
    await mkdir(dirname(dst), { recursive: true })
    const same = existsSync(dst)
      && (await readFile(src)).equals(await readFile(dst))
    if (!same) { await copyFile(src, dst); changed.push(dst) }
  }
}
if (!existsSync(OVERLAY)) {
  console.error(`✗ ${OVERLAY} missing — run \`node mobile/scripts/generate-splash.mjs\` from the repo root.`)
  process.exit(1)
}
await copyTree(OVERLAY, RES)

// ── 5. MainActivity: one keyboard resize, and no forced dark ────────────────
// See points 7 and 8 at the top. The activity Capacitor generates is an empty
// subclass of BridgeActivity; this replaces it. Everything is wrapped so that a
// surprise on some phone leaves the stock Capacitor behaviour, never a crash.
{
  const { appId } = JSON.parse(await readFile('capacitor.config.json', 'utf8'))
  const path = join(APP, 'java', ...appId.split('.'), 'MainActivity.java')
  if (!existsSync(path)) { console.error(`✗ ${path} not found — has the appId changed?`); process.exit(1) }
  await write(path, `package ${appId};

import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebView;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

// Written by mobile/scripts/patch-android-native.mjs — edit it there.
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Cirqle's own plugins, before the bridge starts (Capacitor's rule).
        registerPlugin(VoiceEarPlugin.class);
        super.onCreate(savedInstanceState);
        try {
            WebView webView = getBridge() == null ? null : getBridge().getWebView();
            if (webView == null) return;
            // Light mode stays light on a phone set to dark: the page picks its
            // own colours (Android 10+ would otherwise darken it).
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) webView.setForceDarkAllowed(false);
            oneKeyboardResize(webView);
        } catch (Throwable ignored) {
            // Stock Capacitor behaviour is what is left.
        }
    }

    /**
     * The WebView must be shortened for the keyboard exactly once. Android
     * (adjustResize) does it by shortening the window; Capacitor's SystemBars
     * plugin does it by padding the WebView's parent. On Android 10 to 14 both
     * can happen, and the page ends up a keyboard's height too short. Before
     * each frame: if the parent is padded for the keyboard by more than the
     * keyboard really covers of it, take the extra away. Only ever removes
     * padding.
     */
    private void oneKeyboardResize(WebView webView) {
        if (!(webView.getParent() instanceof View)) return;
        final View box = (View) webView.getParent();
        final Rect visible = new Rect();
        final int[] at = new int[2];
        box.getViewTreeObserver().addOnPreDrawListener(() -> {
            try {
                int pad = box.getPaddingBottom();
                if (pad <= 0 || box.getHeight() <= 0) return true;
                WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(box);
                if (insets == null || !insets.isVisible(WindowInsetsCompat.Type.ime())) return true;
                box.getWindowVisibleDisplayFrame(visible);
                if (visible.isEmpty()) return true;
                box.getLocationOnScreen(at);
                int covered = Math.max(0, at[1] + box.getHeight() - visible.bottom);
                if (pad <= covered) return true;
                box.setPadding(box.getPaddingLeft(), box.getPaddingTop(), box.getPaddingRight(), covered);
                return false; // lay out again with the right padding before drawing
            } catch (Throwable ignored) {
                return true;
            }
        });
    }
}
`)
}

// ── 10. Cirqle's own plugins (native/android/java) ─────────────────────────
// Kept in the same package as MainActivity, so no import is needed there.
{
  const { appId } = JSON.parse(await readFile('capacitor.config.json', 'utf8'))
  const dir = join(APP, 'java', ...appId.split('.'))
  for (const name of await readdir('native/android/java')) {
    if (!name.endsWith('.java')) continue
    const src = await readFile(join('native/android/java', name), 'utf8')
    if (!src.startsWith(`package ${appId};`)) {
      console.error(`✗ native/android/java/${name} must start with "package ${appId};"`)
      process.exit(1)
    }
    await write(join(dir, name), src)
  }
}

// ── 9. Google Play build: mark it, so the web app hides the APK updater ─────
// Play does not allow an app it distributes to update itself any other way
// than through Play. The web app (src/lib/native.ts isPlayStoreBuild) hides
// the "Update available / Download APK" banner when the WebView's user agent
// carries this marker. Only CIRQLE_STORE=play builds get it; the sideloaded
// APK keeps its updater. `cap sync` rewrites this file on every build, so a
// sideload build after a Play build never keeps the marker.
{
  const path = join(APP, 'assets/capacitor.config.json')
  if (existsSync(path)) {
    const config = JSON.parse(await readFile(path, 'utf8'))
    config.android = config.android ?? {}
    if (process.env.CIRQLE_STORE === 'play') {
      config.android.appendUserAgent = 'CirqleStore/play'
      console.log('▶ Google Play build: APK update banner off (Play delivers updates).')
    } else {
      delete config.android.appendUserAgent
    }
    await write(path, JSON.stringify(config, null, 2) + '\n')
  } else if (process.env.CIRQLE_STORE === 'play') {
    console.error('✗ assets/capacitor.config.json not found — run `npx cap sync android` first.')
    process.exit(1)
  }
}

// ── 11. Photos to the gallery: Cirqle's GallerySaver plugin ─────────────────
// Save on a chat picture puts it in the phone's gallery (a "Cirqle" album),
// as WhatsApp does. The WebView cannot reach the gallery, so a small plugin
// of our own does it (native/android/java/GallerySaverPlugin.java). Android
// 10+ needs no permission for that; Android 9 and earlier need storage,
// declared for those versions only. The plugin sits in MainActivity's
// package, so no import is needed; it must be registered before the bridge
// starts.
{
  const { appId } = JSON.parse(await readFile('capacitor.config.json', 'utf8'))
  const dir = join(APP, 'java', ...appId.split('.'))
  const src = await readFile('native/android/java/GallerySaverPlugin.java', 'utf8')
  if (!src.startsWith(`package ${appId};`)) {
    console.error(`✗ native/android/java/GallerySaverPlugin.java must start with "package ${appId};"`)
    process.exit(1)
  }
  await write(join(dir, 'GallerySaverPlugin.java'), src)

  const activityPath = join(dir, 'MainActivity.java')
  let activity = await readFile(activityPath, 'utf8')
  if (!activity.includes('registerPlugin(GallerySaverPlugin.class);')) {
    const start = 'super.onCreate(savedInstanceState);'
    if (!activity.includes(start)) { console.error('✗ MainActivity.java: nowhere to register GallerySaverPlugin'); process.exit(1) }
    activity = activity.replace(start, `registerPlugin(GallerySaverPlugin.class);\n        ${start}`)
    await writeFile(activityPath, activity)
  }

  const manifestPath = join(APP, 'AndroidManifest.xml')
  let xml = await readFile(manifestPath, 'utf8')
  if (!xml.includes('android.permission.WRITE_EXTERNAL_STORAGE')) {
    xml = xml.replace(/<\/manifest>\s*$/, '    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />\n</manifest>\n')
    await write(manifestPath, xml)
  }
}

// ── 12. Chats fetched while the app is closed ──────────────────────────────
// A chat push used to be drawn by Android with none of the app's code
// running. Cirqle's own push service (native/android/java/
// CirqleMessagingService.java) takes the push plugin's place: it draws the
// same alert, then fetches the chat's newest messages and keeps them for the
// page (CirqleInboxPlugin, registered here), so the chat opens on them even
// with no connection. It extends the plugin's service, so tokens and pushes
// with the app open work as before.
{
  const { appId } = JSON.parse(await readFile('capacitor.config.json', 'utf8'))
  const dir = join(APP, 'java', ...appId.split('.'))
  const activityPath = join(dir, 'MainActivity.java')
  let activity = await readFile(activityPath, 'utf8')
  if (!activity.includes('registerPlugin(CirqleInboxPlugin.class);')) {
    const start = 'super.onCreate(savedInstanceState);'
    if (!activity.includes(start)) { console.error('✗ MainActivity.java: nowhere to register CirqleInboxPlugin'); process.exit(1) }
    activity = activity.replace(start, `registerPlugin(CirqleInboxPlugin.class);\n        ${start}`)
    await write(activityPath, activity)
  }

  const manifestPath = join(APP, 'AndroidManifest.xml')
  let xml = await readFile(manifestPath, 'utf8')
  if (!xml.includes('xmlns:tools=')) xml = xml.replace(/<manifest\b/, '<manifest xmlns:tools="http://schemas.android.com/tools"')
  if (!xml.includes('android:name=".CirqleMessagingService"')) {
    xml = xml.replace(/<\/application>/, `    <service android:name="com.capacitorjs.plugins.pushnotifications.MessagingService" tools:node="remove" />
        <service android:name=".CirqleMessagingService" android:exported="false">
            <intent-filter>
                <action android:name="com.google.firebase.MESSAGING_EVENT" />
            </intent-filter>
        </service>
    </application>`)
  }
  await write(manifestPath, xml)

  // The service is compiled as part of the app, and the app does not see the
  // push plugin's own libraries (the plugin declares Firebase as
  // `implementation`, which stays private to it). Without this line the build
  // stops at "cannot access FirebaseMessagingService". The version is read
  // from the plugin, so the app and the plugin never use two different ones.
  const gradlePath = 'android/app/build.gradle'
  let gradle = await readFile(gradlePath, 'utf8')
  if (!gradle.includes('com.google.firebase:firebase-messaging')) {
    const pluginGradle = await readFile('node_modules/@capacitor/push-notifications/android/build.gradle', 'utf8')
    const version = pluginGradle.match(/firebaseMessagingVersion\s*:\s*'([^']+)'/)?.[1]
    const anchor = "implementation project(':capacitor-android')"
    if (!version || !gradle.includes(anchor)) { console.error('✗ app/build.gradle: could not add Firebase Messaging for CirqleMessagingService'); process.exit(1) }
    gradle = gradle.replace(anchor, `${anchor}\n    implementation "com.google.firebase:firebase-messaging:${version}"`)
    await write(gradlePath, gradle)
  }
}

console.log(changed.length
  ? `✓ Native Android settings applied (${changed.length} file${changed.length === 1 ? '' : 's'} updated).`
  : '✓ Native Android settings already in place.')
