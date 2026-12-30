package app.cloudmemo;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONTokener;

/**
 * 주소와 로그인. 홈 화면 위젯은 화면(WebView) 없이 서버를 읽어야 해서, 화면이 갖고 있는 로그인 표를 앱이 한 벌 갖는다.
 * 화면과 같은 앱 전용 저장소에 있고 백업되지 않는다. 노트 내용은 여기 두지 않는다.
 */
final class Session {
    private static final String PREFS = "app";
    private static final String KEY_ADDRESS = "address";
    private static final String KEY_TOKEN = "token";

    private Session() { }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 메모 앱 주소. 끝에 "/" 가 없다. 아직 정하지 않았으면 null. */
    static String address(Context context) {
        return Address.clean(prefs(context).getString(KEY_ADDRESS, BuildConfig.DEFAULT_ADDRESS), BuildConfig.DEBUG);
    }

    /** 빌드할 때 넣은 주소로 열었으면 적어 둔다. 스스로 받는 새 버전 파일에는 주소가 없다 (Updater). */
    static void keepAddress(Context context, String address) {
        if (!prefs(context).contains(KEY_ADDRESS)) prefs(context).edit().putString(KEY_ADDRESS, address).apply();
    }

    static void setAddress(Context context, String address) {
        // 주소가 바뀌면 앞 주소의 로그인은 쓸 수 없다.
        prefs(context).edit().putString(KEY_ADDRESS, address).remove(KEY_TOKEN).apply();
    }

    /** 로그인 표. 로그인하지 않았으면 null. */
    static String token(Context context) {
        return prefs(context).getString(KEY_TOKEN, null);
    }

    /** 바뀌었으면 true. */
    static boolean setToken(Context context, String token) {
        String clean = token == null || token.isEmpty() ? null : token;
        String before = token(context);
        if (clean == null ? before == null : clean.equals(before)) return false;
        SharedPreferences.Editor edit = prefs(context).edit();
        if (clean == null) edit.remove(KEY_TOKEN);
        else edit.putString(KEY_TOKEN, clean);
        edit.apply();
        return true;
    }

    /** 화면에 물은 답(JSON 글자열 또는 null)에서 로그인 표를 꺼낸다. */
    static String tokenFromPage(String json) {
        if (json == null || json.equals("null")) return null;
        try {
            Object value = new JSONTokener(json).nextValue();
            return value instanceof String && ((String) value).matches("[A-Za-z0-9._~+/=-]{20,4096}") ? (String) value : null;
        } catch (Exception e) {
            return null;
        }
    }
}
