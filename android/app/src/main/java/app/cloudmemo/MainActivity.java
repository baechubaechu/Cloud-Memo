package app.cloudmemo;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.net.HttpURLConnection;
import java.net.URL;

/**
 * 서버의 메모 앱(/memo)을 보여 주는 창 하나. 노트 기능과 오프라인 동작은 모두 그 화면에 있고(docs/SYNC.md),
 * 여기서는 화면이 혼자 못 하는 것만 한다: 파일 고르기, 마이크 허락, 내려받기, 바깥 링크, 뒤로 가기.
 */
public class MainActivity extends Activity {
    private static final String PREFS = "app";
    private static final String KEY_DARK = "dark";
    private static final int REQUEST_FILES = 1;
    private static final int REQUEST_MICROPHONE = 2;

    private FrameLayout root;
    private WebView web;
    private View problem;
    /** 메모 앱 주소. 끝에 "/" 가 없다. 아직 정하지 않았으면 null. */
    private String address;
    private boolean loadFailed;
    /** 마지막으로 연 주소의 뒷부분 (linkOf). 열지 못했으면 그대로 다시 연다. */
    private String link = "";
    private static final long REOPEN_FIRST = 1500;
    private static final long REOPEN_EVERY = 10_000;
    private boolean resumed;
    private final Runnable reopen = () -> start(link);
    private ValueCallback<Uri[]> filePicker;
    private PermissionRequest microphoneRequest;
    private Downloads downloads;
    private boolean backAsked;
    private Updater updater;
    private boolean recording;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setFitsSystemWindows(true);
        setContentView(root);
        paint();
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

