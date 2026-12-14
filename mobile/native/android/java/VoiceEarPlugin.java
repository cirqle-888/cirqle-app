package work.cirqle.app;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.PlaybackParams;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;

/**
 * Voice notes to the ear, as in WhatsApp.
 *
 * Copied into the generated project by mobile/scripts/patch-android-native.mjs
 * (edit it here, in mobile/native/android/java/).
 *
 * While a voice note plays, the page asks this plugin to watch the proximity
 * sensor. Held to the ear, the sensor says "near": the screen goes dark (so a
 * cheek cannot tap anything) and the page hands the note over to playEar,
 * which plays it HERE through the earpiece, quietly, as a phone call sounds.
 * The WebView's own player cannot do that: Android sends a web page's sound
 * to the loudspeaker whatever the call mode. Taken away from the ear, the page
 * asks stopEar where it got to and carries on through the loudspeaker.
 *
 * Events: "proximity" {near}, "earProgress" {positionMs, durationMs},
 * "earEnded" {}, "earError" {message}.
 * Everything is wrapped: a phone with no sensor or an odd audio stack simply
 * keeps the loudspeaker.
 */
@CapacitorPlugin(name = "VoiceEar")
public class VoiceEarPlugin extends Plugin implements SensorEventListener {

    private SensorManager sensors;
    private Sensor proximity;
    private PowerManager.WakeLock screenOff;
    private AudioManager audio;
    private MediaPlayer player;
    private boolean watching = false;
    private boolean near = false;
    private int savedMode = AudioManager.MODE_NORMAL;
    private boolean savedSpeaker = false;
    private boolean routed = false;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            MediaPlayer p = player;
            if (p == null) return;
            try {
                JSObject at = new JSObject();
                at.put("positionMs", p.getCurrentPosition());
                at.put("durationMs", Math.max(0, p.getDuration()));
                notifyListeners("earProgress", at);
            } catch (Throwable ignored) { /* released meanwhile */ }
            main.postDelayed(this, 200);
        }
    };

    @Override
    public void load() {
        Context ctx = getContext();
        sensors = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        proximity = sensors == null ? null : sensors.getDefaultSensor(Sensor.TYPE_PROXIMITY);
        audio = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        try {
            PowerManager power = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (power != null && power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
                screenOff = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "cirqle:voice-ear");
                screenOff.setReferenceCounted(false);
            }
        } catch (Throwable ignored) {
            screenOff = null;
        }
    }

    /** Can this phone tell when it is held to the ear? */
    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("available", proximity != null);
        call.resolve(ret);
    }

    /** Start watching the sensor (a voice note has started playing). */
    @PluginMethod
    public void startWatch(PluginCall call) {
        JSObject ret = new JSObject();
        if (proximity == null || sensors == null) {
            ret.put("available", false);
            call.resolve(ret);
            return;
        }
        if (!watching) {
            near = false;
            watching = sensors.registerListener(this, proximity, SensorManager.SENSOR_DELAY_NORMAL);
            // Only the screen: held to the ear it goes dark, away it lights again.
            try { if (watching && screenOff != null && !screenOff.isHeld()) screenOff.acquire(10 * 60 * 1000L); } catch (Throwable ignored) { /* no dark screen */ }
        }
        ret.put("available", watching);
        call.resolve(ret);
    }

    /** Stop watching, and put everything back (the note was paused or ended). */
    @PluginMethod
    public void stopWatch(PluginCall call) {
        stopAll();
        call.resolve();
    }

    /** Play the note from positionMs through the earpiece. */
    @PluginMethod
    public void playEar(PluginCall call) {
        String address = call.getString("url");
        // A note not yet sent has no address online: its sound comes as data
        // and is played from a file in the app's own cache.
        final String data = call.getString("data");
        if (data != null && !data.isEmpty()) {
            try {
                String ext = call.getString("ext", "webm");
                if (ext == null || !ext.matches("[a-z0-9]{1,5}")) ext = "webm";
                File file = new File(getContext().getCacheDir(), "cirqle-ear." + ext);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(Base64.decode(data, Base64.DEFAULT));
                }
                address = file.getAbsolutePath();
            } catch (Throwable t) {
                call.reject("Could not read the recording.");
                return;
            }
        }
        final String url = address;
        final int from = Math.max(0, call.getInt("positionMs", 0));
        final float rate = call.getFloat("rate", 1f);
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://") || url.startsWith("/"))) {
            call.reject("No address to play from.");
            return;
        }
        releasePlayer();
        try {
            routeToEar();
            final MediaPlayer p = new MediaPlayer();
            player = p;
            p.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build());
            p.setDataSource(url);
            p.setOnPreparedListener(mp -> {
                if (player != mp) return;
                try {
                    if (from > 0) mp.seekTo(from);
                    if (rate > 0f && rate != 1f && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        PlaybackParams params = new PlaybackParams();
                        params.setSpeed(rate);
                        mp.setPlaybackParams(params);
                    }
                    mp.start();
                    main.removeCallbacks(tick);
                    main.post(tick);
                } catch (Throwable t) {
                    fail(t);
                }
            });
            p.setOnCompletionListener(mp -> {
                if (player != mp) return;
                releasePlayer();
                restoreRoute();
                notifyListeners("earEnded", new JSObject());
            });
            p.setOnErrorListener((mp, what, extra) -> {
                if (player == mp) fail(new RuntimeException("Playback error " + what + "/" + extra));
                return true;
            });
            p.prepareAsync();
            call.resolve();
        } catch (Throwable t) {
            releasePlayer();
            restoreRoute();
            call.reject(t.getMessage() == null ? "Could not play to the ear." : t.getMessage());
        }
    }

    /** Stop the earpiece playback; answers where it got to, so the loudspeaker carries on from there. */
    @PluginMethod
    public void stopEar(PluginCall call) {
        int at = -1;
        try { if (player != null) at = player.getCurrentPosition(); } catch (Throwable ignored) { /* not prepared yet */ }
        releasePlayer();
        restoreRoute();
        JSObject ret = new JSObject();
        ret.put("positionMs", at);
        call.resolve(ret);
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event == null || event.sensor == null || event.sensor.getType() != Sensor.TYPE_PROXIMITY) return;
        float range = event.sensor.getMaximumRange();
        // Most sensors report only "near" (0) or "far" (their maximum range).
        boolean isNear = event.values.length > 0 && event.values[0] < Math.min(5f, range);
        if (isNear == near) return;
        near = isNear;
        JSObject ret = new JSObject();
        ret.put("near", isNear);
        notifyListeners("proximity", ret);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) { /* not needed */ }

    @Override
    protected void handleOnPause() {
        // The app left the screen (home button, another app): no sensor, no earpiece.
        if (player == null) stopAll();
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        stopAll();
        super.handleOnDestroy();
    }

    private void fail(Throwable t) {
        releasePlayer();
        restoreRoute();
        JSObject ret = new JSObject();
        ret.put("message", t.getMessage() == null ? "Playback error" : t.getMessage());
        notifyListeners("earError", ret);
    }

    private void stopAll() {
        try { if (watching && sensors != null) sensors.unregisterListener(this); } catch (Throwable ignored) { /* already gone */ }
        watching = false;
        near = false;
        releasePlayer();
        restoreRoute();
        try {
            // Let the screen light only once the phone is away from the face.
            if (screenOff != null && screenOff.isHeld()) screenOff.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY);
        } catch (Throwable ignored) { /* already released */ }
    }

    private void releasePlayer() {
        main.removeCallbacks(tick);
        MediaPlayer p = player;
        player = null;
        if (p == null) return;
        try { p.stop(); } catch (Throwable ignored) { /* not started */ }
        try { p.release(); } catch (Throwable ignored) { /* already released */ }
    }

    @SuppressWarnings("deprecation")
    private void routeToEar() {
        if (audio == null || routed) return;
        savedMode = audio.getMode();
        savedSpeaker = audio.isSpeakerphoneOn();
        audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            for (AudioDeviceInfo d : audio.getAvailableCommunicationDevices()) {
                if (d.getType() == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) { audio.setCommunicationDevice(d); break; }
            }
        } else {
            audio.setSpeakerphoneOn(false);
        }
        routed = true;
    }

    @SuppressWarnings("deprecation")
    private void restoreRoute() {
        if (audio == null || !routed) return;
        routed = false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.clearCommunicationDevice();
            else audio.setSpeakerphoneOn(savedSpeaker);
            audio.setMode(savedMode);
        } catch (Throwable ignored) { /* leave it as Android has it */ }
    }
}
