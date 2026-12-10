// Publish a built Android app so every installed app offers it as an update.
//
// The phone app is installed by hand (no Play Store), so a new native build
// used to mean sending the APK to each person. This puts the signed APK at a
// public address and records it in public/mobile/latest.json; once that file is
// deployed, an installed app with a lower build number shows "Update available"
// (src/components/mobile/update-banner.tsx) and the Download button opens the
// APK in the phone's browser.
//
// The APK must sit on a DIFFERENT host from the app itself: the app's WebView
// keeps links to its own host inside the WebView, where a download does nothing.
//
// It goes to a GitHub Release on the public releases repo (the same one the
// desktop installers use). It used to go to a public Supabase Storage bucket,
// where every phone's 26 MB download counted against the Supabase plan's
// monthly egress; a GitHub Release download costs nothing.
//
// Run from the repo root, after mobile/scripts/build-android.sh:
//
//   node mobile/scripts/publish-android.mjs [--apk <path>] [--notes "what changed"]
//
// Needs the GitHub CLI signed in with write access to the releases repo
// (`gh auth status`). RELEASES_REPO=<owner/name> publishes somewhere else.
//
// The old way is still there for an emergency (GitHub down, no gh on this Mac):
//
//   node --env-file=.env.local mobile/scripts/publish-android.mjs --supabase [...]
//
// Then commit public/mobile/latest.json and deploy. Nothing is offered to
// anyone until that deploy.
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const BUCKET = 'app-releases'
const RELEASES_REPO = process.env.RELEASES_REPO || 'cirqle-888/cirqle-desktop-releases'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 ? process.argv[i + 1] : undefined
}
function fail(message) {
  console.error(`✗ ${message}`)
  process.exit(1)
}

const { versionName, versionCode } = JSON.parse(await readFile(resolve(root, 'mobile/app-version.json'), 'utf8'))
if (!versionName || !Number.isInteger(versionCode)) fail('mobile/app-version.json needs versionName and an integer versionCode.')

const apkPath = resolve(arg('apk') ?? resolve(root, `mobile/dist/Cirqle-${versionName}-release-signed.apk`))
const size = await stat(apkPath).then(s => s.size, () => 0)
if (!size) fail(`No signed APK at ${apkPath}. Build it first: bash mobile/scripts/build-android.sh`)
// A name without the version in it is probably the wrong file — an older build
// published under a newer number would be offered to everyone and never install.
if (!apkPath.includes(versionName)) fail(`${apkPath} does not look like version ${versionName}.`)

// The build number is in the name so a phone's browser never serves an older
// download from its cache under the same address.
const fileName = `Cirqle-${versionName}-${versionCode}.apk`
const sizeMb = (size / 1024 / 1024).toFixed(1)

async function toGitHub() {
  const gh = (args, opts = {}) => execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', ...opts })
  try { gh(['--version']) } catch { fail('The GitHub CLI (gh) is not installed. Install it (brew install gh), run `gh auth login`, and try again — or use --supabase.') }
  // Its own tag family, so desktop releases (v0.15.0) and Android ones never collide.
  const tag = `android-v${versionName}-${versionCode}`
  // gh uploads a file under its own name: stage a copy named with the build number.
  const { mkdtemp, copyFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(resolve(tmpdir(), 'cirqle-apk-'))
  const staged = resolve(dir, fileName)
  await copyFile(apkPath, staged)
  try {
    let exists = true
    try { gh(['release', 'view', tag, '--repo', RELEASES_REPO]) } catch { exists = false }
    console.log(`▶ Uploading ${sizeMb} MB to ${RELEASES_REPO} release ${tag}…`)
    if (exists) {
      gh(['release', 'upload', tag, staged, '--repo', RELEASES_REPO, '--clobber'])
    } else {
      gh(['release', 'create', tag, staged, '--repo', RELEASES_REPO,
        '--title', `Cirqle for Android ${versionName} (build ${versionCode})`,
        '--notes', arg('notes') ?? `Cirqle for Android ${versionName}`,
        // Never "Latest": that badge and the /releases/latest link belong to the desktop app.
        '--latest=false'])
    }
  } catch (e) {
    fail(`GitHub upload failed: ${(e.stderr || e.message || '').toString().trim()}\n  Check \`gh auth status\` and that you can write to ${RELEASES_REPO}.`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  return `https://github.com/${RELEASES_REPO}/releases/download/${tag}/${fileName}`
}

async function toSupabase() {
  const { createClient } = await import('@supabase/supabase-js')
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) fail('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set — run with --env-file=.env.local.')
  const supabase = createClient(url, key, { auth: { persistSession: false } })

  const { data: buckets, error: listError } = await supabase.storage.listBuckets()
  if (listError) fail(`Could not read storage buckets: ${listError.message}`)
  if (!buckets.some(b => b.name === BUCKET)) {
    const { error } = await supabase.storage.createBucket(BUCKET, { public: true })
    if (error) fail(`Could not create the ${BUCKET} bucket: ${error.message}`)
    console.log(`▶ Created public bucket "${BUCKET}".`)
  }

  const objectPath = `android/${fileName}`
  console.log(`▶ Uploading ${sizeMb} MB as ${BUCKET}/${objectPath}… (counts against Supabase egress on every download)`)
  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(objectPath, await readFile(apkPath), {
    contentType: 'application/vnd.android.package-archive',
    cacheControl: '31536000',
    upsert: true,
  })
  if (uploadError) fail(`Upload failed: ${uploadError.message}`)
  return supabase.storage.from(BUCKET).getPublicUrl(objectPath).data.publicUrl
}

const publicUrl = process.argv.includes('--supabase') ? await toSupabase() : await toGitHub()
// A release asset answers with a redirect to GitHub's file host; fetch follows it.
const head = await fetch(publicUrl, { method: 'HEAD' })
if (!head.ok) fail(`Uploaded, but ${publicUrl} answers ${head.status}.`)

const manifest = { versionCode, versionName, url: publicUrl, ...(arg('notes') ? { notes: arg('notes') } : {}) }
const manifestPath = resolve(root, 'public/mobile/latest.json')
await mkdir(dirname(manifestPath), { recursive: true })
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

console.log(`✓ Published ${versionName} (build ${versionCode}).`)
console.log(`  APK:      ${publicUrl}`)
console.log('  Manifest: public/mobile/latest.json — commit and deploy it to offer the update.')