        updater = new Updater(this);
        address = Session.address(this);
        if (address == null) askAddress(null);
        else {
            Session.keepAddress(this, address);
            start(linkOf(getIntent()));
        }
    }

    /** 앱 아이콘의 바로 가기나 홈 화면 위젯이 연 것이면 화면에 넘길 주소 뒷부분, 아니면 "". */
    static String linkOf(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data == null || !"cloudmemo".equals(data.getScheme())) return "";
        String where = data.getSchemeSpecificPart();
        if ("today".equals(where)) return "?today=1";
        if ("new".equals(where)) return "?new=1";
        if (where != null && where.matches("note/[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")) return "?note=" + where.substring(5);
        if (where != null && where.matches("day/\\d{4}-\\d{2}-\\d{2}")) return "?day=" + where.substring(4);
        return "";
    }

    /** 화면이 가진 로그인 표를 위젯도 쓸 수 있게 받아 둔다. 로그아웃했으면 지운다. */
    private void rememberLogin() {
        if (web == null || problem != null || !ours(Uri.parse(String.valueOf(web.getUrl())))) return;
        // 메모 화면이 아닌 것(열지 못했다는 화면 등)이 떠 있으면 "?" 가 온다. 그때는 받아 둔 것을 그대로 둔다.
        String ask = "(function(){try{return location.origin===" + org.json.JSONObject.quote(address)
                + "?localStorage.getItem('cloud_memo_token'):'?'}catch(e){return '?'}})()";
        web.evaluateJavascript(ask, answer -> {
            if ("\"?\"".equals(answer)) return;
            Session.setToken(getApplicationContext(), Session.tokenFromPage(answer));
            TodayWidget.refresh(getApplicationContext());
            Reminders.schedule(getApplicationContext());
            Reminders.refresh(this, () -> {
                if (hasWindowFocus() && !isFinishing()) Reminders.askPermission(this);
            });
        });
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    /** 화면이 마지막으로 알려 준 밝기. 아직 없으면 폰의 설정. */
    private boolean dark() {
        boolean phone = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        return prefs().getBoolean(KEY_DARK, phone);
    }

    /** 화면이 밝거나 어둡게 바뀌었다. 다음에 켤 때도 처음부터 그 색으로 뜨게 기억한다. */
    void showTheme(boolean dark) {
        prefs().edit().putBoolean(KEY_DARK, dark).apply();
        paint();
    }

    /** 글로 바꾸는 동안은 화면을 켜 두고, 녹음하는 동안은 화면이 꺼져도 잇는다. */
    void keepAwake(boolean on, boolean record) {
        if (isFinishing() || isDestroyed()) return;
        boolean wanted = on && record;
        if (wanted && !recording) recording = RecordingService.start(this);
        else if (!wanted && recording) {
            recording = false;
            RecordingService.stop(this);
        }
        boolean screen = on && !recording;
        if (screen) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    /** 창 바탕과 위아래 표시줄을 화면과 같은 밝기로. */
    @SuppressWarnings("deprecation") // 새 방법(WindowInsetsController)은 Android 11 부터라 10 에서 쓸 수 없다.
    private void paint() {
        boolean dark = dark();
        int paper = getColor(dark ? R.color.paper_dark : R.color.paper);
        root.setBackgroundColor(paper);
        if (web != null) web.setBackgroundColor(paper);
        getWindow().setStatusBarColor(paper);
        getWindow().setNavigationBarColor(paper);
        int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        View decor = getWindow().getDecorView();
        int flags = decor.getSystemUiVisibility();
        decor.setSystemUiVisibility(dark ? flags & ~light : flags | light);
    }

    private void start(String link) {
        this.link = link;
        root.removeCallbacks(reopen);
        if (web == null) createWeb();
        loadFailed = false;
        web.loadUrl(address + "/memo" + link);
    }

    private void createWeb() {
        web = new WebView(this);
        paint();
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " CloudMemoAndroid/" + BuildConfig.VERSION_NAME);

        downloads = new Downloads(this);
        web.addJavascriptInterface(downloads, "cloudMemoAndroid");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chrome());
        web.requestFocus();
    }

    private boolean ours(Uri url) {
        return url != null && address != null && address.equals(Address.origin(url));
    }

    private void openOutside(Uri url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (RuntimeException e) {
            Toast.makeText(this, "이 링크를 열 앱이 없습니다.", Toast.LENGTH_SHORT).show();
        }
    }

    private class Pages extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!request.isForMainFrame() || ours(url)) return false;
            // 메모 앱이 아닌 주소는 이 창에 띄우지 않는다. 이 창에는 로그인과 노트가 있고, 구글은 앱 안의 화면에서
            // 로그인하는 것을 막는다.
            openOutside(url);
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
            downloads.setTrusted(ours(Uri.parse(url)));
            keepAwake(false, false); // 새로 연 화면은 아직 아무것도 하지 않는다
            // 연결이 없으면 첫 시도가 실패한 뒤 웹뷰가 받아 둔 화면을 스스로 다시 연다 (크롬 145). 새로 여는 것은 새로 판단한다.
            loadFailed = false;
            root.removeCallbacks(reopen);
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
            downloads.setTrusted(ours(Uri.parse(url)));
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            loadFailed = true;
            showProblem();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (loadFailed) return;
            // 서비스 워커가 맡은 주소는 열지 못해도 onReceivedError 가 오지 않는다. 뜬 것이 오류 쪽인지 직접 본다.
            view.evaluateJavascript("location.protocol", protocol -> {
                if (protocol != null && protocol.contains("chrome-error")) {
                    loadFailed = true;
                    showProblem();
                } else if (!loadFailed) {
                    hideProblem();
                    rememberLogin();
                }
            });
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // 화면을 그리던 프로세스가 죽으면(메모리 부족 등) 앱이 같이 죽지 않게 창을 새로 만든다.
            android.util.Log.w("CloudMemo", "render process gone, crashed=" + detail.didCrash());
            root.removeView(web);
            web.destroy();
            web = null;
            keepAwake(false, false);
            start("");
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (filePicker != null) filePicker.onReceiveValue(null);
            filePicker = callback;
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE);
            String[] types = Address.mimeTypes(params.getAcceptTypes());
            pick.setType(types.length == 1 ? types[0] : "*/*");
            if (types.length > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types);
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(pick, REQUEST_FILES);
            } catch (RuntimeException e) {
                filePicker = null;
                Toast.makeText(MainActivity.this, "파일을 고를 앱이 없습니다.", Toast.LENGTH_SHORT).show();
                return false;
            }
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean microphoneOnly = request.getResources().length == 1
                    && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(request.getResources()[0]);
            if (!microphoneOnly || !ours(request.getOrigin())) {
                request.deny();
                return;
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(request.getResources());
                return;
            }
            if (microphoneRequest != null) microphoneRequest.deny();
            microphoneRequest = request;
            requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, REQUEST_MICROPHONE);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (microphoneRequest == request) microphoneRequest = null;
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != REQUEST_FILES || filePicker == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            ClipData many = data.getClipData();
            if (many != null && many.getItemCount() > 0) {
                files = new Uri[many.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = many.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                files = new Uri[] {data.getData()};
            }
        }
        filePicker.onReceiveValue(files);
        filePicker = null;
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request != REQUEST_MICROPHONE || microphoneRequest == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) microphoneRequest.grant(microphoneRequest.getResources());
        else microphoneRequest.deny();
        microphoneRequest = null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String link = linkOf(intent);
        if (link.isEmpty() || web == null || address == null) return;
        if (problem != null) {
            start(link); // 떠 있는 것은 오류 쪽이라 노트를 옮겨 달라고 할 수 없다
            return;
        }
        // 떠 있는 화면을 새로 열지 않고 노트만 옮긴다 (web/src/components/memo/useAppLinks.ts).
        web.evaluateJavascript(
                "window.cloudMemoHost ? window.cloudMemoHost.open('" + link + "') : location.replace('/memo" + link + "')", null);
    }

    @Override
    public void onBackPressed() {
        if (web == null || problem != null || backAsked) {
            leave();
            return;
        }
        // 화면에 열린 창이나 서랍이 있으면 그것부터 닫는다. 화면이 답하지 않으면 그냥 나간다.
        backAsked = true;
        Runnable giveUp = this::leave;
        root.postDelayed(giveUp, 700);
        web.evaluateJavascript("!!(window.cloudMemoHost && window.cloudMemoHost.back && window.cloudMemoHost.back())", closed -> {
            if (!backAsked) return;
            root.removeCallbacks(giveUp);
            if ("true".equals(closed)) backAsked = false;
            else leave();
        });
    }

    private void leave() {
        backAsked = false;
        if (web != null && problem == null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        // 다른 앱으로 가면 언제든 꺼질 수 있으니 쓰던 글을 바로 저장시킨다.
        if (web != null) {
            web.evaluateJavascript("window.cloudMemoHost && window.cloudMemoHost.save()", null);
            // 위젯은 앱에서 나올 때 다시 읽는다. 방금 저장시킨 글이 서버에 닿을 틈을 준다.
            root.postDelayed(this::rememberLogin, 1500);
            if (!recording) web.onPause();
        }
        resumed = false;
        root.removeCallbacks(reopen);
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (web != null) web.onResume();
        if (problem != null) root.postDelayed(reopen, REOPEN_FIRST);
        updater.onResume(address);
    }

    @Override
    protected void onStop() {
        updater.onStop();
        super.onStop();
    }

    /** 지금 앱을 닫아도 잃을 것이 없는지: 파일을 고르거나 녹음하는 중이 아니고, 저장되지 않은 글도 없다. */
    void whenIdle(Runnable then) {
        if (filePicker != null || microphoneRequest != null) return;
        if (web == null || problem != null) {
            then.run();
            return;
        }
        web.evaluateJavascript("!!(window.cloudMemoHost && window.cloudMemoHost.busy && window.cloudMemoHost.busy())", busy -> {
            if ("false".equals(busy)) then.run();
        });
    }

    @Override
    protected void onDestroy() {
        updater.onDestroy();
        if (recording) RecordingService.stop(this);
        if (web != null) {
            root.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    // ── 열지 못했을 때 ──────────────────────────────────────────────────────────

    private void showProblem() {
        // 잠깐 안 된 것이면 스스로 열린다. 안내는 열릴 때까지 그대로 둔다.
        root.removeCallbacks(reopen);
        if (resumed) root.postDelayed(reopen, problem == null ? REOPEN_FIRST : REOPEN_EVERY);
        if (problem != null) return;
        if (web != null) web.setVisibility(View.INVISIBLE);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        int pad = dp(28);
        box.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("메모 앱을 열지 못했습니다");
        title.setTextSize(20);
        int text = getColor(dark() ? R.color.text_dark : R.color.ink);
        title.setTextColor(text);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView body = new TextView(this);
        body.setText("인터넷 연결을 확인해 주세요. 한 번 연 뒤에는 연결이 없어도 열립니다.\n\n" + address);
        body.setTextSize(15);
        body.setTextColor(text);
        body.setGravity(Gravity.CENTER);
        body.setPadding(0, dp(12), 0, dp(20));
        box.addView(body);

        Button retry = new Button(this);
        retry.setText("다시 열기");
        retry.setOnClickListener(v -> start(link));
        box.addView(retry, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Button change = new Button(this);
        change.setText("주소 바꾸기");
        change.setOnClickListener(v -> askAddress(null));
        box.addView(change, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        problem = box;
        root.addView(box, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void hideProblem() {
        root.removeCallbacks(reopen); // 열린 화면을 다시 열면 쓰던 글이 사라진다
        if (web != null) web.setVisibility(View.VISIBLE);
        if (problem == null) return;
        root.removeView(problem);
        problem = null;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    // ── 주소 ────────────────────────────────────────────────────────────────────

    private void askAddress(String error) {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("memo.example.org");
        input.setSingleLine(true);
        if (address != null) input.setText(address);
        FrameLayout frame = new FrameLayout(this);
        int pad = dp(20);
        frame.setPadding(pad, dp(8), pad, 0);
        frame.addView(input);

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("메모 앱 주소")
                .setMessage(error != null ? error : "메모 앱을 여는 주소를 적어 주세요. 한 번만 적으면 됩니다.")
                .setView(frame)
                .setCancelable(address != null)
                .setPositiveButton("연결", null)
                .create();
        if (address != null) dialog.setButton(AlertDialog.BUTTON_NEGATIVE, "취소", (d, w) -> { });
        dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String typed = Address.clean(input.getText().toString(), BuildConfig.DEBUG);
            if (typed == null) {
                input.setError("주소를 확인해 주세요.");
                return;
            }
            v.setEnabled(false);
            checkAddress(typed, ok -> {
                if (isFinishing() || isDestroyed()) return;
                if (!ok) {
                    v.setEnabled(true);
                    input.setError("이 주소에서 메모 앱을 찾지 못했습니다. 주소와 인터넷 연결을 확인해 주세요.");
                    return;
                }
                dialog.dismiss();
                useAddress(typed);
            });
        }));
        dialog.show();
    }

    private interface Answer {
        void done(boolean ok);
    }

    /** 그 주소에 메모 앱의 서버가 있는지 본다. */
    private void checkAddress(String typed, Answer answer) {
        new Thread(() -> {
            boolean ok = false;
            try {
                HttpURLConnection call = (HttpURLConnection) new URL(typed + "/api/health").openConnection();
                call.setConnectTimeout(8000);
                call.setReadTimeout(8000);
                call.setInstanceFollowRedirects(false);
                ok = call.getResponseCode() == 200;
                call.disconnect();
            } catch (Exception e) {
                ok = false;
            }
            boolean result = ok;
            runOnUiThread(() -> answer.done(result));
        }).start();
    }

    private void useAddress(String typed) {
        boolean changed = address != null && !address.equals(typed);
        address = typed;
        Session.setAddress(this, typed);
        if (changed && web != null) {
            // 다른 서버의 화면을 이어 쓰지 않게 창을 새로 만든다. 앞 주소의 로그인과 사본은 그 주소 몫으로 남는다.
            root.removeView(web);
            web.destroy();
            web = null;
        }
        hideProblem();
        start("");
    }
}
