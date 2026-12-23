package app.agentdeck;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Base64;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Saves a laptop's file in the phone's Downloads folder, piece by piece as it arrives, so a big video never has to be
 * held whole. Android 10 and newer let an app add to Downloads without asking for storage permission.
 * While it is being written the file is hidden (pending); one that doesn't finish is removed.
 */
final class Saved {
    private static final class Open { Uri uri; OutputStream out; }
    private static final Map<String, Open> open = new HashMap<>();
    private static int next;

    /** Returns an id for the pieces, or "!" and what went wrong. */
    static synchronized String start(Context c, String name, String type) {
        try {
            String safe = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_").trim();
            if (safe.isEmpty() || safe.startsWith(".")) safe = "file" + safe;
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
            v.put(MediaStore.MediaColumns.MIME_TYPE, type == null || type.isEmpty() ? "application/octet-stream" : type);
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            ContentResolver r = c.getContentResolver();
            Uri uri = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) return "!The phone didn't let the app save to Downloads.";
            Open o = new Open();
            o.uri = uri;
            o.out = r.openOutputStream(uri, "w");
            if (o.out == null) { r.delete(uri, null, null); return "!The phone didn't let the app save to Downloads."; }
            String id = "s" + (++next);
            open.put(id, o);
            return id;
        } catch (Exception e) {
            return "!The file couldn't be saved: " + e.getMessage();
        }
    }

    /** Returns "" or what went wrong. */
    static synchronized String piece(String id, String base64) {
        Open o = open.get(id);
        if (o == null) return "That download was stopped.";
        try { o.out.write(Base64.decode(base64, Base64.DEFAULT)); return ""; }
        catch (Exception e) { return "The file couldn't be saved: " + e.getMessage(); }
    }

    /** Finishes the file (keep) so it shows in Downloads, or throws it away. Returns "" or what went wrong. */
    static synchronized String end(Context c, String id, boolean keep) {
        Open o = open.remove(id);
        if (o == null) return keep ? "That download was stopped." : "";
        ContentResolver r = c.getContentResolver();
        try {
            o.out.close();
            if (!keep) { r.delete(o.uri, null, null); return ""; }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.IS_PENDING, 0);
            r.update(o.uri, v, null, null);
            return "";
        } catch (Exception e) {
            try { r.delete(o.uri, null, null); } catch (Exception ignored) { /* already gone */ }
            return "The file couldn't be saved: " + e.getMessage();
        }
    }

    static void copy(Context c, String text) {
        ClipboardManager cm = (ClipboardManager) c.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Path", text));
    }
}
