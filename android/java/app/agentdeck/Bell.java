package app.agentdeck;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The bell: a tiny connection of the app's own to each laptop's relay room, that only hears "a call rings" and "it stopped".
 * Some phones (Xiaomi above all) freeze the page in the background, so its connection can't ring the phone; this one lives
 * in the app itself, next to the Listener service. It hears nothing else: no names, no messages, only a call's random id.
 */
final class Bell {
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final Map<String, Line> lines = new HashMap<>(); // "origin/ROOM" -> its connection
    private static Context app;
    private static boolean on;
    private static ConnectivityManager.NetworkCallback watching;

    private static SharedPreferences saved(Context c) { return c.getSharedPreferences("bell", Context.MODE_PRIVATE); }

    /** The page says which rooms to listen in: [{origin, room, name}]. */
    static void rooms(Context c, String json) {
        saved(c).edit().putString("rooms", json).apply();
        if (on) start(c);
    }

    /** While the Listener runs. */
    static synchronized void start(Context c) {
        app = c.getApplicationContext();
        on = true;
        Map<String, String[]> want = new HashMap<>();
        try {
            JSONArray list = new JSONArray(saved(app).getString("rooms", "[]"));
            for (int i = 0; i < list.length(); i++) {
                JSONObject r = list.getJSONObject(i);
                String origin = Page.origin(r.optString("origin")), room = r.optString("room");
                if (origin != null && room.matches("[A-Z2-9]{4}")) want.put(origin + "/" + room, new String[] { origin, room, r.optString("name") });
            }
        } catch (Exception e) { /* nothing saved yet */ }
        for (String k : new java.util.ArrayList<>(lines.keySet())) if (!want.containsKey(k)) lines.remove(k).stop();
        for (Map.Entry<String, String[]> w : want.entrySet()) {
            Line l = lines.get(w.getKey());
            if (l != null) { l.name = w.getValue()[2]; continue; }
            l = new Line(w.getValue()[0], w.getValue()[1], w.getValue()[2]);
            lines.put(w.getKey(), l);
            l.start();
        }
        if (watching == null) {
            // A new network: the old connections are dead even if they don't know it yet.
            watching = new ConnectivityManager.NetworkCallback() {
                private Network last;
                @Override public void onAvailable(Network n) { if (last != null && !n.equals(last)) again(); last = n; }
            };
            try { app.getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(watching); } catch (RuntimeException e) { watching = null; }
        }
    }

    static synchronized void stop() {
        on = false;
        for (Line l : lines.values()) l.stop();
        lines.clear();
        if (watching != null) {
            try { app.getSystemService(ConnectivityManager.class).unregisterNetworkCallback(watching); } catch (RuntimeException e) { /* gone */ }
            watching = null;
        }
    }

    private static synchronized void again() { for (Line l : lines.values()) l.again(); }

    /** One room: connect, listen, and connect again whenever it drops. */
    private static final class Line implements Runnable {
        final String origin, room;
        volatile String name;
        private volatile boolean stopped;
        private volatile Socket socket;
        private Thread thread, pinger;
        private final Object writing = new Object();

        Line(String origin, String room, String name) { this.origin = origin; this.room = room; this.name = name; }

        void start() { thread = new Thread(this, "bell " + room); thread.setDaemon(true); thread.start(); }
        void stop() { stopped = true; close(); if (thread != null) thread.interrupt(); }
        void again() { close(); if (thread != null) thread.interrupt(); }
        // Closing a secure socket writes to the network, which Android doesn't allow on the main thread.
        private void close() {
            Socket s = socket;
            if (s == null) return;
            socket = null;
            new Thread(() -> { try { s.close(); } catch (IOException e) { /* closed */ } }, "bell close").start();
        }

        @Override public void run() {
            long wait = 2_000;
            while (!stopped) {
                PowerManager.WakeLock awake = app.getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "agentdeck:bell");
                awake.acquire(30_000); // while it connects; the phone may be asleep
                try {
                    connect();
                    wait = 2_000;
                    awake.release();
                    listen();
                } catch (Exception e) { /* dropped, or can't reach the relay */ }
                finally { if (awake.isHeld()) awake.release(); close(); }
                if (stopped) break;
                try { Thread.sleep(wait); } catch (InterruptedException e) { wait = 1_000; continue; }
                wait = Math.min(wait * 2, 60_000);
            }
        }

