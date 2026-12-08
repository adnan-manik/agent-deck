package app.agentdeck;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.view.ViewGroup;
import android.widget.EditText;

/** The one screen: the Agent Deck page from your own relay or laptop. */
public class MainActivity extends Activity {
    static volatile MainActivity shown; // null while the app is in the background
    static final int PICK = 7;
    private static final String CHANGED = "window.shownChanged && shownChanged()";
    private AlertDialog asking;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        attach();
        if (state == null) follow(getIntent());
        if (Page.address(this) == null) askAddress(null);
    }

    private void attach() {
        Page.get(this);
        Page.context.setBaseContext(this);
        if (Page.web.getParent() != null) ((ViewGroup) Page.web.getParent()).removeView(Page.web);
        setContentView(Page.web);
    }

    @Override protected void onStart() { super.onStart(); shown = this; if (Page.web == null) attach(); Page.run(CHANGED); }
    @Override protected void onStop() { if (shown == this) shown = null; Voice.pause(); Page.run(CHANGED); super.onStop(); }
    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); follow(i); }
    @Override protected void onDestroy() {
        if (asking != null) asking.dismiss();
        if (Page.web != null && Page.context.getBaseContext() == this) {
            if (Page.web.getParent() != null) ((ViewGroup) Page.web.getParent()).removeView(Page.web);
            Page.context.setBaseContext(getApplicationContext());
        }
        super.onDestroy();
    }
    @Override public void onBackPressed() {
        if (Page.web != null && Page.web.canGoBack()) Page.web.goBack(); else moveTaskToBack(true);
    }

    /** A tapped notification, or the "Open the app" button on the pairing page. */
    private void follow(Intent i) {
        String path = i.getStringExtra("path");
        if (path != null && "notice".equals(i.getAction())) { Page.go(this, path); return; }
        // A call: Answer tells the agent and opens its chat; opening the app shows the page's call screen.
        String call = i.getStringExtra("call");
        if (call != null && "answer".equals(i.getAction())) { Ring.answered(this, call, true); return; }
        if (call != null && "call".equals(i.getAction())) return;
        String link = i.getStringExtra("link");
        if (link == null) return;
        String to = Page.origin(link), now = Page.address(this);
        if (to == null) return;
        if (asking != null) asking.dismiss();
        if (now == null || now.equals(to)) { Page.open(this, link); return; }
        new AlertDialog.Builder(this).setTitle("Switch to " + Uri.parse(to).getHost() + "?")
            .setMessage("Agent Deck uses " + Uri.parse(now).getHost() + " now. Only switch if you set up the new address yourself.")
            .setPositiveButton("Switch", (d, w) -> Page.open(this, link)).setNegativeButton("Cancel", null).show();
    }

    void askAddress(String problem) {
        if (asking != null && asking.isShowing()) return;
        EditText in = new EditText(this);
        in.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        in.setHint("https://");
        if (problem != null) in.setText(Page.address(this));
        asking = new AlertDialog.Builder(this).setTitle(problem == null ? "Connect to your laptop" : problem).setCancelable(false)
            .setMessage(problem == null ? "On the laptop, run \"agent-deck pair\" and scan the code with your camera. Or type the address it shows:" : "Check your internet connection and the address.")
            .setView(in)
            .setPositiveButton(problem == null ? "Connect" : "Try again", (d, w) -> {
                String text = in.getText().toString().trim();
                String link = text.contains("://") ? text : "https://" + text;
                asking = null;
                if (Page.origin(link) == null) askAddress(problem); else Page.open(this, link);
            }).setNegativeButton("Close", (d, w) -> finish()).show();
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK || Page.picking == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            ClipData many = data.getClipData();
            if (many != null) {
                files = new Uri[many.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = many.getItemAt(i).getUri();
            } else if (data.getData() != null) files = new Uri[] { data.getData() };
        }
        Page.picking.onReceiveValue(files);
        Page.picking = null;
    }

    void askToNotify() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 1);
        } else answer(true);
    }
    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        boolean yes = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (code == Voice.ASK_MIC) Voice.permission(this, yes); else answer(yes);
    }
    private void answer(boolean yes) {
        Page.run("window.notifyAnswer && notifyAnswer(" + yes + ")");
        // Without this, Android cuts the connection while the phone sleeps.
        if (yes && !getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName())) {
            try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
            catch (RuntimeException e) { /* this phone has no such screen */ }
        }
    }
}
