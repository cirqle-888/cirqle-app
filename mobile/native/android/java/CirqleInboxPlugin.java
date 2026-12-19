package work.cirqle.app;

import android.content.Context;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Chats fetched while the app was closed, handed to the page.
 *
 * Copied into the generated project by mobile/scripts/patch-android-native.mjs
 * and registered in MainActivity (edit it here, in mobile/native/android/java/).
 *
 * CirqleMessagingService keeps each chat's newest messages here, one file per
 * chat (the latest answer replaces an earlier one), in the app's private
 * storage. The page calls take() when it starts and when it comes back to the
 * front (src/lib/chat/push-inbox.ts): every kept answer is returned and
 * removed. clear() removes them all (sign out).
 */
@CapacitorPlugin(name = "CirqleInbox")
public class CirqleInboxPlugin extends Plugin {

    private static final String DIR = "cirqle-chat-inbox";
    /** At most this many chats are kept; the oldest go first. */
    private static final int MAX_FILES = 40;

    private static File dir(Context ctx) {
        File d = new File(ctx.getFilesDir(), DIR);
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private static boolean safeName(String id) {
        return id != null && id.matches("[0-9a-fA-F-]{36}");
    }

    /** Keep a chat's answer (called by CirqleMessagingService, off the main thread). */
    static synchronized void keep(Context ctx, String conversationId, byte[] json) {
        if (!safeName(conversationId)) return;
        File d = dir(ctx);
        File tmp = new File(d, conversationId + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(json);
        } catch (Exception e) {
            tmp.delete();
            return;
        }
        File dest = new File(d, conversationId + ".json");
        if (!tmp.renameTo(dest)) { tmp.delete(); return; }
        File[] all = d.listFiles((f, name) -> name.endsWith(".json"));
        if (all != null && all.length > MAX_FILES) {
            java.util.Arrays.sort(all, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            for (int i = 0; i < all.length - MAX_FILES; i++) all[i].delete();
        }
    }

    @PluginMethod
    public void take(PluginCall call) {
        JSArray items = new JSArray();
        synchronized (CirqleInboxPlugin.class) {
            File[] all = dir(getContext()).listFiles((f, name) -> name.endsWith(".json"));
            if (all != null) {
                for (File f : all) {
                    try (FileInputStream in = new FileInputStream(f)) {
                        byte[] bytes = new byte[(int) f.length()];
                        int read = 0;
                        while (read < bytes.length) {
                            int n = in.read(bytes, read, bytes.length - read);
                            if (n < 0) break;
                            read += n;
                        }
                        JSObject item = new JSObject();
                        item.put("conversationId", f.getName().replace(".json", ""));
                        item.put("json", new String(bytes, 0, read, StandardCharsets.UTF_8));
                        item.put("fetchedAt", f.lastModified());
                        items.put(item);
                    } catch (Exception ignored) { /* a broken file is dropped below */ }
                    f.delete();
                }
            }
        }
        JSObject result = new JSObject();
        result.put("items", items);
        call.resolve(result);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        synchronized (CirqleInboxPlugin.class) {
            File[] all = dir(getContext()).listFiles();
            if (all != null) for (File f : all) f.delete();
        }
        call.resolve();
    }
}