        private void connect() throws Exception {
            Uri u = Uri.parse(origin);
            String host = u.getHost();
            int port = u.getPort() > 0 ? u.getPort() : 443;
            Socket raw = new Socket();
            raw.connect(new InetSocketAddress(host, port), 15_000);
            SSLSocket s = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(raw, host, port, true);
            SSLParameters p = s.getSSLParameters();
            p.setEndpointIdentificationAlgorithm("HTTPS"); // checks the certificate is for this host
            p.setServerNames(Collections.singletonList(new SNIHostName(host)));
            s.setSSLParameters(p);
            s.setSoTimeout(20_000);
            s.startHandshake();
            socket = s;

            byte[] nonce = new byte[16];
            new SecureRandom().nextBytes(nonce);
            String key = Base64.encodeToString(nonce, Base64.NO_WRAP);
            String hello = "GET /ws/wait/" + room + " HTTP/1.1\r\nHost: " + host + (u.getPort() > 0 ? ":" + port : "") + "\r\n"
                + "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\n"
                + "Origin: " + origin + "\r\nUser-Agent: AgentDeck-Android\r\n\r\n";
            OutputStream out = s.getOutputStream();
            out.write(hello.getBytes(StandardCharsets.US_ASCII));
            out.flush();

            InputStream in = s.getInputStream();
            ByteArrayOutputStream head = new ByteArrayOutputStream();
            int b, n = 0;
            while ((b = in.read()) != -1 && head.size() < 8192) {
                head.write(b);
                n = (b == '\r' || b == '\n') ? n + 1 : 0;
                if (n == 4) break;
            }
            String answer = head.toString("ISO-8859-1");
            if (!answer.startsWith("HTTP/1.1 101")) throw new IOException("refused: " + answer.split("\r\n")[0]);
            String expected = Base64.encodeToString(MessageDigest.getInstance("SHA-1")
                .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)), Base64.NO_WRAP);
            if (!answer.toLowerCase(java.util.Locale.ROOT).contains("sec-websocket-accept: " + expected.toLowerCase(java.util.Locale.ROOT))) throw new IOException("not a websocket");
            s.setSoTimeout(130_000); // "pong" comes every 50 seconds; nothing for this long means the connection is dead
        }

        private void listen() throws Exception {
            final Socket s = socket;
            pinger = new Thread(() -> {
                try { while (!stopped && socket == s) { send(s, 0x1, "ping".getBytes(StandardCharsets.US_ASCII)); Thread.sleep(50_000); } }
                catch (Exception e) { close(); }
            }, "bell ping " + room);
            pinger.setDaemon(true);
            pinger.start();
            try {
                InputStream in = s.getInputStream();
                while (!stopped) {
                    int b0 = in.read(), b1 = in.read();
                    if (b0 < 0 || b1 < 0) return;
                    int op = b0 & 0x0f;
                    long len = b1 & 0x7f;
                    if (len == 126) len = (read(in) << 8) | read(in);
                    else if (len == 127) { len = 0; for (int i = 0; i < 8; i++) len = (len << 8) | read(in); }
                    if ((b1 & 0x80) != 0) for (int i = 0; i < 4; i++) read(in); // servers don't mask, but skip it if one does
                    if (len > 4096) return;
                    byte[] data = new byte[(int) len];
                    for (int got = 0; got < len;) { int r = in.read(data, got, (int) len - got); if (r < 0) return; got += r; }
                    if (op == 0x8) return; // closed
                    if (op == 0x9) send(s, 0xA, data); // ping: pong
                    if (op == 0x1) heard(new String(data, StandardCharsets.UTF_8));
                }
            } finally { pinger.interrupt(); }
        }

        private static int read(InputStream in) throws IOException { int b = in.read(); if (b < 0) throw new IOException("ended"); return b; }

        private void send(Socket s, int op, byte[] data) throws IOException {
            byte[] mask = new byte[4];
            new SecureRandom().nextBytes(mask);
            ByteArrayOutputStream f = new ByteArrayOutputStream();
            f.write(0x80 | op);
            f.write(0x80 | data.length); // only short messages go out
            f.write(mask, 0, 4);
            for (int i = 0; i < data.length; i++) f.write(data[i] ^ mask[i & 3]);
            synchronized (writing) { OutputStream o = s.getOutputStream(); o.write(f.toByteArray()); o.flush(); }
        }

        private void heard(String text) {
            boolean ends = text.startsWith("ring-end ");
            if (!ends && !text.startsWith("ring ")) return; // "online", "offline", "pong"
            final String call = text.substring(ends ? 9 : 5);
            if (!call.matches("call_[\\w-]{1,60}")) return;
            if (ends) { main.post(() -> Ring.stop(app, call)); return; }
            PowerManager.WakeLock awake = app.getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "agentdeck:ring");
            awake.acquire(10_000); // until the ringtone plays
            final String who = name;
            main.post(() -> Ring.bell(app, call, who));
        }
    }
}
