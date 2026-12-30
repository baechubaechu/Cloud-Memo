package app.cloudmemo;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 위젯이 보여 줄 오늘의 할 일과 일정을 서버에서 읽고, 할 일의 체크를 바꾼다.
 * 서버의 /api/calendar 를 쓴다 (바탕화면 위젯과 같다). 잠근 폴더의 노트는 서버가 주지 않는다.
 */
final class WidgetData {
    enum State { READY, NO_ADDRESS, NO_LOGIN, EXPIRED, OFFLINE }

    static final class Todo {
        /** 적힌 노트. 오늘 할 일이 다른 날의 노트에 적혀 있을 수 있다. */
        String note;
        int line;
        /** 줄에 적힌 글. 줄을 고칠 때 견준다. */
        String text;
        /** 보일 글. 날짜 표시를 빼고 링크는 이름만 남긴 것. */
        String label;
        /** 남은 날 같은 것. 없으면 "". */
        String badge = "";
        boolean late;
        /** 지난 마감 0, 오늘 1, 나머지 2. */
        int rank = 2;
        boolean checked;
    }

    static final class Event {
        String time;
        String title;
    }

    State state = State.READY;
    /** false 면 아직 "오늘 노트" 템플릿을 정하지 않았다. */
    boolean configured;
    /** 오늘 노트. 아직 없으면 null. */
    String noteId;
    final List<Todo> todos = new ArrayList<>();
    final List<Event> events = new ArrayList<>();

    static final class Refused extends IOException {
        final int status;

        Refused(int status) {
            super("HTTP " + status);
            this.status = status;
        }
    }

