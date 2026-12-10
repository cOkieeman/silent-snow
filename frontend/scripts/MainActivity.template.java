package cn.xueluowusheng.client;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.security.KeyPairGeneratorSpec;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebMessage;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import java.io.OutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.security.auth.x500.X500Principal;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final Uri APP_ORIGIN = Uri.parse("https://localhost");
    private static final String VAULT_PREFS = "xueluo_sec_vault";
    private static final String VAULT_ALIAS = "cn.xueluowusheng.client.secrets.v1";
    private static final String WRAP_ALIAS = "cn.xueluowusheng.client.secrets.wrap.v1";
    private static final Object VAULT_LOCK = new Object();
    private final String vaultToken = String.format(Locale.ROOT, "%064x", new BigInteger(256, new SecureRandom()));
    private final ExecutorService exportExecutor = Executors.newSingleThreadExecutor();
    private ActivityResultLauncher<Intent> createDocumentLauncher;
    private volatile String pendingExportRequestId = null;
    private volatile byte[] pendingExportBytes = null;

    @Override
    @SuppressWarnings("deprecation") // Capacitor 6 constructor retains the app's JSON configuration.
    protected void load() {
        config = new CapConfig(getAssets(), null) {
            @Override
            public boolean isLoggingEnabled() {
                // Capacitor's native and JS debug loggers serialize plugin arguments, including HTTP headers.
                return false;
            }
        };
        // BridgeActivity has inflated the WebView here; super.load() starts its first navigation.
        WebView webView = findViewById(com.getcapacitor.android.R.id.webview);
        if (webView != null) webView.addJavascriptInterface(new NativeExportBridge(), "XueluoAndroidNative");
        super.load();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        createDocumentLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                final String reqId = pendingExportRequestId;
                final byte[] data = pendingExportBytes;
                pendingExportRequestId = null;
                pendingExportBytes = null;
                if (reqId == null) return;

                if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
                    resolveExportToJs(reqId, false, true, "已取消保存");
                    return;
                }
                final Uri uri = result.getData().getData();
                if (data == null) {
                    resolveExportToJs(reqId, false, false, "导出内容为空");
                    return;
                }
                exportExecutor.execute(() -> {
                    try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                        if (out == null) {
                            resolveExportToJs(reqId, false, false, "无法写入目标文件");
                            return;
                        }
                        out.write(data);
                        out.flush();
                        resolveExportToJs(reqId, true, false, "已保存");
                    } catch (Exception ex) {
                        resolveExportToJs(reqId, false, false, "保存失败：" + (ex.getMessage() != null ? ex.getMessage() : "写入异常"));
                    }
                });
            }
        );

        Window window = getWindow();
        int inkPine = Color.parseColor("#132018");
        window.setStatusBarColor(inkPine);
        window.setNavigationBarColor(inkPine);
        WindowCompat.setDecorFitsSystemWindows(window, true);

        WindowInsetsControllerCompat insetsController =
            WindowCompat.getInsetsController(window, window.getDecorView());
        if (insetsController != null) {
            insetsController.setAppearanceLightStatusBars(false);
            insetsController.setAppearanceLightNavigationBars(false);
        }

        // Guard against Android 15 (API 35+) / OEM forced edge-to-edge overlapping status bar, nav bar, or IME keyboard.
        // On API <= 34 where DecorView already consumes systemBars + IME under adjustResize, incoming insets are 0 (zero double-padding).
        // On API 35+ forced edge-to-edge, incoming bars + IME are non-zero and padded cleanly in one place.
        View rootView = findViewById(android.R.id.content);
        if (rootView != null) {
            rootView.setBackgroundColor(inkPine);
            ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, insets) -> {
                Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                int bottom = Math.max(bars.bottom, ime.bottom);
                v.setPadding(bars.left, bars.top, bars.right, bottom);
                return insets.inset(bars.left, bars.top, bars.right, bottom);
            });
            ViewCompat.requestApplyInsets(rootView);
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            WebSettings settings = webView.getSettings();
            // Prevent Android OS system font magnification from blowing up UI chrome & buttons;
            // readers adjust prose font size smoothly inside the app's own Settings screen.
            settings.setTextZoom(100);
            webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        }
    }

    @Override
    public void onDestroy() {
        exportExecutor.shutdownNow();
        super.onDestroy();
    }

    private void resolveExportToJs(String requestId, boolean saved, boolean canceled, String message) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        String js = "window.__xueluoResolveAndroidExport && window.__xueluoResolveAndroidExport("
            + JSONObject.quote(requestId) + ","
            + (saved ? "true" : "false") + ","
            + (canceled ? "true" : "false") + ","
            + JSONObject.quote(message != null ? message : "") + ");";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    private void launchCreateDocument(String requestId, String fileName, String mimeType, byte[] data) {
        runOnUiThread(() -> {
            if (pendingExportRequestId != null) {
                resolveExportToJs(requestId, false, false, "已有导出窗口正在打开");
                return;
            }
            pendingExportRequestId = requestId;
            pendingExportBytes = data;
            try {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType((mimeType != null && !mimeType.isEmpty()) ? mimeType : "application/octet-stream");
                intent.putExtra(Intent.EXTRA_TITLE, (fileName != null && !fileName.isEmpty()) ? fileName : "xueluo-export.txt");
                createDocumentLauncher.launch(intent);
            } catch (Exception ex) {
                pendingExportRequestId = null;
                pendingExportBytes = null;
                resolveExportToJs(requestId, false, false, "系统未提供文件保存选择器");
            }
        });
    }

    // Only loaded on Android 6+, where WebView.postWebMessage is part of the framework.
    private static class Api23WebMessage {
        static void post(WebView view, String message, Uri origin) {
            view.postWebMessage(new WebMessage(message), origin);
        }
    }

    // Only loaded on Android 6+, where AndroidKeyStore supports symmetric keys.
    private static class DeviceAes {
        static SecretKey key(boolean allowCreate) throws Exception {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if (store.containsAlias(VAULT_ALIAS)) return (SecretKey) store.getKey(VAULT_ALIAS, null);
            if (!allowCreate) throw new KeyStoreException("Vault key unavailable");
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(VAULT_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build());
            return generator.generateKey();
        }
    }

    // Android 5.1 keeps RSA private keys in AndroidKeyStore. PKCS#1 v1.5 is the
    // supported RSA padding there. Wrap only a fresh random AES key, never the user's value.
    private static class WrappedRecord {
        static String encrypt(Key publicKey, String name, String value) throws Exception {
            SecureRandom random = new SecureRandom();
            byte[] dataKey = new byte[32];
            byte[] iv = new byte[12];
            random.nextBytes(dataKey);
            random.nextBytes(iv);
            try {
                Cipher wrapper = Cipher.getInstance("RSA/ECB/PKCS1Padding");
                wrapper.init(Cipher.ENCRYPT_MODE, publicKey);
                byte[] wrapped = wrapper.doFinal(dataKey);
                byte[] ciphertext = crypt(Cipher.ENCRYPT_MODE, dataKey, iv, name, value.getBytes(StandardCharsets.UTF_8));
                return "r1." + Base64.encodeToString(wrapped, Base64.NO_WRAP)
                    + "." + Base64.encodeToString(iv, Base64.NO_WRAP) + "." + Base64.encodeToString(ciphertext, Base64.NO_WRAP);
            } finally {
                Arrays.fill(dataKey, (byte) 0);
            }
        }

        static String decrypt(Key privateKey, String name, String[] parts) throws Exception {
            byte[] wrapped = Base64.decode(parts[1], Base64.NO_WRAP);
            byte[] iv = Base64.decode(parts[2], Base64.NO_WRAP);
            byte[] ciphertext = Base64.decode(parts[3], Base64.NO_WRAP);
            if (wrapped.length != 256 || iv.length != 12 || ciphertext.length < 16) throw new KeyStoreException("Invalid vault record");
            Cipher wrapper = Cipher.getInstance("RSA/ECB/PKCS1Padding");
            wrapper.init(Cipher.DECRYPT_MODE, privateKey);
            byte[] dataKey = wrapper.doFinal(wrapped);
            try {
                if (dataKey.length != 32) throw new KeyStoreException("Invalid vault key");
                return new String(crypt(Cipher.DECRYPT_MODE, dataKey, iv, name, ciphertext), StandardCharsets.UTF_8);
            } finally {
                Arrays.fill(dataKey, (byte) 0);
            }
        }

        private static byte[] crypt(int mode, byte[] key, byte[] iv, String name, byte[] data) throws Exception {
            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(mode, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
            aes.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            return aes.doFinal(data);
        }
    }

    private class NativeExportBridge {
        @JavascriptInterface
        public boolean isVaultSupported() {
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1;
        }

        // JavascriptInterface is visible to every frame. Deliver the capability only to
        // the Capacitor app's top-level origin, even if another frame requested it.
        @JavascriptInterface
        public boolean requestVaultAccess() {
            if (!isVaultSupported()) return false;
            runOnUiThread(() -> {
                if (getBridge() == null || getBridge().getWebView() == null || isDestroyed()) return;
                WebView view = getBridge().getWebView();
                String message = "xueluo-vault:" + vaultToken;
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        Api23WebMessage.post(view, message, APP_ORIGIN);
                        return;
                    }
                } catch (RuntimeException ignored) {
                    // Some old system WebViews do not implement postWebMessage reliably.
                }
                try {
                    String origin = JSONObject.quote(APP_ORIGIN.toString());
                    // evaluateJavascript runs in the main frame. Check its origin inside that same
                    // execution so navigation between requesting access and delivery cannot leak the token.
                    view.evaluateJavascript("(function(){if(window===window.top && window.location.origin===" + origin
                        + "){window.postMessage(" + JSONObject.quote(message) + "," + origin + ");}})()", null);
                } catch (RuntimeException ignored) {
                    // The WebView may have closed while the request was queued.
                }
            });
            return true;
        }

        private boolean canUseVault(String token, String key) {
            return isVaultSupported() && vaultToken.equals(token) && key != null && !key.isEmpty();
        }

        @JavascriptInterface
        public String getSecret(String token, String key, boolean migratePreferences) {
            if (!canUseVault(token, key)) return "{\"ok\":false}";
            synchronized (VAULT_LOCK) {
                try {
                    SharedPreferences prefs = getSharedPreferences(VAULT_PREFS, MODE_PRIVATE);
                    String record = prefs.getString(key, null);
                    // Let a previously installed secure plugin supply its newer value before
                    // importing Preferences. An unreadable vault record remains an error.
                    if (record == null && !migratePreferences) return "{\"ok\":true,\"value\":null}";
                    SharedPreferences legacy = getSharedPreferences("CapacitorStorage", MODE_PRIVATE);
                    String oldKey = "sec_" + key;
                    if (record == null) {
                        String oldValue = legacy.getString(oldKey, null);
                        if (oldValue == null) return "{\"ok\":true,\"value\":null}";
                        record = encryptRecord(prefs, key, oldValue);
                        if (!commitRecord(prefs, key, record)) return "{\"ok\":false}";
                    }
                    // Authenticate the current record before removing a remaining legacy copy.
                    String value = decryptRecord(key, record);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && record.startsWith("r1.")) {
                        try {
                            commitRecord(prefs, key, encryptRecord(prefs, key, value));
                        } catch (Exception ignored) {
                            // The previous encrypted record stays readable if the upgrade has to wait.
                        }
                    }
                    if (legacy.contains(oldKey) && !legacy.edit().remove(oldKey).commit()) return "{\"ok\":false}";
                    return new JSONObject().put("ok", true).put("value", value).toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false}";
                }
            }
        }

        @JavascriptInterface
        public boolean setSecret(String token, String key, String value) {
            if (!canUseVault(token, key) || value == null) return false;
            synchronized (VAULT_LOCK) {
                try {
                    SharedPreferences prefs = getSharedPreferences(VAULT_PREFS, MODE_PRIVATE);
                    if (!commitRecord(prefs, key, encryptRecord(prefs, key, value))) return false;
                    return getSharedPreferences("CapacitorStorage", MODE_PRIVATE).edit().remove("sec_" + key).commit();
                } catch (Exception ignored) {
                    return false;
                }
            }
        }

        @JavascriptInterface
        public boolean deleteSecret(String token, String key) {
            if (!canUseVault(token, key)) return false;
            synchronized (VAULT_LOCK) {
                try {
                    // Clear the fallback first so an interrupted delete cannot resurrect it.
                    if (!getSharedPreferences("CapacitorStorage", MODE_PRIVATE).edit().remove("sec_" + key).commit()) return false;
                    return commitRecord(getSharedPreferences(VAULT_PREFS, MODE_PRIVATE), key, null);
                } catch (Exception ignored) {
                    return false;
                }
            }
        }

        private String encryptRecord(SharedPreferences prefs, String key, String value) throws Exception {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                Key publicKey = rsaEntry(!hasRecords(prefs, "r1.")).getCertificate().getPublicKey();
                return WrappedRecord.encrypt(publicKey, key, value);
            }
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            // AndroidKeyStore generates a fresh IV on each encryption.
            cipher.init(Cipher.ENCRYPT_MODE, DeviceAes.key(!hasRecords(prefs, "1.")));
            cipher.updateAAD(key.getBytes(StandardCharsets.UTF_8));
            byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            return "1." + Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
                + "." + Base64.encodeToString(ciphertext, Base64.NO_WRAP);
        }

        private String decryptRecord(String key, String record) throws Exception {
            String[] parts = record.split("\\.", -1);
            if (parts.length == 4 && "r1".equals(parts[0])) {
                return WrappedRecord.decrypt(rsaEntry(false).getPrivateKey(), key, parts);
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || parts.length != 3 || !"1".equals(parts[0])) {
                throw new KeyStoreException("Invalid vault record");
            }
            byte[] iv = Base64.decode(parts[1], Base64.NO_WRAP);
            if (iv.length != 12) throw new KeyStoreException("Invalid vault IV");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, DeviceAes.key(false), new GCMParameterSpec(128, iv));
            cipher.updateAAD(key.getBytes(StandardCharsets.UTF_8));
            return new String(cipher.doFinal(Base64.decode(parts[2], Base64.NO_WRAP)), StandardCharsets.UTF_8);
        }

        private boolean hasRecords(SharedPreferences prefs, String prefix) {
            for (Object value : prefs.getAll().values()) {
                if (value instanceof String && ((String) value).startsWith(prefix)) return true;
            }
            return false;
        }

        @SuppressWarnings("deprecation") // API 22 exposes RSA through KeyPairGeneratorSpec.
        private KeyStore.PrivateKeyEntry rsaEntry(boolean allowCreate) throws Exception {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if (!store.containsAlias(WRAP_ALIAS)) {
                if (!allowCreate) throw new KeyStoreException("Vault key unavailable");
                Calendar start = Calendar.getInstance();
                Calendar end = (Calendar) start.clone();
                end.add(Calendar.YEAR, 50);
                KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA", "AndroidKeyStore");
                generator.initialize(new KeyPairGeneratorSpec.Builder(MainActivity.this)
                    .setAlias(WRAP_ALIAS).setKeySize(2048).setSubject(new X500Principal("CN=Xueluo vault"))
                    .setSerialNumber(BigInteger.ONE).setStartDate(start.getTime()).setEndDate(end.getTime()).build());
                generator.generateKeyPair();
            }
            return (KeyStore.PrivateKeyEntry) store.getEntry(WRAP_ALIAS, null);
        }

        private boolean commitRecord(SharedPreferences prefs, String key, String record) {
            String previous = prefs.getString(key, null);
            if (previous == null && record == null) return true;
            boolean committed = false;
            try {
                // putString(key, null) removes the entry. Wait for disk before acknowledging migration.
                committed = prefs.edit().putString(key, record).commit();
                return committed;
            } finally {
                // SharedPreferences updates memory before disk; a failed commit must not
                // make a later migration remove the only durable copy of the old value.
                if (!committed) prefs.edit().putString(key, previous).commit();
            }
        }

        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public void saveTextFile(String requestId, String fileName, String mimeType, String textContent) {
            byte[] bytes = (textContent != null ? textContent : "").getBytes(StandardCharsets.UTF_8);
            launchCreateDocument(requestId, fileName, mimeType, bytes);
        }

        @JavascriptInterface
        public void saveBase64File(String requestId, String fileName, String mimeType, String base64Content) {
            try {
                byte[] bytes = Base64.decode(base64Content != null ? base64Content : "", Base64.DEFAULT);
                launchCreateDocument(requestId, fileName, mimeType, bytes);
            } catch (IllegalArgumentException ex) {
                resolveExportToJs(requestId, false, false, "文件编码无效");
            }
        }

        @JavascriptInterface
        public boolean shareText(String title, String textContent) {
            try {
                runOnUiThread(() -> {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType("text/plain");
                    sendIntent.putExtra(Intent.EXTRA_SUBJECT, title != null ? title : "哀鸿 · 雪落无声");
                    sendIntent.putExtra(Intent.EXTRA_TEXT, textContent != null ? textContent : "");
                    startActivity(Intent.createChooser(sendIntent, title != null ? title : "分享内容"));
                });
                return true;
            } catch (Exception ex) {
                return false;
            }
        }
    }
}
