package app.agentdeck;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;

/** An agent calling: your ringtone, over and over, with Answer and Decline, until you pick or a minute passes. */
final class Ring {
    private static final String CHANNEL = "calls";
    static int idOf(String call) { return call.hashCode() | 4; }

    static void start(Context c, String call, String title, String text, String path) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Calls from agents", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("When an agent needs you right now");
        ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[] { 0, 800, 400, 800, 400, 800, 1200 });
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);

        int id = idOf(call);
        // Opening the app shows its call screen; the buttons answer or decline straight away.
        PendingIntent show = PendingIntent.getActivity(c, id, new Intent(c, MainActivity.class).setAction("call").putExtra("call", call),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent answer = PendingIntent.getActivity(c, id + 1, new Intent(c, MainActivity.class).setAction("answer").putExtra("call", call).putExtra("path", path),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent decline = PendingIntent.getBroadcast(c, id + 2, new Intent(c, Decline.class).putExtra("call", call),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.badge).setColor(c.getColor(R.color.ink))
            .setContentTitle(title).setContentText(text).setCategory(Notification.CATEGORY_CALL)
            .setContentIntent(show).setFullScreenIntent(show, true).setOngoing(true).setTimeoutAfter(60_000)
            .addAction(new Notification.Action.Builder(null, "Decline", decline).build())
            .addAction(new Notification.Action.Builder(null, "Answer", answer).build())
            .build();
        n.flags |= Notification.FLAG_INSISTENT; // the sound repeats until it's answered, declined or times out
        nm.notify(id, n);
    }

    static void stop(Context c, String call) { c.getSystemService(NotificationManager.class).cancel(idOf(call)); }

    /** The page tells the laptop, which tells the agent. */
    static void answered(Context c, String call, boolean yes) {
        stop(c, call);
        Page.run("window.callAnswered && callAnswered(" + Page.quote(call) + ", " + yes + ")");
    }

    public static class Decline extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) {
            String call = i.getStringExtra("call");
            if (call != null) answered(c, call, false);
        }
    }
}
