package cn.xueluowusheng.client;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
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
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.X509EncodedKeySpec;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Date;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HttpsURLConnection;
import javax.security.auth.x500.X500Principal;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final Uri APP_ORIGIN = Uri.parse("https://localhost");
    private static final String VAULT_PREFS = "xueluo_sec_vault";
    private static final String BETA_PRESET_PREFS = "xueluo_beta_preset_vault";
    private static final String BETA_PRESET_KEY = "runtime_preset_envelope_v1";
    private static final int MAX_BETA_PRESET_BYTES = 512 * 1024;
    private static final String VAULT_ALIAS = "cn.xueluowusheng.client.secrets.v1";
    private static final String WRAP_ALIAS = "cn.xueluowusheng.client.secrets.wrap.v1";
    private static final Object VAULT_LOCK = new Object();
    private static final Object BETA_PRESET_LOCK = new Object();

    // Fixed official GitHub Release endpoints and embedded RSA-3072 SPKI public key (deploy/update-public.pem)
    private static final String UPDATE_MANIFEST_URL =
        "https://github.com/cOkieeman/silent-snow/releases/latest/download/xueluo-update.json";
    private static final String UPDATE_RELEASES_BASE =
        "https://github.com/cOkieeman/silent-snow/releases";
    private static final String UPDATE_PUBLIC_KEY_B64 =
        "MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA2ZD3gu7bTNF2xDOA4ps2"
        + "CcnuHV6qrijBkjjTgxl01zmOYISfmTJwyRxDmTtMwHJx+uVnzZu2r0CzOqWznHY2"
        + "xHPgZDR7EA46k3bcbI6ztMQGLo1qrY+0YR2tGac1/kgOBPBrO0S8nZEiW+C/cbGE"
        + "N0lp03hx0e3FhXUK5KndNeqt9Fh/D2PKT37ZgbWGzwsRAUnmkl3N1dc2a39RQ1QF"
        + "ufmrUiwCnX8WNQM4K4JNyRl8d6UbNlmdPixQXxyNFJV5j6095qHPgZw2bvANGl81"
        + "l4o6NFjlEiJK+HoJmd+6fESr8dB4w3Vmt0G5o4szvnjOynxlvuxMIYDy1uoi9jFB"
        + "9B+WgXOQ/wzgMHs8WrDrAF9CD4CZ6pXrE9king7AlGvHSx/gnBt0NhQMPsZ2Vzek"
        + "0U1SzlytQTSr+NBMAprGSINEC8Fc4AZcvr4Ol/RZi47VHhUFPG2zKiI2+zjxuUoa"
        + "0Tct4xXLBNW84UIvM6tY0lM5+FEGRAbylrrh7dRb3CGTAgMBAAE=";
    private static final int MAX_MANIFEST_BYTES = 262_144;
    private static final long MAX_ASSET_BYTES = 1024L * 1024L * 1024L;
    private static final int MAX_NOTES_LENGTH = 4000;
    private static final int MAX_REDIRECTS = 5;
    private static final Pattern STRICT_BASE64_PATTERN =
        Pattern.compile("^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$");
    private static final Pattern VERSION_PATTERN =
        Pattern.compile("^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:\\.(?:0|[1-9]\\d*))?$");
    private static final Pattern TAG_PATTERN =
        Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$");
    private static final Pattern APK_FILE_PATTERN =
        Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\\.apk$");
    private static final Pattern SHA256_HEX_PATTERN =
        Pattern.compile("^[0-9a-f]{64}$");

    private final String vaultToken = String.format(Locale.ROOT, "%064x", new BigInteger(256, new SecureRandom()));
    private final ExecutorService exportExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final Object updateLock = new Object();
    private final AtomicBoolean updateCheckRunning = new AtomicBoolean(false);
    private final AtomicBoolean updateDownloadRunning = new AtomicBoolean(false);
    private final AtomicBoolean updateDownloadCanceled = new AtomicBoolean(false);
    private volatile String cachedUpdateStateJson = null;
    private volatile VerifiedAndroidRelease verifiedRelease = null;
    private volatile File verifiedApkFile = null;

    private ActivityResultLauncher<Intent> createDocumentLauncher;
    private ActivityResultLauncher<Intent> installPermissionLauncher;
    private volatile String pendingExportRequestId = null;
    private volatile byte[] pendingExportBytes = null;

    private static final class VerifiedAndroidRelease {
        final String version;
        final String tag;
        final String notes;
        final String apkFile;
        final long apkSize;
        final String apkSha256;

        VerifiedAndroidRelease(
            String version,
            String tag,
            String notes,
            String apkFile,
            long apkSize,
            String apkSha256
        ) {
            this.version = version;
            this.tag = tag;
            this.notes = notes;
            this.apkFile = apkFile;
            this.apkSize = apkSize;
            this.apkSha256 = apkSha256;
        }

        boolean hasApkAsset() {
            return apkFile != null && apkSize > 0 && apkSha256 != null;
        }
    }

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

        installPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                File apk = verifiedApkFile;
                if (apk != null && apk.exists()) {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls()) {
                        promptSystemApkInstall(apk);
                    } else {
                        publishUpdateState(
                            "permission_required",
                            verifiedRelease,
                            apk.length(),
                            apk.length(),
                            100,
                            "尚未开启「安装未知应用」权限，授权后点击继续安装。",
                            null
                        );
                    }
                }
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
        updateDownloadCanceled.set(true);
        exportExecutor.shutdownNow();
        updateExecutor.shutdownNow();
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

    // -------------------------------------------------------------------------
    // Signed In-App Update Engine (Android Release APK)
    // -------------------------------------------------------------------------

    private boolean hasBundledBetaPreset() {
        try (InputStream ignored = getAssets().open("public/assets/runtime-preset.dat")) {
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean hasPreservedBetaPreset() {
        try {
            SharedPreferences prefs = getSharedPreferences(BETA_PRESET_PREFS, MODE_PRIVATE);
            return prefs.getString(BETA_PRESET_KEY, null) != null;
        } catch (Exception ignored) {
            return false;
        }
    }

    private String getBetaPresetMode() {
        if (hasBundledBetaPreset()) return "preserve_on_update";
        if (hasPreservedBetaPreset()) return "already_preserved";
        return "none";
    }

    private static boolean isValidPresetEnvelopeJson(String rawEnvelope) {
        if (rawEnvelope == null || rawEnvelope.trim().isEmpty()) return false;
        try {
            JSONObject obj = new JSONObject(rawEnvelope);
            int v = obj.optInt("v", -1);
            String d = obj.optString("d", "");
            return (v == 1 || v == 2 || v == 3) && !d.isEmpty();
        } catch (Exception ignored) {
            return false;
        }
    }

    private String readBundledBetaPresetRaw() throws IOException {
        try (InputStream in = getAssets().open("public/assets/runtime-preset.dat")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int total = 0;
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > MAX_BETA_PRESET_BYTES) {
                    throw new IOException("内置线路配置文件超出大小限制");
                }
                out.write(buf, 0, n);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    /**
     * Persists bundled runtime-preset.dat (still in its original encrypted envelope) with an
     * additional Android Keystore encryption layer, atomic SharedPreferences commit, and mandatory
     * readback decryption comparison. Called strictly on user-confirmed updates.
     */
    private void preserveBetaPresetForUpdate() {
        synchronized (BETA_PRESET_LOCK) {
            if (hasBundledBetaPreset()) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP_MR1) {
                    throw new SecurityException("当前系统不支持硬件安全存储，无法安全保留内置内测线路，已阻止本次更新。");
                }
                try {
                    String rawEnvelope = readBundledBetaPresetRaw();
                    if (!isValidPresetEnvelopeJson(rawEnvelope)) {
                        throw new SecurityException("内置内测线路封装格式异常，已阻止本次更新。");
                    }
                    SharedPreferences prefs = getSharedPreferences(BETA_PRESET_PREFS, MODE_PRIVATE);
                    String encrypted = encryptVaultRecord(prefs, BETA_PRESET_KEY, rawEnvelope);
                    if (!commitVaultRecord(prefs, BETA_PRESET_KEY, encrypted)) {
                        throw new IOException("安全存储写入未提交");
                    }
                    // Mandatory readback + decrypt byte-for-byte comparison
                    String persisted = prefs.getString(BETA_PRESET_KEY, null);
                    if (persisted == null) {
                        throw new IOException("安全存储回读为空");
                    }
                    String readBack = decryptVaultRecord(BETA_PRESET_KEY, persisted);
                    if (!rawEnvelope.equals(readBack)) {
                        throw new SecurityException("安全存储回读比对不一致");
                    }
                    return;
                } catch (SecurityException secEx) {
                    throw secEx;
                } catch (Exception ex) {
                    throw new SecurityException("无法使用设备安全存储保留内置内测线路，已阻止本次更新以避免线路丢失。");
                }
            }

            if (hasPreservedBetaPreset()) {
                try {
                    SharedPreferences prefs = getSharedPreferences(BETA_PRESET_PREFS, MODE_PRIVATE);
                    String persisted = prefs.getString(BETA_PRESET_KEY, null);
                    String readBack = decryptVaultRecord(BETA_PRESET_KEY, persisted);
                    if (!isValidPresetEnvelopeJson(readBack)) {
                        throw new SecurityException("已保留线路格式异常");
                    }
                } catch (Exception ex) {
                    throw new SecurityException("已保留的内测线路读取校验失败，已阻止本次更新。如需继续，请先在设置中清除保留线路。");
                }
            }
        }
    }

    private String getInstalledAppVersionName() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            if (info != null && info.versionName != null) {
                String normalized = info.versionName.trim().replace('+', '.');
                if (VERSION_PATTERN.matcher(normalized).matches()) {
                    return normalized;
                }
            }
        } catch (Exception ignored) {
            // fall through
        }
        return "0.0.0";
    }

    private static String utcNowIso() {
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
        fmt.setTimeZone(TimeZone.getTimeZone("UTC"));
        return fmt.format(new Date());
    }

    private String buildUpdateStateJson(
        String status,
        VerifiedAndroidRelease release,
        long bytesReceived,
        long totalBytes,
        int percent,
        String errorMessage,
        String checkedAt
    ) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("supported", true);
            obj.put("platform", "android");
            obj.put("currentVersion", getInstalledAppVersionName());
            obj.put("canSelfUpdate", true);
            obj.put("disabledReason", JSONObject.NULL);
            obj.put("betaPresetMode", getBetaPresetMode());
            obj.put("status", status);
            if (release != null) {
                JSONObject avail = new JSONObject();
                avail.put("version", release.version);
                avail.put("tag", release.tag);
                avail.put("notes", release.notes);
                avail.put("mode", release.hasApkAsset() ? "self_update" : "open_release");
                avail.put("strategy", "full");
                avail.put("downloadSize", release.hasApkAsset() ? release.apkSize : JSONObject.NULL);
                avail.put("fullSize", release.hasApkAsset() ? release.apkSize : JSONObject.NULL);
                avail.put("fileName", release.hasApkAsset() ? release.apkFile : JSONObject.NULL);
                obj.put("available", avail);
            } else {
                obj.put("available", JSONObject.NULL);
            }
            if (totalBytes > 0) {
                JSONObject prog = new JSONObject();
                prog.put("bytesReceived", Math.max(0L, bytesReceived));
                prog.put("totalBytes", totalBytes);
                prog.put("percent", Math.max(0, Math.min(100, percent)));
                obj.put("progress", prog);
            } else {
                obj.put("progress", JSONObject.NULL);
            }
            obj.put("error", errorMessage != null ? errorMessage : JSONObject.NULL);
            obj.put("checkedAt", checkedAt != null ? checkedAt : JSONObject.NULL);
            return obj.toString();
        } catch (Exception ex) {
            return "{\"supported\":true,\"platform\":\"android\",\"status\":\"error\",\"error\":\"更新状态序列化失败\"}";
        }
    }

    private void publishUpdateState(
        String status,
        VerifiedAndroidRelease release,
        long bytesReceived,
        long totalBytes,
        int percent,
        String errorMessage,
        String checkedAt
    ) {
        String stateJson = buildUpdateStateJson(
            status,
            release,
            bytesReceived,
            totalBytes,
            percent,
            errorMessage,
            checkedAt
        );
        cachedUpdateStateJson = stateJson;
        if (getBridge() == null || getBridge().getWebView() == null || isDestroyed()) return;
        WebView webView = getBridge().getWebView();
        String origin = JSONObject.quote(APP_ORIGIN.toString());
        String safeStateJson = stateJson
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029");
        String js = "(function(){if(window===window.top && window.location.origin===" + origin
            + " && window.__xueluoOnAndroidUpdateState){window.__xueluoOnAndroidUpdateState("
            + safeStateJson + ");}})()";
        webView.post(() -> {
            if (!isDestroyed()) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private static byte[] decodeStrictStandardBase64(String value) {
        if (value == null || value.isEmpty() || (value.length() % 4) != 0
            || !STRICT_BASE64_PATTERN.matcher(value).matches()) {
            throw new IllegalArgumentException("更新数据不是标准 Base64 编码");
        }
        byte[] decoded = Base64.decode(value, Base64.NO_WRAP);
        String reencoded = Base64.encodeToString(decoded, Base64.NO_WRAP);
        if (!value.equals(reencoded)) {
            throw new IllegalArgumentException("更新数据 Base64 填充位异常");
        }
        return decoded;
    }

    private static int[] parseStrictVersion(String raw) {
        if (raw == null || !VERSION_PATTERN.matcher(raw).matches()) {
            throw new IllegalArgumentException("版本号格式无效");
        }
        String[] segs = raw.split("\\.");
        int[] out = new int[] { 0, 0, 0, 0 };
        for (int i = 0; i < segs.length; i++) {
            long val = Long.parseLong(segs[i]);
            if (val < 0 || val > 999_999L) throw new IllegalArgumentException("版本号数值超出范围");
            out[i] = (int) val;
        }
        return out;
    }

    private static int compareStrictVersions(String a, String b) {
        int[] va = parseStrictVersion(a);
        int[] vb = parseStrictVersion(b);
        for (int i = 0; i < 4; i++) {
            if (va[i] != vb[i]) return va[i] > vb[i] ? 1 : -1;
        }
        return 0;
    }

    private static boolean verifyRsaSha256(byte[] payloadBytes, byte[] signatureBytes) throws Exception {
        byte[] pubDer = Base64.decode(UPDATE_PUBLIC_KEY_B64, Base64.NO_WRAP);
        PublicKey publicKey = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(pubDer));
        java.security.Signature verifier = java.security.Signature.getInstance("SHA256withRSA");
        verifier.initVerify(publicKey);
        verifier.update(payloadBytes);
        return verifier.verify(signatureBytes);
    }

    private static HttpsURLConnection openStrictHttps(String initialUrl, int connectTimeoutMs, int readTimeoutMs)
        throws IOException {
        URL current = new URL(initialUrl);
        if (!"https".equalsIgnoreCase(current.getProtocol())) {
            throw new IOException("仅允许使用 HTTPS 协议获取更新");
        }
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            HttpURLConnection rawConn = (HttpURLConnection) current.openConnection();
            if (!(rawConn instanceof HttpsURLConnection)) {
                rawConn.disconnect();
                throw new IOException("拒绝非 HTTPS 更新连接");
            }
            HttpsURLConnection conn = (HttpsURLConnection) rawConn;
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", "Xueluo-Android-Updater/1");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IOException("更新服务器返回了无效重定向");
                }
                if (hop == MAX_REDIRECTS) {
                    throw new IOException("更新请求重定向次数过多");
                }
                URL next = new URL(current, location);
                if (!"https".equalsIgnoreCase(next.getProtocol())) {
                    throw new IOException("拒绝非 HTTPS 的更新下载跳转");
                }
                current = next;
                continue;
            }
            return conn;
        }
        throw new IOException("更新请求重定向次数过多");
    }

    private static String bytesToLowerHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >> 4) & 0xF, 16));
            sb.append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }

    @SuppressWarnings("deprecation")
    private Set<String> extractSigningCertDigests(PackageInfo info) throws Exception {
        Set<String> digests = new HashSet<>();
        if (info == null) return digests;
        android.content.pm.Signature[] signers = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
            signers = info.signingInfo.hasMultipleSigners()
                ? info.signingInfo.getApkContentsSigners()
                : info.signingInfo.getSigningCertificateHistory();
        } else {
            signers = info.signatures;
        }
        if (signers == null) return digests;
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        for (android.content.pm.Signature s : signers) {
            if (s != null) {
                digests.add(bytesToLowerHex(sha.digest(s.toByteArray())));
            }
        }
        return digests;
    }

    @SuppressWarnings("deprecation")
    private void verifyApkArchiveMatchesInstalledApp(File apkFile) throws Exception {
        PackageManager pm = getPackageManager();
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? PackageManager.GET_SIGNING_CERTIFICATES
            : PackageManager.GET_SIGNATURES;
        PackageInfo archiveInfo = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), flags);
        if (archiveInfo == null) {
            throw new SecurityException("下载的 APK 安装包解析失败，已自动丢弃。");
        }
        if (!getPackageName().equals(archiveInfo.packageName)) {
            throw new SecurityException("安装包应用标识不匹配，已自动拒绝安装。");
        }
        PackageInfo installedInfo = pm.getPackageInfo(getPackageName(), flags);
        Set<String> installedCerts = extractSigningCertDigests(installedInfo);
        Set<String> archiveCerts = extractSigningCertDigests(archiveInfo);
        if (installedCerts.isEmpty() || archiveCerts.isEmpty()) {
            throw new SecurityException("无法校验 APK 签名证书，已拒绝安装。");
        }
        boolean matched = false;
        for (String cert : archiveCerts) {
            if (installedCerts.contains(cert)) {
                matched = true;
                break;
            }
        }
        if (!matched) {
            boolean isDebug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            if (isDebug) {
                throw new SecurityException("当前为测试签名版本，无法直接覆盖正式版，请前往官方发布页手动下载安装。");
            }
            throw new SecurityException("APK 签名证书校验不一致，已自动拒绝安装。");
        }
    }

    private void runAndroidUpdateCheck() {
        if (updateDownloadRunning.get() || !updateCheckRunning.compareAndSet(false, true)) {
            return;
        }
        publishUpdateState("checking", verifiedRelease, 0, 0, 0, null, null);
        updateExecutor.execute(() -> {
            HttpsURLConnection conn = null;
            try {
                conn = openStrictHttps(UPDATE_MANIFEST_URL, 8000, 10000);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new IOException("更新清单获取失败（HTTP " + status + "）");
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int total = 0;
                try (InputStream in = conn.getInputStream()) {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_MANIFEST_BYTES * 2) {
                            throw new IOException("更新清单体积超出限制");
                        }
                        out.write(buf, 0, n);
                    }
                }
                String envelopeText = new String(out.toByteArray(), StandardCharsets.UTF_8);
                JSONObject outer = new JSONObject(envelopeText);
                String payloadB64 = outer.optString("payload", "");
                String signatureB64 = outer.optString("signature", "");
                byte[] payloadBytes = decodeStrictStandardBase64(payloadB64);
                byte[] signatureBytes = decodeStrictStandardBase64(signatureB64);
                if (payloadBytes.length == 0 || payloadBytes.length > MAX_MANIFEST_BYTES) {
                    throw new SecurityException("更新清单载荷大小异常");
                }
                if (signatureBytes.length < 128 || signatureBytes.length > 1024) {
                    throw new SecurityException("更新清单签名长度异常");
                }
                if (!verifyRsaSha256(payloadBytes, signatureBytes)) {
                    throw new SecurityException("更新清单数字签名校验失败");
                }

                String payloadJsonText = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(payloadBytes))
                    .toString();
                JSONObject payload = new JSONObject(payloadJsonText);

                if (payload.optInt("schema", -1) != 1) {
                    throw new IllegalArgumentException("不支持的更新清单版本");
                }
                if (!"stable".equals(payload.optString("channel", ""))) {
                    throw new IllegalArgumentException("不支持的更新通道");
                }
                String version = payload.optString("version", "");
                parseStrictVersion(version);
                String tag = payload.optString("tag", "");
                if (!TAG_PATTERN.matcher(tag).matches() || tag.contains("..")) {
                    throw new IllegalArgumentException("更新清单发布标签无效");
                }
                String notes = payload.optString("notes", "");
                if (notes.trim().isEmpty() || notes.length() > MAX_NOTES_LENGTH) {
                    throw new IllegalArgumentException("更新公告无效");
                }
                JSONObject assets = payload.optJSONObject("assets");
                if (assets == null) {
                    throw new IllegalArgumentException("更新清单缺少安装包列表");
                }

                String apkFile = null;
                long apkSize = 0L;
                String apkSha256 = null;
                if (assets.has("android") && !assets.isNull("android")) {
                    JSONObject androidAsset = assets.getJSONObject("android");
                    String f = androidAsset.optString("file", "");
                    long sz = androidAsset.optLong("size", -1L);
                    String sha = androidAsset.optString("sha256", "");
                    if (!APK_FILE_PATTERN.matcher(f).matches() || f.contains("..")) {
                        throw new IllegalArgumentException("Android 安装包文件名不合法");
                    }
                    if (sz <= 0L || sz > MAX_ASSET_BYTES) {
                        throw new IllegalArgumentException("Android 安装包大小不合法");
                    }
                    if (!SHA256_HEX_PATTERN.matcher(sha).matches()) {
                        throw new IllegalArgumentException("Android 安装包校验值不合法");
                    }
                    apkFile = f;
                    apkSize = sz;
                    apkSha256 = sha;
                }

                String currentVersion = getInstalledAppVersionName();
                String checkedAt = utcNowIso();
                if (compareStrictVersions(version, currentVersion) <= 0) {
                    synchronized (updateLock) {
                        verifiedRelease = null;
                        verifiedApkFile = null;
                    }
                    publishUpdateState("up_to_date", null, 0, 0, 0, null, checkedAt);
                    return;
                }

                VerifiedAndroidRelease next = new VerifiedAndroidRelease(
                    version,
                    tag,
                    notes,
                    apkFile,
                    apkSize,
                    apkSha256
                );
                synchronized (updateLock) {
                    if (verifiedRelease == null || !version.equals(verifiedRelease.version)) {
                        verifiedApkFile = null;
                    }
                    verifiedRelease = next;
                }
                publishUpdateState("available", next, 0, 0, 0, null, checkedAt);
            } catch (Exception ex) {
                String msg = ex.getMessage();
                if (msg == null || msg.isEmpty() || ex instanceof IOException) {
                    if (msg == null || !msg.contains("HTTPS") && !msg.contains("HTTP") && !msg.contains("重定向") && !msg.contains("体积")) {
                        msg = "无法连接更新服务，请检查网络后重试";
                    }
                }
                publishUpdateState("error", verifiedRelease, 0, 0, 0, msg, null);
            } finally {
                if (conn != null) conn.disconnect();
                updateCheckRunning.set(false);
            }
        });
    }

    private void runAndroidUpdateDownloadAndInstall() {
        final VerifiedAndroidRelease release;
        synchronized (updateLock) {
            release = verifiedRelease;
        }
        if (release == null || !release.hasApkAsset()) {
            publishUpdateState("error", release, 0, 0, 0, "当前版本暂无 Android 应用内安装包，请前往官方发布页下载。", null);
            return;
        }
        if (!updateDownloadRunning.compareAndSet(false, true)) {
            return;
        }
        updateDownloadCanceled.set(false);

        updateExecutor.execute(() -> {
            HttpsURLConnection conn = null;
            File updatesDir = new File(getCacheDir(), "updates");
            File tempApk = null;
            try {
                // Persist & readback-verify bundled/preserved beta presets ONLY upon user-confirmed update.
                preserveBetaPresetForUpdate();

                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new IOException("无法创建本地更新缓存目录");
                }
                File[] stale = updatesDir.listFiles();
                if (stale != null) {
                    for (File f : stale) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }

                publishUpdateState("downloading", release, 0, release.apkSize, 0, null, null);
                String downloadUrl = UPDATE_RELEASES_BASE + "/download/" + release.tag + "/" + release.apkFile;
                conn = openStrictHttps(downloadUrl, 15000, 25000);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new IOException("安装包下载失败（HTTP " + status + "）");
                }

                tempApk = new File(updatesDir, "pending-" + UUID.randomUUID().toString() + ".apk");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long totalRead = 0L;
                long lastEmitMs = 0L;
                int lastPercent = -1;
                byte[] buf = new byte[32_768];

                try (InputStream in = conn.getInputStream();
                     FileOutputStream fos = new FileOutputStream(tempApk)) {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (updateDownloadCanceled.get()) {
                            throw new InterruptedException("已取消下载");
                        }
                        if (totalRead + n > release.apkSize) {
                            throw new SecurityException("下载文件体积超过签名清单声明的大小");
                        }
                        fos.write(buf, 0, n);
                        digest.update(buf, 0, n);
                        totalRead += n;
                        int pct = (int) Math.min(100L, (totalRead * 100L) / release.apkSize);
                        long now = System.currentTimeMillis();
                        if (pct != lastPercent && (now - lastEmitMs >= 140L || pct == 100)) {
                            lastEmitMs = now;
                            lastPercent = pct;
                            publishUpdateState("downloading", release, totalRead, release.apkSize, pct, null, null);
                        }
                    }
                    fos.getFD().sync();
                }

                publishUpdateState("verifying", release, totalRead, release.apkSize, 100, null, null);
                if (totalRead != release.apkSize) {
                    throw new IOException("下载文件不完整，请重试");
                }
                String actualSha = bytesToLowerHex(digest.digest());
                if (!release.apkSha256.equals(actualSha)) {
                    throw new SecurityException("安装包 SHA-256 完整性校验失败，已自动丢弃");
                }
                verifyApkArchiveMatchesInstalledApp(tempApk);

                File finalApk = new File(updatesDir, release.apkFile);
                if (finalApk.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalApk.delete();
                }
                if (!tempApk.renameTo(finalApk)) {
                    throw new IOException("无法保存已校验的安装包");
                }
                tempApk = null;
                verifiedApkFile = finalApk;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
                    publishUpdateState(
                        "permission_required",
                        release,
                        release.apkSize,
                        release.apkSize,
                        100,
                        "请先在系统设置中允许「雪落无声」安装未知来源应用，授权后将自动打开安装界面。",
                        null
                    );
                    return;
                }

                promptSystemApkInstall(finalApk);
            } catch (InterruptedException canceled) {
                if (tempApk != null) {
                    //noinspection ResultOfMethodCallIgnored
                    tempApk.delete();
                }
                publishUpdateState("available", release, 0, 0, 0, null, null);
            } catch (Exception ex) {
                if (tempApk != null) {
                    //noinspection ResultOfMethodCallIgnored
                    tempApk.delete();
                }
                String msg = ex.getMessage();
                if (msg == null || msg.isEmpty()) {
                    msg = "更新包下载或校验失败，请稍后重试";
                }
                publishUpdateState("error", release, 0, 0, 0, msg, null);
            } finally {
                if (conn != null) conn.disconnect();
                updateDownloadRunning.set(false);
            }
        });
    }

    private void promptSystemApkInstall(File apkFile) {
        final VerifiedAndroidRelease release = verifiedRelease;
        try {
            // Final verification that beta presets are durably preserved before launching system installer.
            preserveBetaPresetForUpdate();
        } catch (Exception ex) {
            String msg = ex.getMessage() != null
                ? ex.getMessage()
                : "无法安全保留内置内测线路，已阻止本次安装以避免线路丢失。";
            publishUpdateState("error", release, 0, 0, 0, msg, null);
            return;
        }
        runOnUiThread(() -> {
            try {
                Uri contentUri = FileProvider.getUriForFile(
                    MainActivity.this,
                    getPackageName() + ".fileprovider",
                    apkFile
                );
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                publishUpdateState(
                    "ready_to_apply",
                    release,
                    apkFile.length(),
                    apkFile.length(),
                    100,
                    null,
                    null
                );
                startActivity(intent);
            } catch (Exception ex) {
                publishUpdateState(
                    "error",
                    release,
                    0,
                    0,
                    0,
                    "无法拉起系统安装确认界面，请重试或前往官方发布页手动安装。",
                    null
                );
            }
        });
    }

    private void openAndroidInstallPermissionPage() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            File apk = verifiedApkFile;
            if (apk != null && apk.exists()) {
                promptSystemApkInstall(apk);
            }
            return;
        }
        runOnUiThread(() -> {
            try {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())
                );
                installPermissionLauncher.launch(intent);
            } catch (Exception ex) {
                publishUpdateState(
                    "error",
                    verifiedRelease,
                    0,
                    0,
                    0,
                    "无法打开系统安装权限设置，请在系统设置中手动允许「雪落无声」安装应用。",
                    null
                );
            }
        });
    }

    private void openOfficialReleaseInBrowser() {
        VerifiedAndroidRelease release = verifiedRelease;
        String url = (release != null && TAG_PATTERN.matcher(release.tag).matches() && !release.tag.contains(".."))
            ? (UPDATE_RELEASES_BASE + "/tag/" + release.tag)
            : (UPDATE_RELEASES_BASE + "/latest");
        runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (Exception ignored) {
                // ignore if no browser available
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

    private String encryptVaultRecord(SharedPreferences prefs, String key, String value) throws Exception {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            Key publicKey = rsaVaultEntry(!hasVaultRecords(prefs, "r1.")).getCertificate().getPublicKey();
            return WrappedRecord.encrypt(publicKey, key, value);
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        // AndroidKeyStore generates a fresh IV on each encryption.
        cipher.init(Cipher.ENCRYPT_MODE, DeviceAes.key(!hasVaultRecords(prefs, "1.")));
        cipher.updateAAD(key.getBytes(StandardCharsets.UTF_8));
        byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        return "1." + Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
            + "." + Base64.encodeToString(ciphertext, Base64.NO_WRAP);
    }

    private String decryptVaultRecord(String key, String record) throws Exception {
        if (record == null) throw new KeyStoreException("Missing vault record");
        String[] parts = record.split("\\.", -1);
        if (parts.length == 4 && "r1".equals(parts[0])) {
            return WrappedRecord.decrypt(rsaVaultEntry(false).getPrivateKey(), key, parts);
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

    private boolean hasVaultRecords(SharedPreferences prefs, String prefix) {
        for (Object value : prefs.getAll().values()) {
            if (value instanceof String && ((String) value).startsWith(prefix)) return true;
        }
        return false;
    }

    @SuppressWarnings("deprecation") // API 22 exposes RSA through KeyPairGeneratorSpec.
    private KeyStore.PrivateKeyEntry rsaVaultEntry(boolean allowCreate) throws Exception {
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

    private boolean commitVaultRecord(SharedPreferences prefs, String key, String record) {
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
            return encryptVaultRecord(prefs, key, value);
        }

        private String decryptRecord(String key, String record) throws Exception {
            return decryptVaultRecord(key, record);
        }

        private boolean commitRecord(SharedPreferences prefs, String key, String record) {
            return commitVaultRecord(prefs, key, record);
        }

        @JavascriptInterface
        public String getPreservedBetaPreset(String token) {
            if (!isVaultSupported() || !vaultToken.equals(token)) return "{\"ok\":false}";
            synchronized (BETA_PRESET_LOCK) {
                try {
                    SharedPreferences prefs = getSharedPreferences(BETA_PRESET_PREFS, MODE_PRIVATE);
                    String record = prefs.getString(BETA_PRESET_KEY, null);
                    JSONObject out = new JSONObject();
                    out.put("ok", true);
                    out.put("hasBundled", hasBundledBetaPreset());
                    if (record == null) {
                        out.put("envelope", JSONObject.NULL);
                        return out.toString();
                    }
                    String rawEnvelope = decryptVaultRecord(BETA_PRESET_KEY, record);
                    if (!isValidPresetEnvelopeJson(rawEnvelope)) {
                        return "{\"ok\":false}";
                    }
                    out.put("envelope", rawEnvelope);
                    return out.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false}";
                }
            }
        }

        @JavascriptInterface
        public boolean clearPreservedBetaPreset(String token) {
            if (!isVaultSupported() || !vaultToken.equals(token)) return false;
            synchronized (BETA_PRESET_LOCK) {
                try {
                    SharedPreferences prefs = getSharedPreferences(BETA_PRESET_PREFS, MODE_PRIVATE);
                    boolean ok = commitVaultRecord(prefs, BETA_PRESET_KEY, null);
                    if (ok) {
                        cachedUpdateStateJson = null;
                    }
                    return ok;
                } catch (Exception ignored) {
                    return false;
                }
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

        @JavascriptInterface
        public String getUpdateState() {
            if (cachedUpdateStateJson != null) {
                return cachedUpdateStateJson;
            }
            return buildUpdateStateJson("idle", verifiedRelease, 0, 0, 0, null, null);
        }

        @JavascriptInterface
        public void checkForUpdate() {
            runAndroidUpdateCheck();
        }

        @JavascriptInterface
        public void startUpdateDownload() {
            runAndroidUpdateDownloadAndInstall();
        }

        @JavascriptInterface
        public void cancelUpdateDownload() {
            updateDownloadCanceled.set(true);
        }

        @JavascriptInterface
        public void installDownloadedUpdate() {
            File apk = verifiedApkFile;
            if (apk == null || !apk.exists()) {
                runAndroidUpdateDownloadAndInstall();
                return;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
                openAndroidInstallPermissionPage();
                return;
            }
            promptSystemApkInstall(apk);
        }

        @JavascriptInterface
        public void openInstallPermissionSettings() {
            openAndroidInstallPermissionPage();
        }

        @JavascriptInterface
        public void openOfficialRelease() {
            openOfficialReleaseInBrowser();
        }
    }
}
