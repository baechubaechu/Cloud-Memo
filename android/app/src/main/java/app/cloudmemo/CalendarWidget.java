package app.cloudmemo;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.widget.RemoteViews;

import java.time.LocalDate;
import java.time.LocalTime;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 홈 화면 위젯 「캘린더」: 한 달 달력. 칸마다 그날의 일정과 남은 할 일을 적고, 칸이 작으면 점으로만 알린다.
 * 날짜를 누르면 앱의 캘린더가 그날로 열린다. ‹ › 로 달을 넘기고, 넘긴 달은 날이 바뀌면 이번 달로 돌아온다.
 *
 * 「오늘」(TodayWidget)처럼 내용은 기기에 저장하지 않고 서버에서 읽는다. 달을 넘기면 날짜부터 그리고 내용은 읽는 대로 채운다.
 */
public class CalendarWidget extends AppWidgetProvider {
    private static final String REFRESH = "app.cloudmemo.calendar.REFRESH";
    private static final String PREVIOUS = "app.cloudmemo.calendar.PREVIOUS";
    private static final String NEXT = "app.cloudmemo.calendar.NEXT";
    private static final String THIS = "app.cloudmemo.calendar.THIS";

    private static final String PREFS = "calendar_widget";
    /** 넘겨 둔 달과 넘긴 날: "2027-03 2027-01-01". */
    private static final String KEY_MONTH = "month";
    /** 지금 홈 화면에 그려져 있는 것이 어느 달, 어느 날의 것인지. 내용은 적지 않는다. */
    private static final String KEY_DRAWN = "drawn";

    // 칸에 글을 적기 시작하는 너비와, 날짜와 한 줄의 높이 (dp, layout/calendar*.xml 과 같다).
    private static final int TEXT_WIDTH = 38;
    private static final int TOP_HEIGHT = 44 + 18 + 6;
    private static final int NUMBER_HEIGHT = 22;
    private static final int LINE_HEIGHT = 14;
    private static final int TODO_COLOR = 0xFFD97706;
    private static final int RETRY_MINUTES = 10;

    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();
    /** 그리라고 한 횟수. 달을 연달아 넘기면 마지막 달만 읽는다. */
    private static final AtomicInteger ASKED = new AtomicInteger();

