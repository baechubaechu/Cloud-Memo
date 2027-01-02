package app.cloudmemo;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 화면이 앱에 부탁하는 것. 화면이 넘기는 파일을 「내려받기」 폴더에 적는다. 화면에서는 window.cloudMemoAndroid (web/src/lib/saveFile.ts).
 * 앱 안의 화면은 blob 주소를 내려받지 못해서, 화면이 내용을 조각으로 나눠 직접 넘긴다. 화면의 밝기도 여기로 온다 (theme.ts).
 */
final class Downloads {
    private static final int MAX_OPEN = 4;

    private final MainActivity activity;
    private final Map<String, Open> open = new HashMap<>();
    private volatile boolean trusted;
    private int next;

    private static final class Open {
        Uri uri;
        OutputStream out;
        String name;
    }

    Downloads(MainActivity activity) {
        this.activity = activity;
    }

    /** 지금 창에 뜬 것이 메모 앱일 때만 파일을 받는다. */
    void setTrusted(boolean value) {
        trusted = value;
    }

    @JavascriptInterface
    public void setTheme(String theme) {
        activity.runOnUiThread(() -> activity.showTheme("dark".equals(theme)));
    }

    /** 화면이 녹음하거나 글로 바꾸는 중이다 (web/src/lib/keepAwake.ts). */
    @JavascriptInterface
    public void keepAwake(boolean on, boolean recording) {
        if (trusted || !on) activity.runOnUiThread(() -> activity.keepAwake(on, recording));
    }

    @JavascriptInterface
    public synchronized String saveBegin(String name, String type) {
        if (!trusted || open.size() >= MAX_OPEN) return "";
        String clean = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (clean.isEmpty() || clean.startsWith(".")) clean = "첨부 파일" + clean;
        try {
            ContentValues row = new ContentValues();
            row.put(MediaStore.MediaColumns.DISPLAY_NAME, clean);
            if (type != null && type.matches("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) row.put(MediaStore.MediaColumns.MIME_TYPE, type);
            row.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            row.put(MediaStore.MediaColumns.IS_PENDING, 1);
            ContentResolver files = activity.getContentResolver();
            Open entry = new Open();
            entry.uri = files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, row);
            if (entry.uri == null) return "";
            entry.out = files.openOutputStream(entry.uri);
            if (entry.out == null) {
                files.delete(entry.uri, null, null);
                return "";
            }
            entry.name = clean;
            String id = "f" + (++next);
            open.put(id, entry);
            return id;
        } catch (Exception e) {
            return "";
        }
    }

    @JavascriptInterface
    public synchronized boolean saveChunk(String id, String base64) {
        Open entry = open.get(id);
        if (entry == null || base64 == null) return false;
        try {
            entry.out.write(Base64.decode(base64, Base64.DEFAULT));
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean saveEnd(String id, boolean ok) {
        Open entry = open.remove(id);
        if (entry == null) return false;
        ContentResolver files = activity.getContentResolver();
        boolean saved = ok;
        try {
            entry.out.close();
        } catch (Exception e) {
            saved = false;
        }
        try {
            if (saved) {
                ContentValues row = new ContentValues();
                row.put(MediaStore.MediaColumns.IS_PENDING, 0);
                files.update(entry.uri, row, null, null);
            } else {
                files.delete(entry.uri, null, null);
            }
        } catch (Exception e) {
            saved = false;
        }
        String message = saved ? "내려받기 폴더에 저장했습니다: " + entry.name : "파일을 저장하지 못했습니다.";
        activity.runOnUiThread(() -> Toast.makeText(activity, message, Toast.LENGTH_LONG).show());
        return saved;
    }
}
