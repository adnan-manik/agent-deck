package app.agentdeck;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.PowerManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.WindowManager;
import java.util.ArrayList;

/**
 * Talking with an agent: the phone's own text-to-speech reads its words, and its speech recognition writes down yours.
 * Everything here runs on the main thread; the page hears back through voiceSaid and voiceHeard.
 */
final class Voice {
    static final int ASK_MIC = 2;
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static TextToSpeech tts;
    private static int ttsState = 0; // 0 starting, 1 ready, -1 no speech engine on this phone
    private static String[] waiting; // { id, text } said before the engine was ready
    private static SpeechRecognizer ear;
    private static String hearing; // the id the page is waiting on
    private static String askedFor; // an id waiting for the microphone permission

    private static void toPage(String js) { main.post(() -> Page.run(js)); }
    private static void said(String id, boolean ok) { toPage("window.voiceSaid && voiceSaid(" + Page.quote(id) + ", " + ok + ")"); }
    private static void heard(String id, String text, String how) {
        toPage("window.voiceHeard && voiceHeard(" + Page.quote(id) + ", " + Page.quote(text) + ", " + Page.quote(how) + ")");
    }

    /* ---------- Speaking ---------- */

    static void speak(Context c, String id, String text) {
        if (ttsState == -1) { said(id, false); return; }
        if (tts == null) {
            waiting = new String[] { id, text };
            tts = new TextToSpeech(c.getApplicationContext(), status -> {
                ttsState = status == TextToSpeech.SUCCESS ? 1 : -1;
                if (ttsState == 1) {
                    useVoice();
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String u) { }
                        @Override public void onDone(String u) { said(u, true); }
                        @Override public void onError(String u) { said(u, false); }
                        @Override public void onStop(String u, boolean interrupted) { said(u, false); }
                    });
                }
                String[] w = waiting;
                waiting = null;
                if (w != null) speak(c, w[0], w[1]);
            });
            return;
        }
        if (ttsState == 0) { if (waiting != null) said(waiting[0], false); waiting = new String[] { id, text }; return; }
        int max = TextToSpeech.getMaxSpeechInputLength();
        String part = text.length() > max ? text.substring(0, max) : text; // the page sends short pieces anyway
        if (tts.speak(part, TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) said(id, false);
    }

    // On a call the words go where a phone call's do: the earpiece, the speaker, or a headset.
    private static void useVoice() {
        if (tts == null || ttsState != 1) return;
        tts.setAudioAttributes(new AudioAttributes.Builder().setUsage(calling ? AudioAttributes.USAGE_VOICE_COMMUNICATION : AudioAttributes.USAGE_ASSISTANT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
    }

    static void stopSpeaking() {
        waiting = null;
        if (tts != null && ttsState == 1) tts.stop();
    }

    /* ---------- Listening ---------- */

    static boolean available(Context c) { return SpeechRecognizer.isRecognitionAvailable(c); }

    static void listen(Context c, String id) {
        if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            if (MainActivity.shown == null) { heard(id, null, "denied"); return; }
            askedFor = id;
            MainActivity.shown.requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, ASK_MIC);
            return;
        }
        stopListening(false);
        if (!calling) stopSpeaking(); // outside a call, never hear its own voice; on a call the page sorts its echo out
        hearing = id;
        // A new recognizer each time: reusing one leaves many phones "busy".
        ear = SpeechRecognizer.createSpeechRecognizer(c.getApplicationContext());
        ear.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle b) { if (id.equals(hearing)) heard(id, null, "ready"); }
            @Override public void onBeginningOfSpeech() { }
            @Override public void onRmsChanged(float db) { }
            @Override public void onBufferReceived(byte[] b) { }
            @Override public void onEndOfSpeech() { }
            @Override public void onPartialResults(Bundle b) { if (id.equals(hearing)) heard(id, best(b), "partial"); }
            @Override public void onEvent(int type, Bundle b) { }
            @Override public void onResults(Bundle b) { finish(id, best(b), "done"); }
            @Override public void onError(int e) {
                finish(id, null, e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ? "nothing"
                    : e == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "denied" : "error");
            }
        });
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2000L)
            .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, c.getPackageName());
        try { ear.startListening(i); } catch (RuntimeException e) { finish(id, null, "error"); }
    }

    private static String best(Bundle b) {
        ArrayList<String> r = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return r == null || r.isEmpty() ? "" : r.get(0);
    }

    private static void finish(String id, String text, String how) {
        if (!id.equals(hearing)) return;
        hearing = null;
        if (ear != null) { ear.destroy(); ear = null; }
        heard(id, text, how);
    }

    /** keep: stop and keep what was said so far (it arrives as "done"); otherwise drop it. */
    static void stopListening(boolean keep) {
        if (ear == null) return;
        if (keep) { ear.stopListening(); return; }
        String id = hearing;
        hearing = null;
        ear.cancel();
        ear.destroy();
        ear = null;
        if (id != null) heard(id, null, "cancelled");
    }

    /** The answer to the microphone question. */
    static void permission(Context c, boolean yes) {
        String id = askedFor;
        askedFor = null;
        if (id == null) return;
        boolean open = id.startsWith("open:");
        if (open) id = id.substring(5);
        if (!yes) heard(id, null, "denied");
        else if (open) open(c, id);
        else listen(c, id);
    }

    /** While you talk, the screen stays on, because Android stops the microphone once the app leaves the screen. */
    static void awake(boolean on) {
        MainActivity a = MainActivity.shown;
        if (a == null) return;
        if (on) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    /** The app left the screen: stop, so nothing listens or talks in the background. */
    static void pause() {
        if (atEar) return; // the screen went off at your ear: the call goes on
        String was = session;
        close();
        if (was != null) heard(was, null, "paused");
        stopListening(false);
        stopSpeaking();
        call(null, false);
    }

    /* ---------- A call: earpiece or speaker, and an ear that stays open ---------- */

    private static boolean calling, onSpeaker;
    private static int modeBefore = AudioManager.MODE_NORMAL;
    private static PowerManager.WakeLock near; // turns the screen off at your ear, so your cheek can't press anything
    private static boolean musicMuted;

    /** Starts or ends call audio. Ending it always puts the phone's sound back as it was. */
    static void call(Context c, boolean on) {
        Context app = c != null ? c.getApplicationContext() : Page.context;
        if (app == null) return;
        AudioManager am = app.getSystemService(AudioManager.class);
        if (on && !calling) {
            modeBefore = am.getMode();
            calling = true;
            onSpeaker = false;
            try { am.setMode(AudioManager.MODE_IN_COMMUNICATION); } catch (RuntimeException e) { /* some phones refuse; it still plays */ }
            // The recognizer's start sound plays as media; on a call it would beep every few seconds.
            if (!am.isStreamMute(AudioManager.STREAM_MUSIC)) {
                try { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_MUTE, 0); musicMuted = true; } catch (RuntimeException e) { /* not allowed */ }
            }
            MainActivity a = MainActivity.shown;
            if (a != null) a.setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
            route(app);
            useVoice();
        } else if (!on && calling) {
            calling = false;
            onSpeaker = false;
            if (Build.VERSION.SDK_INT >= 31) { try { am.clearCommunicationDevice(); } catch (RuntimeException e) { /* none set */ } }
            else am.setSpeakerphoneOn(false);
            try { am.setMode(modeBefore == AudioManager.MODE_IN_COMMUNICATION ? AudioManager.MODE_NORMAL : modeBefore); } catch (RuntimeException e) { /* as it is */ }
            if (musicMuted) { try { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0); } catch (RuntimeException e) { /* not allowed */ } musicMuted = false; }
            MainActivity a = MainActivity.shown;
            if (a != null) a.setVolumeControlStream(AudioManager.USE_DEFAULT_STREAM_TYPE);
            ear(false);
            useVoice();
        }
    }

    /** Speaker on or off. Returns where the sound goes now: "speaker", "earpiece" or "headset". */
    static String speaker(Context c, boolean on) {
        onSpeaker = on;
        return calling ? route(c.getApplicationContext()) : "";
    }

    private static String route(Context app) {
        AudioManager am = app.getSystemService(AudioManager.class);
        String where;
        if (Build.VERSION.SDK_INT >= 31) {
            AudioDeviceInfo pick = null;
            for (AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                int t = d.getType();
                boolean headset = t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                    || t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_BLE_HEADSET;
                if (onSpeaker ? t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER : headset) { pick = d; break; }
                if (!onSpeaker && t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE && pick == null) pick = d;
            }
            if (pick != null) { try { am.setCommunicationDevice(pick); } catch (RuntimeException e) { /* stays where it is */ } }
            int t = pick == null ? -1 : pick.getType();
            where = t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER ? "speaker" : t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE || t == -1 ? "earpiece" : "headset";
        } else {
            am.setSpeakerphoneOn(onSpeaker);
            where = onSpeaker ? "speaker" : am.isWiredHeadsetOn() || am.isBluetoothScoOn() ? "headset" : "earpiece";
        }
        ear(where.equals("earpiece"));
        return where;
    }

    // Whether the phone is at your ear now, so the screen going off there doesn't count as leaving the app.
    static volatile boolean atEar;
    private static android.hardware.SensorEventListener sensing;

    private static void ear(boolean on) {
        Context app = Page.context;
        if (app == null) return;
        android.hardware.SensorManager sm = app.getSystemService(android.hardware.SensorManager.class);
        if (on && near == null) {
            PowerManager pm = app.getSystemService(PowerManager.class);
            if (pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
                near = pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "agentdeck:ear");
                near.acquire(4 * 3600_000L);
            }
            android.hardware.Sensor p = sm == null ? null : sm.getDefaultSensor(android.hardware.Sensor.TYPE_PROXIMITY);
            if (p != null) {
                sensing = new android.hardware.SensorEventListener() {
                    @Override public void onSensorChanged(android.hardware.SensorEvent e) { atEar = e.values[0] < Math.min(5f, e.sensor.getMaximumRange()); }
                    @Override public void onAccuracyChanged(android.hardware.Sensor s, int a) { }
                };
                sm.registerListener(sensing, p, android.hardware.SensorManager.SENSOR_DELAY_NORMAL);
            }
        } else if (!on && near != null) {
            if (near.isHeld()) near.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY);
            near = null;
            if (sensing != null && sm != null) sm.unregisterListener(sensing);
            sensing = null;
            atEar = false;
        }
    }

    // The open ear: listens again by itself after each thing you say, until closed. Its events reach the page as
    // voiceHeard(session, text, how): "ready", "partial", "done" (one thing said), "denied", "error" (it stopped).
    private static String session;
    private static SpeechRecognizer openEar;
    private static int failures;

    static void open(Context c, String id) {
        if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            if (MainActivity.shown == null) { heard(id, null, "denied"); return; }
            askedFor = "open:" + id;
            MainActivity.shown.requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, ASK_MIC);
            return;
        }
        close();
        stopListening(false);
        session = id;
        failures = 0;
        again(c.getApplicationContext(), id, 0);
    }

    static void close() {
        session = null;
        main.removeCallbacksAndMessages(EAR);
        if (openEar != null) { try { openEar.cancel(); openEar.destroy(); } catch (RuntimeException e) { /* gone */ } openEar = null; }
    }

    private static final Object EAR = new Object();
    private static void again(Context app, String id, long after) {
        main.removeCallbacksAndMessages(EAR);
        main.postAtTime(() -> startEar(app, id), EAR, android.os.SystemClock.uptimeMillis() + after);
    }

    private static void startEar(Context app, String id) {
        if (!id.equals(session)) return;
        if (openEar != null) { try { openEar.destroy(); } catch (RuntimeException e) { /* gone */ } }
        // A new recognizer each time: reusing one leaves many phones "busy".
        final SpeechRecognizer mine = SpeechRecognizer.createSpeechRecognizer(app);
        openEar = mine;
        mine.setRecognitionListener(new RecognitionListener() {
            private boolean live() { return id.equals(session) && openEar == mine; }
            @Override public void onReadyForSpeech(Bundle b) { if (live()) heard(id, null, "ready"); }
            @Override public void onBeginningOfSpeech() { }
            @Override public void onRmsChanged(float db) { }
            @Override public void onBufferReceived(byte[] b) { }
            @Override public void onEndOfSpeech() { }
            @Override public void onPartialResults(Bundle b) { if (live()) heard(id, best(b), "partial"); }
            @Override public void onEvent(int type, Bundle b) { }
            @Override public void onResults(Bundle b) {
                if (!live()) return;
                failures = 0;
                String text = best(b);
                if (!text.isEmpty()) heard(id, text, "done");
                again(app, id, 0);
            }
            @Override public void onError(int e) {
                if (!live()) return;
                if (e == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) { close(); heard(id, null, "denied"); return; }
                if (e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) { failures = 0; heard(id, "", "nothing"); again(app, id, 0); return; }
                // Busy, or a hiccup: wait a little longer each time, and give up after many in a row.
                if (++failures > 8) { close(); heard(id, null, "error"); return; }
                again(app, id, Math.min(250L << failures, 4000L));
            }
        });
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
            .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, app.getPackageName());
        try { mine.startListening(i); } catch (RuntimeException e) { if (++failures > 8) { close(); heard(id, null, "error"); } else again(app, id, 1000); }
    }
}