    /** 읽은 달들. 앱이 떠 있는 동안 메모리에만 있다. WORK 스레드에서만 쓴다. */
    private static final Map<YearMonth, CalendarMonth> SEEN = new LinkedHashMap<>();
    private static String seenToken;

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        later(context);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        later(context);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = String.valueOf(intent.getAction());
        switch (action) {
            case PREVIOUS -> show(context, month(context).minusMonths(1));
            case NEXT -> show(context, month(context).plusMonths(1));
            case THIS -> show(context, YearMonth.now());
            case REFRESH -> { }
            default -> {
                super.onReceive(context, intent);
                return;
            }
        }
        later(context);
    }

    private void later(Context context) {
        int turn = ASKED.incrementAndGet();
        TodayWidget.finishing(goAsync(), WORK, () -> draw(context, turn));
    }

    static void refresh(Context context) {
        Context app = context.getApplicationContext();
        if (ids(app).length == 0) return;
        int turn = ASKED.incrementAndGet();
        WORK.execute(() -> draw(app, turn));
    }

    private static int[] ids(Context context) {
        return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, CalendarWidget.class));
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static YearMonth month(Context context) {
        String[] kept = prefs(context).getString(KEY_MONTH, "").split(" ");
        LocalDate today = LocalDate.now();
        return kept.length == 2 && kept[1].equals(today.toString()) ? YearMonth.parse(kept[0]) : YearMonth.from(today);
    }

    private static void show(Context context, YearMonth month) {
        prefs(context).edit().putString(KEY_MONTH, month + " " + LocalDate.now()).apply();
    }

    private static void draw(Context context, int turn) {
        int[] ids = ids(context);
        if (ids.length == 0 || turn != ASKED.get()) return;
        YearMonth month = month(context);
        LocalDate today = LocalDate.now();
        // 위젯을 더 올렸거나 앱이 바뀌었거나 폰을 껐다 켰으면 그려 둔 것을 믿지 않는다.
        String key = month + " " + today + " " + Arrays.toString(ids) + " " + BuildConfig.VERSION_CODE
                + " " + Settings.Global.getInt(context.getContentResolver(), Settings.Global.BOOT_COUNT, 0);
        String token = Session.token(context);
        if (!Objects.equals(token, seenToken)) SEEN.clear();
        seenToken = token;

        CalendarMonth known = SEEN.get(month);
        boolean drawn = key.equals(prefs(context).getString(KEY_DRAWN, null));
        if (!drawn && Session.address(context) != null && token != null) {
            paint(context, ids, month, today, known != null ? known : new CalendarMonth(), "");
            remember(context, key);
            drawn = true;
        }

        CalendarMonth found = CalendarMonth.load(context, month, known);
        if (BuildConfig.DEBUG) android.util.Log.i("CloudMemo", "calendar draw: " + month + " " + found.state);
        if (found.state == WidgetData.State.EXPIRED) Session.setToken(context, null);
        boolean offline = found.state == WidgetData.State.OFFLINE;
        if (found.state == WidgetData.State.READY) {
            SEEN.remove(month);
            SEEN.put(month, found);
            if (SEEN.size() > 6) SEEN.remove(SEEN.keySet().iterator().next());
        } else if (!offline) SEEN.clear();
        wakeAgain(context, offline);
        if (turn != ASKED.get()) return; // 읽는 사이 달을 넘겼다. 뒤에 온 것이 그린다.

        if (offline && known == null && drawn) {
            // 읽어 둔 것이 없다 (앱이 꺼졌다 켜진 뒤). 홈 화면에 남아 있는 칸은 건드리지 않고 머리줄만 바꾼다.
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.calendar);
            header(context, views, month, today, "연결 안 됨");
            AppWidgetManager.getInstance(context).partiallyUpdateAppWidget(ids, views);
            return;
        }
        String status = offline ? "연결 안 됨"
                : found.state != WidgetData.State.READY ? ""
                : found.eventsMissing ? "일정을 못 읽음"
                : LocalTime.now().format(DateTimeFormatter.ofPattern("H:mm"));
        paint(context, ids, month, today, offline && known != null ? known : found, status);
        remember(context, key);
    }

    private static void remember(Context context, String key) {
        prefs(context).edit().putString(KEY_DRAWN, key).apply();
    }

    private static void paint(Context context, int[] ids, YearMonth month, LocalDate today, CalendarMonth data, String status) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (int id : ids) manager.updateAppWidget(id, build(context, month, today, data, manager.getAppWidgetOptions(id), status));
    }

    private static void header(Context context, RemoteViews views, YearMonth month, LocalDate today, String status) {
        boolean away = !month.equals(YearMonth.from(today));
        views.setTextViewText(R.id.calendar_month, month.getYear() + "년 " + month.getMonthValue() + "월");
        views.setTextViewText(R.id.calendar_status, status);
        views.setViewVisibility(R.id.calendar_this, away ? View.VISIBLE : View.GONE);
        views.setOnClickPendingIntent(R.id.calendar_open, TodayWidget.open(context, "day/" + (away ? month.atDay(1) : today)));
        views.setOnClickPendingIntent(R.id.calendar_this, ask(context, THIS));
        views.setOnClickPendingIntent(R.id.calendar_previous, ask(context, PREVIOUS));
        views.setOnClickPendingIntent(R.id.calendar_next, ask(context, NEXT));
        views.setOnClickPendingIntent(R.id.calendar_refresh, ask(context, REFRESH));
    }

    private static PendingIntent ask(Context context, String action) {
        return PendingIntent.getBroadcast(context, 0, new Intent(context, CalendarWidget.class).setAction(action),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static RemoteViews build(Context context, YearMonth month, LocalDate today, CalendarMonth data, Bundle options, String status) {
        String name = context.getPackageName();
        RemoteViews views = new RemoteViews(name, R.layout.calendar);
        header(context, views, month, today, status);
        views.removeAllViews(R.id.calendar_weeks);

        String message = switch (data.state) {
            case NO_ADDRESS, NO_LOGIN -> "앱을 열어 로그인하면 일정과 할 일이 보입니다.";
            case EXPIRED -> "로그인이 풀렸습니다. 앱을 열어 다시 로그인해 주세요.";
            default -> null;
        };
        views.setViewVisibility(R.id.calendar_weekdays, message == null ? View.VISIBLE : View.GONE);
        if (message != null) {
            RemoteViews row = new RemoteViews(name, R.layout.widget_note);
            row.setTextViewText(R.id.widget_note, message);
            row.setOnClickPendingIntent(R.id.widget_note, TodayWidget.open(context, "app"));
            views.addView(R.id.calendar_weeks, row);
            return views;
        }

        List<LocalDate> days = CalendarMonth.grid(month);
        int room = room(options, days.size() / 7);
        RemoteViews week = null;
        for (int i = 0; i < days.size(); i++) {
            if (i % 7 == 0) week = new RemoteViews(name, R.layout.calendar_week);
            LocalDate day = days.get(i);
            week.addView(R.id.calendar_week, cell(context, day, month.equals(YearMonth.from(day)), day.equals(today), data, room));
            if (i % 7 == 6) views.addView(R.id.calendar_weeks, week);
        }
        return views;
    }

    /** 칸에 적을 수 있는 줄 수. 0 이면 점만 찍는다. 세로 화면의 크기는 가장 좁은 너비와 가장 높은 높이다. */
    private static int room(Bundle options, int weeks) {
        int width = options == null ? 0 : options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        int height = options == null ? 0 : options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        if (width <= 0) width = 320;
        if (height <= 0) height = 400;
        int lines = ((height - TOP_HEIGHT) / weeks - NUMBER_HEIGHT) / LINE_HEIGHT;
        return (width - 12) / 7 >= TEXT_WIDTH && lines >= 2 ? lines : 0;
    }

    private static RemoteViews cell(Context context, LocalDate day, boolean inMonth, boolean isToday, CalendarMonth data, int room) {
        String name = context.getPackageName();
        RemoteViews cell = new RemoteViews(name, inMonth ? R.layout.calendar_day : R.layout.calendar_day_out);
        int number = isToday ? R.id.calendar_today : switch (day.getDayOfWeek()) {
            case SUNDAY -> R.id.calendar_sunday;
            case SATURDAY -> R.id.calendar_saturday;
            default -> R.id.calendar_plain;
        };
        cell.setViewVisibility(number, View.VISIBLE);
        cell.setTextViewText(number, String.valueOf(day.getDayOfMonth()));
        cell.setOnClickPendingIntent(R.id.calendar_day, TodayWidget.open(context, "day/" + day));

        List<CalendarMonth.Line> events = data.events.getOrDefault(day, List.of());
        List<CalendarMonth.Line> todos = data.todos.getOrDefault(day, List.of());
        cell.setContentDescription(R.id.calendar_day, day.getMonthValue() + "월 " + day.getDayOfMonth() + "일" + (isToday ? ", 오늘" : "")
                + (events.isEmpty() ? "" : ", 일정 " + events.size() + "개") + (todos.isEmpty() ? "" : ", 남은 할 일 " + todos.size() + "개"));

        if (room == 0) {
            cell.setViewVisibility(R.id.calendar_dots, View.VISIBLE);
            List<Integer> dots = new ArrayList<>();
            if (!todos.isEmpty()) dots.add(TODO_COLOR);
            for (int i = 0; i < Math.min(2, events.size()); i++) dots.add(events.get(i).color);
            for (int color : dots) {
                RemoteViews dot = new RemoteViews(name, R.layout.calendar_dot);
                dot.setInt(R.id.calendar_dot, "setColorFilter", color);
                cell.addView(R.id.calendar_dots, dot);
            }
            return cell;
        }

        int all = events.size() + todos.size();
        int shown = all <= room ? all : room - 1;
        for (int i = 0; i < shown; i++) {
            boolean event = i < events.size();
            CalendarMonth.Line line = event ? events.get(i) : todos.get(i - events.size());
            RemoteViews row = new RemoteViews(name, event ? R.layout.calendar_event : R.layout.calendar_todo);
            row.setTextViewText(R.id.calendar_text, line.text);
            if (event) row.setInt(R.id.calendar_bar, "setBackgroundColor", line.color);
            cell.addView(R.id.calendar_lines, row);
        }
        if (all > shown) {
            RemoteViews more = new RemoteViews(name, R.layout.calendar_more);
            more.setTextViewText(R.id.calendar_more, "+" + (all - shown));
            cell.addView(R.id.calendar_lines, more);
        }
        return cell;
    }

    /** 날이 바뀌면 다시 그린다. 연결이 없었으면 그 전에 다시 해 본다. 자는 폰을 깨우지는 않는다. */
    private static void wakeAgain(Context context, boolean offline) {
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        if (alarms == null) return;
        long at = LocalDate.now().plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli() + 20_000;
        if (offline) at = Math.min(at, System.currentTimeMillis() + RETRY_MINUTES * 60_000L);
        alarms.set(AlarmManager.RTC, at, PendingIntent.getBroadcast(context, 1,
                new Intent(context, CalendarWidget.class).setAction(REFRESH), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
    }
}
