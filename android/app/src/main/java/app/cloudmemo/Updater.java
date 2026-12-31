package app.cloudmemo;

import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Properties;
import java.util.concurrent.TimeUnit;

/**
 * 서버의 /apps/android.txt 를 보고 새 버전을 받아 설치한다 (docs/APP_UPDATES.md).
 * Android 12 부터는 다른 앱으로 넘어간 사이에 묻지 않고 바꾼다. 그 전이거나 폰이 확인을 원하면 창으로 묻는다.
 * 같은 키로 서명한 파일이 아니면 폰이 설치를 거절한다.
 */
final class Updater {
    private static final String TAG = "CloudMemo";
    private static final String PREFS = "update";
    private static final String KEY_LAST_VERSION = "lastVersion";
    private static final String KEY_ASKED = "asked";
    /** 묻지 않고 설치하지 못한 버전. 이 버전은 창으로 묻는다. */
    static final String KEY_ASK_VERSION = "askVersion";
    private static final long CHECK_EVERY = BuildConfig.DEBUG ? 0 : TimeUnit.HOURS.toMillis(1);
    private static final long ASK_EVERY = TimeUnit.DAYS.toMillis(1);
    private static final int MAX_BYTES = 50_000_000;

    private final MainActivity activity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable installQuietly = this::installQuietly;
    private long checked;
    private boolean checking;
    private volatile boolean visible;
    private boolean installing;
    private String address;
    /** 받아서 확인한 새 버전. 없으면 null. */
    private File ready;
    private int readyVersion;
    private AlertDialog dialog;

    Updater(MainActivity activity) {
        this.activity = activity;
        SharedPreferences prefs = prefs(activity);
        int last = prefs.getInt(KEY_LAST_VERSION, 0);
        if (last == BuildConfig.VERSION_CODE) return;
        prefs.edit().clear().putInt(KEY_LAST_VERSION, BuildConfig.VERSION_CODE).apply();
        if (last != 0) Toast.makeText(activity, "새 버전으로 업데이트했습니다.", Toast.LENGTH_SHORT).show();
    }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    void onResume(String address) {
        this.address = address;
        visible = true;
        main.removeCallbacks(installQuietly);
        if (ready != null) offer();
        else check();
    }

    void onStop() {
        visible = false;
        // 나가며 저장시킨 글이 서버에 닿을 틈을 준다.
        if (ready != null && canInstallQuietly()) main.postDelayed(installQuietly, 3000);
    }

    void onDestroy() {
        main.removeCallbacks(installQuietly);
        if (dialog != null) dialog.dismiss();
    }

    private boolean allowed() {
        return activity.getPackageManager().canRequestPackageInstalls();
    }

