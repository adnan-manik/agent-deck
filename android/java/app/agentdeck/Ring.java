package app.agentdeck;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

/**
 * An agent calling: your ringtone, over and over, with Answer and Decline, until you pick or a minute passes.
 * The app plays the ringtone and vibrates itself, like a phone app does, so a muted notification channel can't keep it quiet.
 * It follows the phone's ring mode: silent stays silent, vibrate only vibrates.
 */
final class Ring {
    private static final String CHANNEL = "agent-calls"; // the sound is the app's own, so the notification itself is quiet
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static Ringtone tone;
    private static String ringing; // the call that's ringing now
    private static final Runnable QUIET = () -> quiet(null);
    static int idOf(String call) { return call.hashCode() | 4; }
    private static final java.util.LinkedHashSet<String> ended = new java.util.LinkedHashSet<>(); // calls that stopped, so a late ring can't start them again
    private static String answer; // Answer or Decline tapped before the page could hear it: "<call> yes" or "<call> no"
    private static long answerAt;

    /** The bell heard a call before the page did (or instead of it, while the phone keeps the page asleep). */
    static void bell(Context c, String call, String laptop) {
        if (call.equals(ringing) || ended.contains(call)) return;
        String who = laptop == null || laptop.isEmpty() ? "Your laptop" : laptop;
        start(c, call, "An agent is calling", "From " + who + ". Answer to talk.", "/");
    }

    static void start(Context c, String call, String title, String text, String path) {
        if (ended.contains(call)) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.deleteNotificationChannel("calls"); // the old channel played the sound itself
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Calls from agents", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("When an agent needs you right now");
        ch.setSound(null, null);
        ch.enableVibration(false);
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
        nm.notify(id, n);
        if (!call.equals(ringing)) loud(c, call); // the page and the bell both ring the same call: once is enough
    }

    private static void loud(Context c, String call) {
        quiet(null);
        ringing = call;
        AudioManager am = c.getSystemService(AudioManager.class);
        int mode = am.getRingerMode();
        if (mode == AudioManager.RINGER_MODE_NORMAL) {
            tone = RingtoneManager.getRingtone(c.getApplicationContext(), RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE));
            if (tone != null) {
                tone.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
                tone.setLooping(true);
                try { tone.play(); } catch (RuntimeException e) { tone = null; }
            }
        }
        if (mode != AudioManager.RINGER_MODE_SILENT) {
            vibrator = c.getApplicationContext().getSystemService(Vibrator.class);
            if (vibrator != null && vibrator.hasVibrator()) vibrator.vibrate(VibrationEffect.createWaveform(new long[] { 0, 800, 400, 800, 400, 800, 1200 }, 0));
        }
        main.postDelayed(QUIET, 60_000);
    }
    private static Vibrator vibrator;

    /** Stops the ringing: of one call, or of any when call is null. */
    private static void quiet(String call) {
        if (call != null && !call.equals(ringing)) return;
        ringing = null;
        if (tone != null) { try { tone.stop(); } catch (RuntimeException e) { /* already stopped */ } tone = null; }
        if (vibrator != null) vibrator.cancel();
        main.removeCallbacks(QUIET);
    }

    static void stop(Context c, String call) {
        ended.add(call);
        if (ended.size() > 30) ended.remove(ended.iterator().next());
        c.getSystemService(NotificationManager.class).cancel(idOf(call));
        quiet(call);
    }

    /** The page tells the laptop, which tells the agent. */
    static void answered(Context c, String call, boolean yes) {
        stop(c, call);
        answer = call + (yes ? " yes" : " no");
        answerAt = System.currentTimeMillis();
        Page.run("window.callAnswered && callAnswered(" + Page.quote(call) + ", " + yes + ")");
    }

    /** The page asks, when it hears of a call, whether it was already answered here: "yes", "no" or "". */
    static String take(String call) {
        String a = answer;
        if (a == null || System.currentTimeMillis() - answerAt > 120_000 || !a.startsWith(call + " ")) return "";
        answer = null;
        return a.substring(call.length() + 1);
    }

    public static class Decline extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) {
            String call = i.getStringExtra("call");
            if (call != null) answered(c, call, false);
        }
    }
}
