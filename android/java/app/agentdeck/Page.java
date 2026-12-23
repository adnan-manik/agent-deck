package app.agentdeck;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** The page lives as long as the app does, so it keeps its connection to the laptops while the screen is closed. */
final class Page {
    static WebView web;
    static ValueCallback<Uri[]> picking; // a file chooser the page opened, waiting for the person's choice
    static MutableContextWrapper context;
    private static final Handler main = new Handler(Looper.getMainLooper());

    private static SharedPreferences saved(Context c) { return c.getSharedPreferences("app", Context.MODE_PRIVATE); }
    static String address(Context c) { return saved(c).getString("address", null); }

    /** "https://host" for a usable link, or null. */
    static String origin(String link) {
        Uri u = Uri.parse(link);
        if (!"https".equals(u.getScheme()) || u.getHost() == null || u.getHost().isEmpty() || u.getUserInfo() != null) return null;
        return "https://" + u.getHost().toLowerCase(java.util.Locale.ROOT) + (u.getPort() > 0 ? ":" + u.getPort() : "");
    }

    @SuppressLint("SetJavaScriptEnabled")
    static WebView get(Context c) {
        if (web != null) return web;
        Context app = c.getApplicationContext();
        context = new MutableContextWrapper(app);
        web = new WebView(context);
        web.setBackgroundColor(app.getColor(R.color.page));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(app), "AgentDeckApp");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri to = r.getUrl();
                String home = address(app);
                if (home != null && home.equals(origin(to.toString()))) return false;
                if ("https".equals(to.getScheme()) || "http".equals(to.getScheme())) {
                    try { app.startActivity(new Intent(Intent.ACTION_VIEW, to).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
                    catch (RuntimeException e) { /* no browser */ }
                }
                return true; // nothing else may open in here
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame() && MainActivity.shown != null) MainActivity.shown.askAddress("Can't open Agent Deck");
            }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                Voice.pause(); // a call's sound and microphone end with the page
                if (v.getParent() != null) ((android.view.ViewGroup) v.getParent()).removeView(v);
                v.destroy();
                web = null;
                if (MainActivity.shown != null) MainActivity.shown.recreate();
                return true;
            }
        });
        // Photos and files to attach to a message.
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (MainActivity.shown == null) return false;
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                Intent pick = p.createIntent();
                if (p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { MainActivity.shown.startActivityForResult(pick, MainActivity.PICK); }
                catch (RuntimeException e) { picking = null; return false; }
                return true;
            }
        });
        String home = address(app);
        if (home != null) web.loadUrl(home + "/");
        return web;
    }

    /** Loads a link the person chose, and remembers its address. */
    static void open(Context c, String link) {
        String to = origin(link);
        saved(c).edit().putString("address", to).apply();
        String part = Uri.parse(link).getEncodedFragment();
        get(c).loadUrl(to + "/" + (part == null ? "" : "#" + part));
    }
    static void go(Context c, String path) {
        String home = address(c);
        if (home != null && path.startsWith("/")) get(c).loadUrl(home + "/#" + path);
    }
    static void run(String js) { if (web != null) web.evaluateJavascript(js, null); }

    static Notification.Builder notice(Context c, String channel, String name, int importance, Intent tap, int id) {
        c.getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(channel, name, importance));
        return new Notification.Builder(c, channel).setSmallIcon(R.drawable.badge).setColor(c.getColor(R.color.ink))
            .setContentIntent(PendingIntent.getActivity(c, id, tap, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
    }

    static String quote(String s) { return s == null ? "null" : org.json.JSONObject.quote(s); }
    private static Fingerprint.Done toPage() {
        return new Fingerprint.Done() {
            public void ok(String json) { run("window.bioDone && bioDone(" + quote(json) + ", null)"); }
            public void no(String why) { run("window.bioDone && bioDone(null, " + quote(why) + ")"); }
        };
    }

    /** What the page may ask of the phone. Only your own address ever loads in here. */
    static final class Bridge {
        private final Context c;
        Bridge(Context c) { this.c = c; }

        @JavascriptInterface public boolean isShown() { return MainActivity.shown != null; }
        /** Which build of this app is installed, so the page knows when the relay has a newer one. */
        @JavascriptInterface public long version() {
            try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).getLongVersionCode(); } catch (Exception e) { return 0; }
        }

        @JavascriptInterface public void askToNotify() { main.post(() -> { if (MainActivity.shown != null) MainActivity.shown.askToNotify(); }); }

        @JavascriptInterface public void listen(boolean on) {
            main.post(() -> {
                Intent i = new Intent(c, Listener.class);
                try { if (on) c.startForegroundService(i); else c.stopService(i); }
                catch (RuntimeException e) { /* Android refuses while the app is in the background; it starts next time the app opens */ }
            });
        }

        @JavascriptInterface public String bioState() { return Fingerprint.state(c); }
        @JavascriptInterface public void bioSave(String json) { main.post(() -> Fingerprint.save(MainActivity.shown, json, toPage())); }
        @JavascriptInterface public void bioLoad() { main.post(() -> Fingerprint.load(MainActivity.shown, toPage())); }
        @JavascriptInterface public void bioRemove(String id) { Fingerprint.remove(c, id); }
        @JavascriptInterface public String openFile(String name, String type, String base64) { return Shared.open(c, name, type, base64); }
        // Saving a laptop's file in Downloads, in pieces (Saved.java).
        @JavascriptInterface public String saveStart(String name, String type) { return Saved.start(c, name, type); }
        @JavascriptInterface public String saveChunk(String id, String base64) { return Saved.piece(id, base64); }
        @JavascriptInterface public String saveEnd(String id, boolean keep) { return Saved.end(c, id, keep); }
        @JavascriptInterface public void copy(String text) { main.post(() -> Saved.copy(c, text)); }

        // Talking with an agent (Voice.java). Each speak and hear has an id the page hears back with.
        @JavascriptInterface public boolean canTalk() { return Voice.available(c); }
        @JavascriptInterface public void speak(String id, String text) { main.post(() -> Voice.speak(c, id, text)); }
        @JavascriptInterface public void stopSpeaking() { main.post(Voice::stopSpeaking); }
        @JavascriptInterface public void hear(String id) { main.post(() -> Voice.listen(c, id)); }
        @JavascriptInterface public void stopHearing(boolean keep) { main.post(() -> Voice.stopListening(keep)); }
        @JavascriptInterface public void awake(boolean on) { main.post(() -> Voice.awake(on)); }
        // A call: its sound on the earpiece (or speaker), and an ear that stays open while the agent talks.
        @JavascriptInterface public void callAudio(boolean on) { main.post(() -> Voice.call(c, on)); }
        @JavascriptInterface public String speaker(boolean on) {
            java.util.concurrent.FutureTask<String> t = new java.util.concurrent.FutureTask<>(() -> Voice.speaker(c, on));
            main.post(t);
            try { return t.get(2, java.util.concurrent.TimeUnit.SECONDS); } catch (Exception e) { return ""; }
        }
        @JavascriptInterface public void openEar(String id) { main.post(() -> Voice.open(c, id)); }
        @JavascriptInterface public void closeEar() { main.post(Voice::close); }

        @JavascriptInterface public void ring(String call, String title, String text, String path) { main.post(() -> Ring.start(c, call, title, text, path)); }
        @JavascriptInterface public void stopRing(String call) { main.post(() -> Ring.stop(c, call)); }
        /** Which relay rooms the bell listens in: [{origin, room, name}]. */
        @JavascriptInterface public void bellRooms(String json) { main.post(() -> Bell.rooms(c, json)); }
        @JavascriptInterface public String takeAnswer(String call) { return Ring.take(call); }
        /** What still stops a call from ringing or showing its screen on this phone. */
        @JavascriptInterface public String callSetup() { return Setup.state(c); }
        @JavascriptInterface public void openSetup(String which) { main.post(() -> Setup.open(MainActivity.shown != null ? MainActivity.shown : c, which)); }

        @JavascriptInterface public void show(String title, String text, String path) {
            main.post(() -> {
                if (MainActivity.shown != null) return;
                int id = path.hashCode() | 2; // one notification per chat
                Intent tap = new Intent(c, MainActivity.class).setAction("notice").putExtra("path", path);
                Notification n = notice(c, "agents", "Agents", NotificationManager.IMPORTANCE_HIGH, tap, id).setContentTitle(title).setContentText(text).setAutoCancel(true).build();
                c.getSystemService(NotificationManager.class).notify(id, n);
            });
        }
    }
}
