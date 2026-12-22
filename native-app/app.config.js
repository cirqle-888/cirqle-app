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
module.exports = ({ config }) => {
  const code = Number.parseInt(process.env.VERSION_CODE ?? '', 10);
  return {
    ...config,
    android: {
      ...config.android,
      ...(Number.isFinite(code) && code > 0 ? { versionCode: code } : {}),
    },
  };
};
