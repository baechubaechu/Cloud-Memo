package app.cloudmemo;

import android.app.Activity;
import android.appwidget.AppWidgetHost;
import android.appwidget.AppWidgetHostView;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.TextView;

/**
 * 시험 빌드에만 있는 화면: 홈 화면 대신 위젯을 띄운다 (test/smoke.cjs). 런처에 위젯을 올리는 것은 자동으로 하기 어렵다.
 * 먼저 `adb shell appwidget grantbind --package app.cloudmemo.android --user 0` 로 허락해 둔다.
 */
public class WidgetHostActivity extends Activity {
    /**
     * 화면을 다시 띄워도 하나만 쓰고 듣기를 멈추지 않는다. 화면마다 따로 두면, 늦게 닫히는 앞 화면이
     * 듣기를 멈추면서 새 화면까지 위젯이 바뀐 것을 못 받는다.
     */
    private static AppWidgetHost host;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(70, 90, 120));
        setContentView(root);

        if (host == null) {
            host = new AppWidgetHost(getApplicationContext(), 7);
            host.startListening();
        }
        AppWidgetManager manager = AppWidgetManager.getInstance(this);
        boolean calendar = getIntent().getBooleanExtra("calendar", false);
        String kept = calendar ? "calendar" : "widget";
        int id = getPreferences(MODE_PRIVATE).getInt(kept, -1);
        if (id < 0 || manager.getAppWidgetInfo(id) == null) {
            id = host.allocateAppWidgetId();
            if (!manager.bindAppWidgetIdIfAllowed(id, new ComponentName(this, calendar ? CalendarWidget.class : TodayWidget.class))) {
                TextView refused = new TextView(this);
                refused.setText("widget bind refused");
                root.addView(refused);
                return;
            }
            getPreferences(MODE_PRIVATE).edit().putInt(kept, id).apply();
        }
        float density = getResources().getDisplayMetrics().density;
        int width = getIntent().getIntExtra("width", 340);
        int height = getIntent().getIntExtra("height", 230);
        AppWidgetHostView view = host.createView(this, id, manager.getAppWidgetInfo(id));
        Bundle options = new Bundle();
        options.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, width);
        options.putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, width);
        options.putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, height);
        options.putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, height);
        manager.updateAppWidgetOptions(id, options);
        root.addView(view, new FrameLayout.LayoutParams(Math.round(width * density), Math.round(height * density), Gravity.CENTER));
    }
}
