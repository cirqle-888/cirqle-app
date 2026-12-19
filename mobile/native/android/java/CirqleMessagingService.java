package work.cirqle.app;

import android.app.ActivityManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import com.getcapacitor.CapConfig;
import com.google.firebase.messaging.RemoteMessage;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Map;

/**
 * Chat messages fetched while the app is closed (native apps, background fetch).
 *
 * Copied into the generated project by mobile/scripts/patch-android-native.mjs,
 * which also puts this service in the manifest in place of the push plugin's
 * own (edit it here, in mobile/native/android/java/).
 *
 * Before this, a chat push was a "notification" message: Android drew the
 * alert itself and none of the app's code ran, so the message was fetched
 * only when Chat was opened, and with no connection by then it was not there.
 * The server now sends builds that have this service (src/lib/push/native-send.ts,
 * BACKGROUND_FETCH_MIN_ANDROID_BUILD) a "data" message marked cirqle=1, and:
 *
 *   · with the app on screen, it goes to the page as before (in-app banner,
 *     the chat brought up to date there); no system alert;
 *   · otherwise this service draws the alert exactly as Android did (same
 *     channel, sound, badge number, tag, picture; a tap opens the chat), then
 *     fetches the chat's newest messages through the one-chat, short-lived
 *     link the push carries, and keeps the answer in the app's own files.
 *     The page takes it from there the next time it runs (CirqleInboxPlugin),
 *     so the chat opens on the new messages even offline.
 *
 * Anything else (an older server, a push from somewhere else) goes to the
 * plugin's own handling, unchanged. A fetch that fails changes nothing: the
 * alert is already shown and the page catches up when it opens.
 */
public class CirqleMessagingService extends com.capacitorjs.plugins.pushnotifications.MessagingService {

    private static final int FETCH_TIMEOUT_MS = 8000;
    private static final int MAX_BYTES = 2 * 1024 * 1024;

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String, String> data = message.getData();
        if (!"1".equals(data.get("cirqle")) || message.getNotification() != null) {
            super.onMessageReceived(message);
            return;
        }
        if (appOnScreen()) {
            // The page shows its own banner and brings the chat up to date.
            super.onMessageReceived(message);
            return;
        }
        try { showAlert(message.getMessageId(), data); } catch (Exception ignored) { /* the fetch still runs */ }
        fetchChat(data);
    }

    /** Is the app in front of the person right now? */
    private boolean appOnScreen() {
        ActivityManager.RunningAppProcessInfo info = new ActivityManager.RunningAppProcessInfo();
        ActivityManager.getMyMemoryState(info);
        return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND;
    }

    private static String or(String value, String fallback) {
        return value == null || value.isEmpty() ? fallback : value;
    }

    /** The alert Android used to draw for a notification message, drawn here. */
    private void showAlert(String messageId, Map<String, String> data) {
        Context ctx = getApplicationContext();
        NotificationManager manager = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;

        String tag = data.get("tag");
        Intent open = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (open == null) return;
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        // The same extras a tap on a Firebase alert carries: the push plugin
        // reports the tap to the page, which opens data.url.
        open.putExtra("google.message_id", or(messageId, String.valueOf(System.currentTimeMillis())));
        for (String key : new String[] { "url", "tag", "conversationId" }) {
            if (data.get(key) != null) open.putExtra(key, data.get(key));
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent tap = PendingIntent.getActivity(ctx, or(tag, "cirqle").hashCode(), open, flags);

        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, channelFor(manager, data.get("channel")))
            .setSmallIcon(ctx.getApplicationInfo().icon)
            .setContentTitle(or(data.get("title"), "Cirqle"))
            .setContentText(or(data.get("body"), ""))
            .setStyle(new NotificationCompat.BigTextStyle().bigText(or(data.get("body"), "")))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(tap);
        try {
            int badge = Integer.parseInt(or(data.get("badge"), "-1"));
            if (badge >= 0) b.setNumber(badge);
        } catch (NumberFormatException ignored) { /* no number */ }
        Bitmap picture = picture(data.get("image"));
        if (picture != null) b.setLargeIcon(picture);
        manager.notify(tag, 0, b.build());
    }

    /**
     * The channel the server named, when the app has made it (it makes them
     * when it registers for push). Otherwise the fallback Firebase itself uses,
     * so the alert is never dropped for want of a channel.
     */
    private String channelFor(NotificationManager manager, String wanted) {
        if (Build.VERSION.SDK_INT < 26) return or(wanted, "messages");
        if (wanted != null && manager.getNotificationChannel(wanted) != null) return wanted;
        String fallback = "fcm_fallback_notification_channel";
        if (manager.getNotificationChannel(fallback) == null) {
            manager.createNotificationChannel(new android.app.NotificationChannel(fallback, "Miscellaneous", NotificationManager.IMPORTANCE_HIGH));
        }
        return fallback;
    }

    /** Only our own server's address, over HTTPS. */
    private String ownAddress(String address) {
        if (address == null) return null;
        try {
            Uri asked = Uri.parse(address);
            Uri own = Uri.parse(CapConfig.loadDefault(getApplicationContext()).getServerUrl());
            if (!"https".equals(asked.getScheme()) || own.getHost() == null || !own.getHost().equals(asked.getHost())) return null;
            return address;
        } catch (Exception e) {
            return null;
        }
    }

    private byte[] download(String address, String accept) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(address).openConnection();
            conn.setConnectTimeout(FETCH_TIMEOUT_MS);
            conn.setReadTimeout(FETCH_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Accept", accept);
            if (conn.getResponseCode() != 200) return null;
            InputStream in = conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > MAX_BYTES) return null;
            }
            in.close();
            return out.toByteArray();
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private Bitmap picture(String address) {
        String own = ownAddress(address);
        if (own == null) return null;
        byte[] bytes = download(own, "image/*");
        return bytes == null ? null : BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
    }

    /** The chat's newest messages, kept for the page (CirqleInboxPlugin). */
    private void fetchChat(Map<String, String> data) {
        String conversationId = data.get("conversationId");
        String address = ownAddress(data.get("fetch"));
        if (conversationId == null || address == null) return;
        byte[] body = download(address, "application/json");
        if (body == null) return;
        CirqleInboxPlugin.keep(getApplicationContext(), conversationId, body);
    }
}
