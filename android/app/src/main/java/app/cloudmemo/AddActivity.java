package app.cloudmemo;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * 한 줄 적기: 홈 화면 위에 뜨는 입력 칸 하나. 오늘 노트의 할 일이나, 노트 끝에 글 한 줄로 들어간다.
 * 홈 화면 위젯의 「할 일 추가」와 앱 아이콘을 길게 눌러 나오는 항목이 연다. 메모 화면은 띄우지 않는다.
 */
public class AddActivity extends Activity {
    private static final String KEY_DRAFT = "draft";

    private EditText input;
    private TextView problem;
    private Button todo;
    private Button line;
    private boolean sent;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.add);
        getWindow().setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        getWindow().setGravity(Gravity.BOTTOM);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        input = findViewById(R.id.add_text);
        problem = findViewById(R.id.add_problem);
        todo = findViewById(R.id.add_todo);
        line = findViewById(R.id.add_line);
        // 보내지 못하고 닫았던 글.
        if (state == null) input.setText(prefs().getString(KEY_DRAFT, ""));
        input.setSelection(input.length());
        input.requestFocus();
        input.setOnEditorActionListener((view, action, event) -> {
            if (action == EditorInfo.IME_ACTION_DONE || (event != null && event.getAction() == android.view.KeyEvent.ACTION_DOWN)) send("todo");
            return true;
        });
        todo.setOnClickListener(view -> send("todo"));
        line.setOnClickListener(view -> send("line"));
        if (Session.address(this) == null || Session.token(this) == null) explain("앱을 열어 로그인한 뒤에 쓸 수 있습니다.");
    }

    private SharedPreferences prefs() {
        return getSharedPreferences("add", Context.MODE_PRIVATE);
    }

    private void explain(String text) {
        problem.setText(text);
        problem.setVisibility(View.VISIBLE);
    }

    private void busy(boolean busy) {
        todo.setEnabled(!busy);
        line.setEnabled(!busy);
        input.setEnabled(!busy);
    }

    private void send(String kind) {
        String text = input.getText().toString().trim();
        if (text.isEmpty() || !todo.isEnabled()) return;
        busy(true);
        problem.setVisibility(View.GONE);
        Context app = getApplicationContext();
        new Thread(() -> {
            String failure = null;
            try {
                WidgetData.call(app, "POST", "/api/calendar/today", new JSONObject().put("text", text).put("kind", kind).toString());
            } catch (WidgetData.Refused e) {
                failure = e.status == 401 ? "로그인이 풀렸습니다. 앱을 열어 다시 로그인해 주세요."
                        : e.status == 409 ? "오늘 노트가 아직 없습니다. 앱을 한 번 열어 주세요."
                        : "적지 못했습니다. 잠시 뒤에 다시 해 주세요.";
            } catch (Exception e) {
                failure = "연결이 없어 적지 못했습니다. 글은 남겨 두었으니 나중에 다시 눌러 주세요.";
            }
            String told = failure;
            if (failure == null) {
                prefs().edit().remove(KEY_DRAFT).apply();
                TodayWidget.refresh(app);
            }
            runOnUiThread(() -> {
                if (told == null) added(kind);
                else if (!isDestroyed()) {
                    busy(false);
                    explain(told);
                }
            });
        }).start();
    }

    private void added(String kind) {
        Toast.makeText(getApplicationContext(), "todo".equals(kind) ? "오늘 할 일에 넣었습니다." : "오늘 노트에 적었습니다.", Toast.LENGTH_SHORT).show();
        input.setText("");
        sent = true;
        // 시각을 적었으면 알람을 걸고, 처음이면 알림을 허락해 달라고 묻는다.
        Reminders.refresh(this, () -> {
            if (isDestroyed() || isFinishing()) return;
            if (!hasWindowFocus() || !Reminders.askPermission(this)) finish();
        });
        findViewById(android.R.id.content).postDelayed(() -> {
            if (!asking()) finish();
        }, 2500); // 서버가 느려도 오래 붙들지 않는다
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (sent) finish(); // 허락을 묻는 사이 다른 앱으로 갔다
    }

    private boolean asking() {
        return !isFinishing() && !hasWindowFocus();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        finish();
    }

    @Override
    protected void onPause() {
        prefs().edit().putString(KEY_DRAFT, input.getText().toString().trim()).apply();
        super.onPause();
    }
}
