package app.cloudmemo;

import android.content.Context;
import android.graphics.Color;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.net.URLEncoder;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

/** 달력 위젯이 보여 줄 한 달: 날짜마다의 일정과 남은 할 일. 어느 날의 할 일인지는 web 의 todosOf (todoWhen.ts) 와 같다. */
final class CalendarMonth {
    static final class Line {
        final String text;
        final int color;

        Line(String text, int color) {
            this.text = text;
            this.color = color;
        }
    }

    WidgetData.State state = WidgetData.State.READY;
    /** 일정을 다 읽지 못했다 (구글이 답하지 않는 등). */
    boolean eventsMissing;
    Map<LocalDate, List<Line>> events = new HashMap<>();
    final Map<LocalDate, List<Line>> todos = new HashMap<>();

    /** 그 달이 들어가는 주들. 일요일부터이고 앞뒤 달의 날도 있다. */
    static List<LocalDate> grid(YearMonth month) {
        LocalDate first = month.atDay(1);
        LocalDate day = first.minusDays(first.getDayOfWeek().getValue() % 7);
        List<LocalDate> days = new ArrayList<>();
        while (day.isBefore(month.plusMonths(1).atDay(1)) || days.size() % 7 != 0) {
            days.add(day);
            day = day.plusDays(1);
        }
        return days;
    }

    /** known: 이 달을 전에 읽은 것. 일정만 못 읽었을 때 그 일정을 그대로 쓴다. */
    static CalendarMonth load(Context context, YearMonth month, CalendarMonth known) {
        CalendarMonth data = new CalendarMonth();
        if (Session.address(context) == null) data.state = WidgetData.State.NO_ADDRESS;
        else if (Session.token(context) == null) data.state = WidgetData.State.NO_LOGIN;
        if (data.state != WidgetData.State.READY) return data;
        List<LocalDate> days = grid(month);
        LocalDate start = days.get(0);
        LocalDate end = days.get(days.size() - 1);
        String range = "?start=" + start + "&end=" + end;
        try {
            data.readTodos(new JSONObject(WidgetData.call(context, "GET", "/api/calendar/days" + range, null)));
        } catch (WidgetData.Refused e) {
            data.state = e.status == 401 ? WidgetData.State.EXPIRED : WidgetData.State.OFFLINE;
            return data;
        } catch (Exception e) {
            data.state = WidgetData.State.OFFLINE;
            return data;
        }
        // 일정은 구글에 다녀오느라 늦거나 실패할 수 있다. 할 일은 그와 상관없이 보여 준다.
        try {
            String zone = URLEncoder.encode(TimeZone.getDefault().getID(), "UTF-8");
            data.readEvents(new JSONObject(WidgetData.call(context, "GET", "/api/calendar/events" + range + "&tz=" + zone, null)), start, end);
        } catch (Exception e) {
            data.eventsMissing = true;
        }
        if (data.eventsMissing && data.events.isEmpty() && known != null) data.events = known.events;
        return data;
    }

    private void readTodos(JSONObject found) throws JSONException {
        JSONArray list = found.optJSONArray("days");
        for (int i = 0; list != null && i < list.length(); i++) {
            JSONObject entry = list.getJSONObject(i);
            String day = entry.getString("date");
            JSONArray items = entry.optJSONArray("todos");
            for (int j = 0; items != null && j < items.length(); j++) {
                JSONObject item = items.getJSONObject(j);
                JSONObject when = item.optJSONObject("when");
                // 그날 노트에 적었어도 나중에 할 일은 그날 보인다.
                if (when != null && !when.isNull("start") && when.getString("start").compareTo(day) > 0) continue;
                addTodo(day, item);
            }
        }
        JSONArray due = found.optJSONArray("due");
        for (int i = 0; due != null && i < due.length(); i++) addTodo(due.getJSONObject(i).getString("date"), due.getJSONObject(i));
    }

    private void addTodo(String day, JSONObject item) {
        if (item.optBoolean("checked")) return;
        add(todos, LocalDate.parse(day), new Line(item.optString("plain", item.optString("text")), 0));
    }

    private void readEvents(JSONObject found, LocalDate start, LocalDate end) throws JSONException {
        JSONArray errors = found.optJSONArray("errors");
        eventsMissing = errors != null && errors.length() > 0;
        JSONArray list = found.optJSONArray("events");
        for (int i = 0; list != null && i < list.length(); i++) {
            JSONObject item = list.getJSONObject(i);
            Line line = new Line(item.optString("title"), color(item.optString("color")));
            LocalDate day = LocalDate.parse(item.getString("first_day"));
            LocalDate last = LocalDate.parse(item.getString("last_day"));
            if (day.isBefore(start)) day = start;
            if (last.isAfter(end)) last = end;
            for (; !day.isAfter(last); day = day.plusDays(1)) add(events, day, line);
        }
    }

    private static void add(Map<LocalDate, List<Line>> days, LocalDate day, Line line) {
        days.computeIfAbsent(day, any -> new ArrayList<>()).add(line);
    }

    private static int color(String text) {
        try {
            return Color.parseColor(text);
        } catch (IllegalArgumentException e) {
            return Color.GRAY;
        }
    }
}
