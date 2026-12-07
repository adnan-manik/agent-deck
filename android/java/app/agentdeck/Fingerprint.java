package app.agentdeck;

import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/**
 * Fingerprint unlock. Each laptop gives this phone a random key; the keys are kept encrypted with a key in the
 * phone's keystore that only works for 30 seconds after a fingerprint. One touch unlocks every laptop.
 */
final class Fingerprint {
    private static final String KEY = "agent-deck-fingerprint";
    private static final int SECONDS = 30;

    private static SharedPreferences saved(Context c) { return c.getSharedPreferences("fingerprint", Context.MODE_PRIVATE); }

    /** "ready", "none" when no fingerprint is set up, or "unavailable". */
    static String state(Context c) {
        BiometricManager m = c.getSystemService(BiometricManager.class);
        if (m == null) return "unavailable";
        int r = Build.VERSION.SDK_INT >= 30 ? m.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) : m.canAuthenticate();
        if (r == BiometricManager.BIOMETRIC_SUCCESS) return "ready";
        return r == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ? "none" : "unavailable";
    }

    interface Done { void ok(String json); void no(String why); }

    private static SecretKey key(boolean make) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY)) return (SecretKey) ks.getKey(KEY, null);
        if (!make) return null;
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUserAuthenticationRequired(true);
        if (Build.VERSION.SDK_INT >= 30) spec.setUserAuthenticationParameters(SECONDS, KeyProperties.AUTH_BIOMETRIC_STRONG);
        else spec.setUserAuthenticationValidityDurationSeconds(SECONDS);
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(spec.build());
        return g.generateKey();
    }
    static void forgetAll(Context c) {
        try { KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null); ks.deleteEntry(KEY); } catch (Exception e) { /* nothing kept */ }
        saved(c).edit().clear().apply();
    }

    private static JSONObject read(Context c) throws Exception {
        String blob = saved(c).getString("keys", null);
        SecretKey k = key(false);
        if (blob == null || k == null) return new JSONObject();
        byte[] all = Base64.decode(blob, Base64.NO_WRAP);
        Cipher ci = Cipher.getInstance("AES/GCM/NoPadding");
        ci.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(128, all, 0, 12));
        JSONObject keys = new JSONObject(new String(ci.doFinal(all, 12, all.length - 12), StandardCharsets.UTF_8));
        for (String gone : saved(c).getStringSet("removed", java.util.Collections.emptySet())) keys.remove(gone);
        return keys;
    }
    private static void write(Context c, JSONObject keys) throws Exception {
        Cipher ci = Cipher.getInstance("AES/GCM/NoPadding");
        ci.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] iv = ci.getIV(), body = ci.doFinal(keys.toString().getBytes(StandardCharsets.UTF_8));
        byte[] all = new byte[iv.length + body.length];
        System.arraycopy(iv, 0, all, 0, iv.length);
        System.arraycopy(body, 0, all, iv.length, body.length);
        saved(c).edit().putString("keys", Base64.encodeToString(all, Base64.NO_WRAP)).remove("removed").apply();
    }

    /** Asks for a fingerprint, then runs the job while the keystore key is usable. */
    private static void withFinger(MainActivity a, String title, Done done, Job job) {
        if (a == null) { done.no("Open Agent Deck first."); return; }
        BiometricPrompt.Builder b = new BiometricPrompt.Builder(a).setTitle(title).setSubtitle("Agent Deck");
        if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        b.setNegativeButton("Use PIN", a.getMainExecutor(), (d, w) -> done.no("Enter your PIN."));
        b.build().authenticate(new CancellationSignal(), a.getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
            @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) {
                try { done.ok(job.run()); }
                catch (KeyPermanentlyInvalidatedException e) { forgetAll(a); done.no("Your fingerprints changed on this phone, so fingerprint unlock was turned off. Enter your PIN to turn it on again."); }
                catch (Exception e) { done.no("Fingerprint unlock didn't work: " + e.getMessage()); }
            }
            @Override public void onAuthenticationError(int code, CharSequence why) { done.no(why.toString()); }
        });
    }
    interface Job { String run() throws Exception; }

    /** Adds laptop keys ({"laptop id": "key"}) to the ones kept behind the fingerprint. */
    static void save(MainActivity a, String json, Done done) {
        withFinger(a, "Turn on fingerprint unlock", done, () -> {
            JSONObject keys;
            try { keys = read(a); } catch (KeyPermanentlyInvalidatedException e) { forgetAll(a); keys = new JSONObject(); }
            JSONObject add = new JSONObject(json);
            for (Iterator<String> it = add.keys(); it.hasNext();) { String id = it.next(); keys.put(id, add.getString(id)); }
            write(a, keys);
            return "{}";
        });
    }
    static void load(MainActivity a, Done done) {
        if (a != null && saved(a).getString("keys", null) == null) { done.no("Fingerprint unlock is off. Enter your PIN."); return; }
        withFinger(a, "Unlock Agent Deck", done, () -> read(a).toString());
    }
    /** Forgets one laptop's key. It's dropped for good the next time the keys are saved. */
    static void remove(Context c, String id) {
        java.util.Set<String> gone = new java.util.HashSet<>(saved(c).getStringSet("removed", java.util.Collections.emptySet()));
        gone.add(id);
        saved(c).edit().putStringSet("removed", gone).apply();
    }
}
