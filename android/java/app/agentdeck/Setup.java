package app.agentdeck;

import android.app.Activity;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;

import org.json.JSONObject;

/** The phone settings a call needs to ring and show its screen while the app is closed, and the way to each. */
final class Setup {
    static boolean xiaomi() {
        String m = (Build.MANUFACTURER + " " + Build.BRAND).toLowerCase(java.util.Locale.ROOT);
        return m.contains("xiaomi") || m.contains("redmi") || m.contains("poco");
    }

    static String state(Context c) {
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            return new JSONObject()
                .put("notifications", nm.areNotificationsEnabled())
                .put("battery", c.getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(c.getPackageName()))
                .put("fullScreen", Build.VERSION.SDK_INT < 34 || nm.canUseFullScreenIntent())
                .put("xiaomi", xiaomi())
                .toString();
        } catch (Exception e) { return "{}"; }
    }

    static void open(Context c, String which) {
        String pkg = c.getPackageName();
        Intent i;
        switch (which) {
            case "battery": i = new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + pkg)); break;
            case "fullScreen": i = new Intent("android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT", Uri.parse("package:" + pkg)); break;
            case "notifications": i = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, pkg); break;
            // Xiaomi's own: "Other permissions" (show on lock screen, pop-up windows in the background) and Autostart.
            case "xiaomi": i = new Intent("miui.intent.action.APP_PERM_EDITOR").putExtra("extra_pkgname", pkg); break;
            case "autostart": i = new Intent().setComponent(new ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")); break;
            default: i = details(pkg);
        }
        if (!(c instanceof Activity)) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { c.startActivity(i); }
        catch (RuntimeException e) {
            Intent d = details(pkg); // this phone has no such screen: the app's own settings page has the rest
            if (!(c instanceof Activity)) d.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try { c.startActivity(d); } catch (RuntimeException e2) { /* nothing to open */ }
        }
    }

    private static Intent details(String pkg) {
        return new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg));
    }
}
