// Build-time settings on top of app.json (Expo reads app.json first and hands
// it to this function).
//
// VERSION_CODE — set by scripts/build-android.sh for Google Play builds, which
// need a build number Play has never seen. Unset: app.json's versionCode.
//
// The Android id stays the one in app.json (work.cirqle.chat: installs beside
// the older Capacitor app). When this app takes over from that one on Google
// Play, change "package" in app.json to work.cirqle.app — then a Play build is
// an update to the existing Cirqle listing (same id, same upload key).
//
// google-services.json — Firebase's settings for this app's Android id, needed
// for phone alerts. It is not kept in git (like mobile/google-services.json).
// Put it beside this file and the build picks it up; without it the app
// builds and works, with no alerts. A file that does not list this app's id
// (app.json "package") would stop the build, so such a file is left out.
const fs = require('fs');
const path = require('path');

function listsApp(file, id) {
  try {
    const clients = JSON.parse(fs.readFileSync(file, 'utf8')).client ?? [];
    return clients.some((c) => c?.client_info?.android_client_info?.package_name === id);
  } catch {
    return false;
  }
}

module.exports = ({ config }) => {
  const code = Number.parseInt(process.env.VERSION_CODE ?? '', 10);
  const firebase = path.join(__dirname, 'google-services.json');
  return {
    ...config,
    android: {
      ...config.android,
      ...(Number.isFinite(code) && code > 0 ? { versionCode: code } : {}),
      ...(listsApp(firebase, config.android?.package) ? { googleServicesFile: './google-services.json' } : {}),
    },
  };
};
