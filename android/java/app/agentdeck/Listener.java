package app.agentdeck;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** Keeps the page running in the background, so it can tell you when an agent needs you, and the bell listening for calls. */
public class Listener extends Service {
    @Override public int onStartCommand(Intent i, int flags, int id) {
        Notification n = Page.notice(this, "listening", "Connection to your laptops", NotificationManager.IMPORTANCE_LOW, new Intent(this, MainActivity.class), 1)
            .setContentTitle("Connected to your laptops").setOngoing(true).build();
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING); else startForeground(1, n);
            Page.get(this);
            Bell.start(this);
        } catch (RuntimeException e) { stopSelf(); return START_NOT_STICKY; }
        return START_STICKY;
    }
    @Override public void onDestroy() { Bell.stop(); super.onDestroy(); }
    @Override public IBinder onBind(Intent i) { return null; }
}
