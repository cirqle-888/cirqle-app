package work.cirqle.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Saves a picture or video from chat into the phone's gallery, in a "Cirqle"
 * album, as WhatsApp does. The WebView cannot reach the gallery itself, and
 * the share sheet has no "save to gallery" on most Android phones.
 *
 * The web app first writes the file into the app's cache (Capacitor's
 * Filesystem plugin) and passes its address here; this copies it, unchanged,
 * into the gallery. A PNG stays a PNG.
 *
 * Android 10 and later need no permission to add a file of the app's own to
 * the gallery. Android 9 and earlier ask for storage once.
 *
 * Copied into the app and registered by mobile/scripts/patch-android-native.mjs.
 */
@CapacitorPlugin(
    name = "GallerySaver",
    permissions = { @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }) }
)
public class GallerySaverPlugin extends Plugin {

    private static final String ALBUM = "Cirqle";

    @PluginMethod
    public void save(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "afterPermission");
            return;
        }
        copyIn(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        if (getPermissionState("storage") != PermissionState.GRANTED) {
            call.reject("Allow Cirqle to use photos and media in the phone's settings, then save again.", "DENIED");
            return;
        }
        copyIn(call);
    }

    private void copyIn(PluginCall call) {
        try {
            File source = sourceFile(call.getString("path"));
            if (source == null) { call.reject("Nothing to save."); return; }
            String mime = call.getString("mimeType", "");
            if (mime == null) mime = "";
            boolean video = mime.startsWith("video/");
            if (!video && !mime.startsWith("image/")) { call.reject("Only pictures and videos go to the gallery."); return; }
            String name = cleanName(call.getString("name"), source.getName());
            String uri = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? saveWithMediaStore(source, name, mime, video)
                : saveToPublicFolder(source, name, mime, video);
            JSObject out = new JSObject();
            out.put("uri", uri);
            call.resolve(out);
        } catch (Throwable e) {
            call.reject(e.getMessage() == null ? "Could not save to the gallery." : e.getMessage());
        }
    }

    /** The file to copy. Only a file inside this app's own cache is accepted. */
    private File sourceFile(String path) throws Exception {
        if (path == null || path.isEmpty()) return null;
        String plain = path.startsWith("file:") ? Uri.parse(path).getPath() : path;
        if (plain == null) return null;
        File file = new File(plain).getCanonicalFile();
        String cache = getContext().getCacheDir().getCanonicalPath() + File.separator;
        if (!file.getPath().startsWith(cache) || !file.isFile()) return null;
        return file;
    }

    private static String cleanName(String wanted, String fallback) {
        String name = wanted == null ? "" : wanted.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", "_").trim();
        return name.isEmpty() ? fallback : name;
    }

    /** Android 10+: the gallery's own database takes the file; no permission needed. */
    private String saveWithMediaStore(File source, String name, String mime, boolean video) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        Uri collection = video
            ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH,
            (video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/" + ALBUM);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri item = resolver.insert(collection, values);
        if (item == null) throw new Exception("The gallery did not take the file.");
        try {
            try (InputStream in = new FileInputStream(source); OutputStream out = resolver.openOutputStream(item)) {
                if (out == null) throw new Exception("The gallery did not take the file.");
                copy(in, out);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(item, done, null, null);
        } catch (Throwable e) {
            // Leave no half-written, hidden entry behind.
            try { resolver.delete(item, null, null); } catch (Throwable ignored) { }
            throw e;
        }
        return item.toString();
    }

    /** Android 9 and earlier: a file in Pictures/Cirqle, then tell the gallery it is there. */
    private String saveToPublicFolder(File source, String name, String mime, boolean video) throws Exception {
        File root = Environment.getExternalStoragePublicDirectory(video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES);
        File album = new File(root, ALBUM);
        if (!album.isDirectory() && !album.mkdirs()) throw new Exception("Could not make the Cirqle album.");
        File target = freeName(album, name);
        try (InputStream in = new FileInputStream(source); OutputStream out = new FileOutputStream(target)) {
            copy(in, out);
        }
        MediaScannerConnection.scanFile(getContext(), new String[] { target.getPath() }, new String[] { mime }, null);
        return Uri.fromFile(target).toString();
    }

    /** "photo.png", or "photo (1).png" when that is taken. */
    private static File freeName(File dir, String name) {
        File file = new File(dir, name);
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int n = 1; file.exists() && n < 1000; n++) file = new File(dir, base + " (" + n + ")" + ext);
        return file;
    }

    private static void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buffer = new byte[64 * 1024];
        int read;
        while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
        out.flush();
    }
}