    private boolean canInstallQuietly() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && allowed()
                && prefs(activity).getInt(KEY_ASK_VERSION, 0) != readyVersion;
    }

    // ── 받기 ────────────────────────────────────────────────────────────────────

    private void check() {
        long now = System.currentTimeMillis();
        if (address == null || checking || now - checked < CHECK_EVERY) return;
        checking = true;
        checked = now;
        String from = address;
        new Thread(() -> {
            File file = null;
            int version = 0;
            try {
                Properties latest = latest(from);
                version = Integer.parseInt(latest.getProperty("version", "0"));
                file = version > BuildConfig.VERSION_CODE ? download(from, version, latest.getProperty("sha256", "")) : null;
            } catch (Exception e) {
                Log.w(TAG, "update check: " + e); // 연결이 없거나 서버에 아직 파일이 없다. 다음에 다시 본다.
            }
            File found = file;
            int foundVersion = version;
            main.post(() -> {
                checking = false;
                if (found == null || activity.isDestroyed()) return;
                ready = found;
                readyVersion = foundVersion;
                if (visible) offer();
            });
        }).start();
    }

    private static Properties latest(String address) throws IOException {
        Properties values = new Properties();
        values.load(new java.io.StringReader(new String(read(address + "/apps/android.txt"), StandardCharsets.UTF_8)));
        return values;
    }

    private File download(String address, int version, String sha256) throws Exception {
        File folder = new File(activity.getCacheDir(), "update");
        Files.createDirectories(folder.toPath());
        File file = new File(folder, version + ".apk");
        if (file.exists() && sha256.equals(hash(Files.readAllBytes(file.toPath())))) return file;
        File[] old = folder.listFiles();
        if (old != null) for (File entry : old) entry.delete();
        byte[] bytes = read(address + "/apps/CloudMemo.apk");
        if (!sha256.equals(hash(bytes))) throw new IOException("the file does not match its description");
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        return file;
    }

    private static String hash(byte[] bytes) throws Exception {
        StringBuilder text = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) text.append(String.format("%02x", b));
        return text.toString();
    }

    private static byte[] read(String url) throws IOException {
        HttpURLConnection call = (HttpURLConnection) new URL(url).openConnection();
        try {
            call.setConnectTimeout(10_000);
            call.setReadTimeout(30_000);
            call.setInstanceFollowRedirects(false);
            call.setUseCaches(false);
            if (call.getResponseCode() != 200) throw new IOException(url + ": " + call.getResponseCode());
            try (InputStream in = call.getInputStream()) {
                ByteArrayOutputStream all = new ByteArrayOutputStream();
                byte[] part = new byte[16384];
                for (int n; (n = in.read(part)) > 0; ) {
                    all.write(part, 0, n);
                    if (all.size() > MAX_BYTES) throw new IOException(url + ": too big");
                }
                return all.toByteArray();
            }
        } finally {
            call.disconnect();
        }
    }

    // ── 설치 ────────────────────────────────────────────────────────────────────

    /** 묻지 않고는 설치할 수 없을 때만 묻는다. "나중에"를 누르면 하루 뒤에 다시. */
    private void offer() {
        if (canInstallQuietly() || (dialog != null && dialog.isShowing())) return;
        SharedPreferences prefs = prefs(activity);
        long now = System.currentTimeMillis();
        if (now - prefs.getLong(KEY_ASKED, 0) < ASK_EVERY) return;
        prefs.edit().putLong(KEY_ASKED, now).apply();
        AlertDialog.Builder box = new AlertDialog.Builder(activity).setTitle("새 버전이 있습니다")
                .setNegativeButton("나중에", null);
        if (!allowed()) {
            box.setMessage("앱이 스스로 업데이트하려면 허용이 한 번 필요합니다. 다음 화면에서 Cloud Memo 를 허용으로 바꾼 뒤 돌아와 주세요.")
                    .setPositiveButton("허용하러 가기", (d, w) -> {
                        prefs.edit().remove(KEY_ASKED).apply(); // 돌아오면 이어서 한다
                        try {
                            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + activity.getPackageName())));
                        } catch (RuntimeException e) {
                            Toast.makeText(activity, "폰 설정에서 '출처를 알 수 없는 앱 설치'를 열어 주세요.", Toast.LENGTH_LONG).show();
                        }
                    });
        } else {
            box.setMessage("설치하는 동안 앱이 닫힙니다. 끝나면 다시 열어 주세요. 노트와 로그인은 그대로 남습니다.")
                    .setPositiveButton("업데이트", (d, w) -> install(true));
        }
        dialog = box.show();
    }

    private void installQuietly() {
        if (visible || ready == null) return;
        activity.whenIdle(() -> {
            if (!visible) install(false);
        });
    }

    private void install(boolean asked) {
        if (installing) return;
        installing = true;
        File file = ready;
        int version = readyVersion;
        String from = address;
        Context app = activity.getApplicationContext();
        new Thread(() -> {
            try {
                // 묻지 않고 바꿀 때는 서버와 이어져 있을 때만 한다. 이어져 있지 않으면 방금 쓴 글이 서버에 못 갔을 수 있다.
                if (!asked) latest(from);
                if (!asked && visible) return; // 그 사이 돌아와서 쓰고 있다. 다음에 나갈 때 한다.
                commit(app, file, version, asked);
            } catch (Exception e) {
                Log.w(TAG, "update install: " + e);
                if (asked) main.post(() -> Toast.makeText(app, "업데이트하지 못했습니다. 나중에 다시 해 보겠습니다.", Toast.LENGTH_LONG).show());
            }
            main.post(() -> installing = false);
        }).start();
    }

    private static void commit(Context app, File file, int version, boolean asked) throws IOException {
        PackageInstaller installer = app.getPackageManager().getPackageInstaller();
        for (PackageInstaller.SessionInfo old : installer.getMySessions()) installer.abandonSession(old.getSessionId());
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(app.getPackageName());
        params.setSize(file.length());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        }
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(file); OutputStream out = session.openWrite("app", 0, file.length())) {
                byte[] part = new byte[16384];
                for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
                session.fsync(out);
            }
            Intent result = new Intent(app, UpdateResult.class).putExtra("asked", asked).putExtra("version", version);
            // 폰이 결과를 덧붙여 보내므로 바꿀 수 있는 것이어야 한다. 받는 곳은 이 앱의 UpdateResult 로 정해져 있다.
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(app, id, result, flags).getIntentSender());
        }
    }
}
