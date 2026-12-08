package app.agentdeck;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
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
                    tts.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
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
        stopSpeaking(); // never hear its own voice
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
        if (yes) listen(c, id); else heard(id, null, "denied");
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
        stopListening(false);
        stopSpeaking();
    }
}