    static String today() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    static WidgetData load(Context context) {
        WidgetData data = new WidgetData();
        String address = Session.address(context);
        String token = Session.token(context);
        if (address == null) data.state = State.NO_ADDRESS;
        else if (token == null) data.state = State.NO_LOGIN;
        if (data.state != State.READY) return data;
        String day = today();
        try {
            JSONObject days = new JSONObject(call(address, token, "GET", "/api/calendar/days?start=" + day + "&end=" + day, null));
            data.configured = days.optBoolean("configured");
            JSONArray due = days.optJSONArray("due");
            JSONArray list = days.optJSONArray("days");
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject entry = list.getJSONObject(i);
                if (!day.equals(entry.optString("date"))) continue;
                data.noteId = entry.getJSONObject("note").getString("id");
                JSONArray todos = entry.optJSONArray("todos");
                for (int j = 0; todos != null && j < todos.length(); j++) {
                    JSONObject item = todos.getJSONObject(j);
                    JSONObject when = item.optJSONObject("when");
                    // 오늘 노트에 적었어도 나중에 할 일은 그날 보인다.
                    if (!item.optBoolean("checked") && when != null && !when.isNull("start") && when.getString("start").compareTo(day) > 0) continue;
                    data.todos.add(todo(item, data.noteId, day));
                }
            }
            for (int i = 0; due != null && i < due.length(); i++) {
                JSONObject item = due.getJSONObject(i);
                if (day.equals(item.optString("date")) && !item.optBoolean("upcoming")) data.todos.add(todo(item, item.getString("note_id"), day));
            }
            data.todos.sort((a, b) -> Integer.compare(a.rank, b.rank)); // 같은 무리에서는 적힌 순서
        } catch (Refused e) {
            data.state = e.status == 401 ? State.EXPIRED : State.OFFLINE;
            return data;
        } catch (Exception e) {
            data.state = State.OFFLINE;
            return data;
        }
        // 일정은 구글에 다녀오느라 늦거나 실패할 수 있다. 할 일은 그와 상관없이 보여 준다.
        try {
            String zone = URLEncoder.encode(TimeZone.getDefault().getID(), "UTF-8");
            JSONObject found = new JSONObject(call(address, token, "GET", "/api/calendar/events?start=" + day + "&end=" + day + "&tz=" + zone, null));
            JSONArray list = found.optJSONArray("events");
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject item = list.getJSONObject(i);
                Event event = new Event();
                event.title = item.optString("title");
                event.time = item.optBoolean("all_day") ? "종일" : clock(item.optString("start"), day);
                data.events.add(event);
            }
        } catch (Exception e) {
            // 일정 없이 보여 준다.
        }
        return data;
    }

    private static Todo todo(JSONObject item, String note, String day) throws org.json.JSONException {
        Todo todo = new Todo();
        todo.note = note;
        todo.line = item.getInt("line_index");
        todo.text = item.getString("text");
        todo.label = item.optString("plain", todo.text);
        todo.checked = item.optBoolean("checked");
        JSONObject badge = item.optJSONObject("badge");
        if (badge != null) {
            todo.badge = badge.optString("text");
            todo.late = "late".equals(badge.optString("tone"));
        }
        JSONObject when = item.optJSONObject("when");
        String kind = when == null ? "" : when.optString("kind");
        String date = "on".equals(kind) ? when.optString("start") : "until".equals(kind) ? when.optString("end") : null;
        if (date != null) todo.rank = date.compareTo(day) < 0 ? 0 : date.equals(day) ? 1 : 2;
        return todo;
    }

    /** "2026-12-29T10:00:00+09:00" 에서 "10:00". 오늘 시작한 일정이 아니면 "계속". */
    private static String clock(String start, String day) {
        Matcher match = Pattern.compile("^(\\d{4}-\\d{2}-\\d{2})T(\\d{2}:\\d{2})").matcher(start);
        if (!match.find()) return "";
        return match.group(1).equals(day) ? match.group(2) : "계속";
    }

    /**
     * 오늘 노트의 그 줄에서 체크를 뒤집어 저장한다. 그 사이 노트가 바뀌어 다른 줄이 되었으면 아무것도 하지 않는다.
     * 앱이나 다른 기기에서 같은 노트를 쓰고 있어도 서버가 합친다.
     */
    static void toggle(Context context, String noteId, int line, String text) throws Exception {
        change(context, noteId, content -> toggled(content, line, text));
    }

    /** 끝낸 것으로 한다. 이미 끝냈거나 그 할 일이 없어졌으면 그대로 둔다. */
    static void check(Context context, String noteId, int line, String text) throws Exception {
        change(context, noteId, content -> checked(content, line, text));
    }

    private static void change(Context context, String noteId, java.util.function.UnaryOperator<String> edit) throws Exception {
        String address = Session.address(context);
        String token = Session.token(context);
        if (address == null || token == null || !noteId.matches("[0-9a-fA-F-]{36}")) return;
        JSONObject note = new JSONObject(call(address, token, "GET", "/api/notes/" + noteId, null));
        String content = note.getString("content");
        String changed = edit.apply(content);
        if (changed == null) return;
        JSONObject body = new JSONObject();
        body.put("content", changed);
        body.put("base_revision", note.getInt("revision"));
        body.put("base_title", note.getString("title"));
        body.put("base_content", content);
        call(address, token, "PATCH", "/api/notes/" + noteId, body.toString());
    }

    // DOTALL: 윈도우에서 온 노트는 줄 끝에 \r 이 남아 있다. 그것까지 그대로 둔다.
    private static final Pattern BOX = Pattern.compile("^(\\s*[-*]\\s+\\[)([ xX])(\\](?:\\s+(.*))?)$", Pattern.DOTALL);
    private static final Pattern BULLET = Pattern.compile("^([-*]\\s+)(.*)$", Pattern.DOTALL);

    /** 체크를 뒤집은 본문. 그 줄이 그 할 일이 아니면 null. 규칙은 web/src/components/memo/todoLines.ts 와 같다. */
    static String toggled(String content, int line, String text) {
        String[] lines = content.split("\n", -1);
        if (line < 0 || line >= lines.length || text == null || text.isEmpty()) return null;
        Matcher box = BOX.matcher(lines[line]);
        if (box.matches()) {
            String found = box.group(4) == null ? "" : box.group(4).trim();
            if (!found.equals(text)) return null;
            lines[line] = box.group(1) + (box.group(2).equals(" ") ? "x" : " ") + box.group(3);
        } else {
            Matcher bullet = BULLET.matcher(lines[line]);
            if (!bullet.matches() || !bullet.group(2).trim().equals(text)) return null;
            lines[line] = bullet.group(1) + "[x] " + bullet.group(2);
        }
        return String.join("\n", lines);
    }

    /** 그 할 일을 체크한 본문. 알림은 한참 뒤에 누를 수 있어, 줄이 밀렸으면 같은 글의 안 끝낸 줄을 찾는다. */
    static String checked(String content, int line, String text) {
        String[] lines = content.split("\n", -1);
        for (int i = -1; i < lines.length; i++) {
            int at = i < 0 ? line : i;
            String changed = toggled(content, at, text);
            if (changed == null) continue;
            Matcher box = BOX.matcher(lines[at]);
            if (box.matches() && !box.group(2).equals(" ")) {
                if (i < 0) return null; // 이미 끝냈다
                continue;
            }
            if (i < 0 || box.matches()) return changed;
        }
        return null;
    }

    /** 로그인한 서버를 부른다. 로그인하지 않았으면 401 로 거절된 것과 같다. */
    static String call(Context context, String method, String path, String json) throws IOException {
        String address = Session.address(context);
        String token = Session.token(context);
        if (address == null || token == null) throw new Refused(401);
        return call(address, token, method, path, json);
    }

    private static String call(String address, String token, String method, String path, String json) throws IOException {
        HttpURLConnection call = (HttpURLConnection) new URL(address + path).openConnection();
        try {
            call.setConnectTimeout(6000);
            call.setReadTimeout(10000);
            call.setInstanceFollowRedirects(false);
            call.setRequestMethod(method);
            call.setRequestProperty("Authorization", "Bearer " + token);
            call.setRequestProperty("Accept", "application/json");
            if (json != null) {
                call.setDoOutput(true);
                call.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = call.getOutputStream()) {
                    out.write(json.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = call.getResponseCode();
            if (status < 200 || status >= 300) throw new Refused(status);
            try (InputStream in = call.getInputStream()) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                for (int read; (read = in.read(chunk)) > 0; ) {
                    bytes.write(chunk, 0, read);
                    if (bytes.size() > 4_000_000) throw new IOException("too large");
                }
                return bytes.toString("UTF-8");
            }
        } finally {
            call.disconnect();
        }
    }
}
