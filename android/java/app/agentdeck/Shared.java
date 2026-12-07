package app.agentdeck;

import android.content.ActivityNotFoundException;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Base64;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;

/**
 * Hands a file from a laptop to another app on the phone, such as a PDF reader, for viewing only.
 * Not exported: other apps can read a file only through the one-time permission in the intent that opens it.
 */
public class Shared extends ContentProvider {
    static final String AUTHORITY = "app.agentdeck.shared";

    private static File folder(Context c) { File f = new File(c.getCacheDir(), "shared"); f.mkdirs(); return f; }

    /** Returns "" when another app opened it, or what went wrong. */
    static String open(Context c, String name, String type, String base64) {
        try {
            File dir = folder(c);
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) if (f.lastModified() < System.currentTimeMillis() - 3600_000) f.delete(); // tidy up after an hour
            String safe = name.replaceAll("[^\\w.\\- ()]", "_");
            if (safe.isEmpty() || safe.startsWith(".")) safe = "file" + safe;
            File file = new File(dir, safe);
            try (FileOutputStream out = new FileOutputStream(file)) { out.write(Base64.decode(base64, Base64.DEFAULT)); }
            Uri uri = new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(safe).appendQueryParameter("type", type).build();
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, type)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(view);
            return "";
        } catch (ActivityNotFoundException e) {
            return "No app on this phone opens this kind of file.";
        } catch (Exception e) {
            return "The file couldn't be opened: " + e.getMessage();
        }
    }

    private File file(Uri uri) throws FileNotFoundException {
        String name = uri.getLastPathSegment();
        File f = name == null ? null : new File(folder(getContext()), name);
        if (f == null || !f.getParentFile().equals(folder(getContext())) || !f.isFile()) throw new FileNotFoundException();
        return f;
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { String t = uri.getQueryParameter("type"); return t == null ? "application/octet-stream" : t; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("read only");
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }
    @Override public Cursor query(Uri uri, String[] cols, String sel, String[] args, String order) {
        File f;
        try { f = file(uri); } catch (FileNotFoundException e) { return null; }
        MatrixCursor c = new MatrixCursor(new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE });
        c.addRow(new Object[] { f.getName(), f.length() });
        return c;
    }
    @Override public Uri insert(Uri uri, ContentValues v) { return null; }
    @Override public int delete(Uri uri, String s, String[] a) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { return 0; }
}
