package app.cloudmemo;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Paint;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 홈 화면 위젯 「오늘」: 오늘의 일정과 오늘 노트의 할 일. 할 일은 여기서 바로 체크하고, 날짜를 누르면 오늘 노트가,
 * ＋ 를 누르면 새 노트가 앱에서 열린다. 아래의 「할 일 추가」는 앱을 열지 않고 한 줄을 적는다 (AddActivity).
 *
 * 내용은 기기에 저장하지 않고 그릴 때마다 서버에서 읽는다. 읽지 못하면 마지막으로 읽은 것을 그대로 두고 "연결 안 됨"이라고 적는다.
 * 읽는 때: 30분마다(today_widget.xml), 앱에서 나올 때, 새로 고침을 누를 때, 자정이 지났을 때.
 */
public class TodayWidget extends AppWidgetProvider {
    private static final String REFRESH = "app.cloudmemo.widget.REFRESH";
    private static final String TOGGLE = "app.cloudmemo.widget.TOGGLE";
    private static final String EXTRA_NOTE = "note";
    private static final String EXTRA_LINE = "line";
    private static final String EXTRA_TEXT = "text";

    /** 한 번에 하나씩 한다. 체크를 연달아 눌러도 순서대로 저장된다. */
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();

    /** 마지막으로 읽은 것과 그날. 앱이 떠 있는 동안 메모리에만 있다. WORK 스레드에서만 쓴다. */
    private static WidgetData last;
    private static String lastDay;

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        inBackground(() -> draw(context));
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        inBackground(() -> draw(context));
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (BuildConfig.DEBUG) android.util.Log.i("CloudMemo", "widget got " + action);
        if (REFRESH.equals(action)) {
            inBackground(() -> draw(context));
        } else if (TOGGLE.equals(action)) {
            String note = intent.getStringExtra(EXTRA_NOTE);
            int line = intent.getIntExtra(EXTRA_LINE, -1);
            String text = intent.getStringExtra(EXTRA_TEXT);
            inBackground(() -> {
                try {
                    if (note != null) WidgetData.toggle(context, note, line, text);
                } catch (Exception e) {
                    // 저장하지 못했다. 아래에서 다시 읽으면 체크가 그대로인 것이 보인다.
                }
                draw(context);
                CalendarWidget.refresh(context);
                Reminders.refresh(context, null); // 끝낸 것은 알리지 않게
            });
        } else {
            super.onReceive(context, intent);
        }
    }

    /**
     * 방송을 받은 동안에는 오래 걸리는 일을 할 수 없어, 끝날 때까지 살려 두라고 하고 다른 스레드에서 한다.
     * 그래도 10초 안에 끝났다고 알려야 안드로이드가 앱을 멈춘 것으로 보지 않는다. 서버가 느리면 8초에 먼저 알리고 일은 마저 한다.
     */
    private void inBackground(Runnable work) {
        finishing(goAsync(), WORK, work);
    }

    static void finishing(PendingResult result, ExecutorService worker, Runnable work) {
        AtomicBoolean told = new AtomicBoolean();
        Runnable tell = () -> {
            if (told.compareAndSet(false, true)) result.finish();
        };
        new Handler(Looper.getMainLooper()).postDelayed(tell, 8000);
        worker.execute(() -> {
            try {
                work.run();
            } finally {
                tell.run();
            }
        });
    }

    /** 앱 쪽에서 부른다 (로그인이 바뀌었을 때, 앱에서 나올 때). 캘린더 위젯도 같이 새로 읽는다. */
    static void refresh(Context context) {
        Context app = context.getApplicationContext();
        CalendarWidget.refresh(app);
        if (ids(app).length > 0) WORK.execute(() -> draw(app));
    }

    private static int[] ids(Context context) {
        return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, TodayWidget.class));
    }

    private static void draw(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = ids(context);
        if (ids.length == 0) return;
        WidgetData data = WidgetData.load(context);
        if (BuildConfig.DEBUG) android.util.Log.i("CloudMemo", "widget draw: " + data.state + " x" + ids.length);
        if (data.state == WidgetData.State.EXPIRED) Session.setToken(context, null);
        String day = WidgetData.today();
        boolean offline = data.state == WidgetData.State.OFFLINE;
        if (!offline) {
            last = data.state == WidgetData.State.READY ? data : null;
            lastDay = day;
        }
        // 연결이 없으면 오늘 마지막으로 읽은 것을 다시 그린다.
        WidgetData shown = offline && last != null && day.equals(lastDay) ? last : data;
        String status = offline ? "연결 안 됨" : data.state == WidgetData.State.READY ? new SimpleDateFormat("H:mm", Locale.KOREAN).format(new Date()) : "";
        for (int id : ids) {
            if (shown.state == WidgetData.State.OFFLINE) {
                // 읽어 둔 것이 없다 (앱이 꺼졌다 켜진 뒤). 홈 화면에 남아 있는 줄은 건드리지 않고 머리줄만 바꾼다.
                RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget);
                header(context, views, status);
                manager.partiallyUpdateAppWidget(id, views);
            } else {
                manager.updateAppWidget(id, build(context, shown, rowsFor(manager.getAppWidgetOptions(id)), status));
            }
        }
        atMidnight(context);
    }

    /** 위젯 높이에 들어가는 줄 수. */
    private static int rowsFor(Bundle options) {
        int height = options == null ? 0 : options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        if (height <= 0) height = 180;
        return Math.max(1, (height - 84) / 32);
    }

    private static void header(Context context, RemoteViews views, String status) {
        views.setTextViewText(R.id.widget_date, new SimpleDateFormat("M월 d일 EEEE", Locale.KOREAN).format(new Date()));
        views.setTextViewText(R.id.widget_status, status);
        views.setOnClickPendingIntent(R.id.widget_today, open(context, "today"));
        views.setOnClickPendingIntent(R.id.widget_new, open(context, "new"));
        views.setOnClickPendingIntent(R.id.widget_add, PendingIntent.getActivity(context, 0,
                new Intent(context, AddActivity.class).setAction(Intent.ACTION_VIEW).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        views.setOnClickPendingIntent(R.id.widget_refresh, PendingIntent.getBroadcast(context, 0,
                new Intent(context, TodayWidget.class).setAction(REFRESH), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
    }

    private static RemoteViews build(Context context, WidgetData data, int rows, String status) {
        String name = context.getPackageName();
        RemoteViews views = new RemoteViews(name, R.layout.widget);
        header(context, views, status);
        views.removeAllViews(R.id.widget_rows);

        String message = null;
        if (data.state == WidgetData.State.NO_ADDRESS || data.state == WidgetData.State.NO_LOGIN) message = "앱을 열어 로그인하면 오늘 할 일이 보입니다.";
        else if (data.state == WidgetData.State.EXPIRED) message = "로그인이 풀렸습니다. 앱을 열어 다시 로그인해 주세요.";
        if (message != null) {
            views.addView(R.id.widget_rows, note(context, message, open(context, "app")));
            return views;
        }

        // 일정은 많아도 줄의 절반까지만 쓴다. 남는 줄은 안 끝낸 할 일부터 채운다.
        List<WidgetData.Todo> todos = new ArrayList<>();
        for (WidgetData.Todo todo : data.todos) if (!todo.checked) todos.add(todo);
        for (WidgetData.Todo todo : data.todos) if (todo.checked) todos.add(todo);
        int eventRows = Math.min(data.events.size(), todos.isEmpty() ? rows : Math.max(1, rows / 2));
        for (int i = 0; i < eventRows; i++) {
            WidgetData.Event event = data.events.get(i);
            RemoteViews row = new RemoteViews(name, R.layout.widget_event);
            boolean last = i == eventRows - 1 && data.events.size() > eventRows;
            row.setTextViewText(R.id.widget_event_time, event.time);
            row.setTextViewText(R.id.widget_event_title, last ? event.title + "  외 " + (data.events.size() - eventRows) + "개" : event.title);
            row.setOnClickPendingIntent(R.id.widget_event, open(context, "app"));
            views.addView(R.id.widget_rows, row);
        }

        int left = rows - eventRows;
        if (todos.isEmpty()) {
            String empty = !data.configured ? "앱에서 오늘 노트 템플릿을 정하면 할 일이 보입니다."
                    : data.noteId == null ? "오늘 노트가 아직 없습니다. 눌러서 만드세요."
                    : "오늘 노트에 할 일이 없습니다.";
            if (left > 0 || data.events.isEmpty()) views.addView(R.id.widget_rows, note(context, empty, open(context, "today")));
            return views;
        }
        boolean more = todos.size() > left;
        int shown = more ? Math.max(0, left - 1) : todos.size();
        for (int i = 0; i < shown; i++) {
            WidgetData.Todo todo = todos.get(i);
            // 색은 배치 파일에 둔다. 폰의 밝고 어두운 테마가 바뀌면 홈 화면이 그 색을 다시 읽는다.
            RemoteViews row = new RemoteViews(name, todo.checked ? R.layout.widget_todo_done : R.layout.widget_todo);
            row.setImageViewResource(R.id.widget_todo_box, todo.checked ? R.drawable.widget_box_checked : R.drawable.widget_box);
            row.setContentDescription(R.id.widget_todo_box, (todo.checked ? "안 한 것으로: " : "한 것으로: ") + todo.label);
            row.setTextViewText(R.id.widget_todo_text, todo.label);
            if (!todo.checked && !todo.badge.isEmpty()) {
                int badge = todo.late ? R.id.widget_todo_late : R.id.widget_todo_badge;
                row.setTextViewText(badge, todo.badge);
                row.setViewVisibility(badge, View.VISIBLE);
            }
            row.setInt(R.id.widget_todo_text, "setPaintFlags", Paint.ANTI_ALIAS_FLAG | (todo.checked ? Paint.STRIKE_THRU_TEXT_FLAG : 0));
            Intent toggle = new Intent(context, TodayWidget.class).setAction(TOGGLE)
                    .setData(Uri.parse("cloudmemo:toggle/" + todo.note + "/" + todo.line))
                    .putExtra(EXTRA_NOTE, todo.note).putExtra(EXTRA_LINE, todo.line).putExtra(EXTRA_TEXT, todo.text);
            row.setOnClickPendingIntent(R.id.widget_todo_box,
                    PendingIntent.getBroadcast(context, 0, toggle, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
            row.setOnClickPendingIntent(R.id.widget_todo_text, open(context, "note/" + todo.note));
            views.addView(R.id.widget_rows, row);
        }
        if (more) {
            int open = 0;
            for (int i = shown; i < todos.size(); i++) if (!todos.get(i).checked) open++;
            int rest = todos.size() - shown;
            views.addView(R.id.widget_rows, note(context, open > 0 ? "할 일 " + open + "개 더" : "끝낸 일 " + rest + "개", open(context, "today")));
        }
        return views;
    }

    private static RemoteViews note(Context context, String text, PendingIntent click) {
        RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.widget_note);
        row.setTextViewText(R.id.widget_note, text);
        row.setOnClickPendingIntent(R.id.widget_note, click);
        return row;
    }

    /** 앱을 여는 누름. where: "today", "new", "note/<id>", "day/<날짜>", "app". MainActivity.linkOf 가 읽는다. */
    static PendingIntent open(Context context, String where) {
        Intent intent = new Intent(context, MainActivity.class).setAction(Intent.ACTION_VIEW)
                .setData(Uri.parse("cloudmemo:" + where)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 날이 바뀌면 다시 그린다. 정확한 시각이 아니어도 된다. */
    private static void atMidnight(Context context) {
        Calendar next = Calendar.getInstance();
        next.add(Calendar.DAY_OF_YEAR, 1);
        next.set(Calendar.HOUR_OF_DAY, 0);
        next.set(Calendar.MINUTE, 0);
        next.set(Calendar.SECOND, 20);
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        if (alarms == null) return;
        alarms.set(AlarmManager.RTC, next.getTimeInMillis(), PendingIntent.getBroadcast(context, 1,
                new Intent(context, TodayWidget.class).setAction(REFRESH), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
    }
}
