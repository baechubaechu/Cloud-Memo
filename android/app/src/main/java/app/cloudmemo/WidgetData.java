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
        int line;
        String text;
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

    private static final class Refused extends IOException {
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
            JSONArray list = days.optJSONArray("days");
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject entry = list.getJSONObject(i);
                if (!day.equals(entry.optString("date"))) continue;
                data.noteId = entry.getJSONObject("note").getString("id");
                JSONArray todos = entry.optJSONArray("todos");
                for (int j = 0; todos != null && j < todos.length(); j++) {
                    JSONObject item = todos.getJSONObject(j);
                    Todo todo = new Todo();
                    todo.line = item.getInt("line_index");
                    todo.text = item.getString("text");
                    todo.checked = item.optBoolean("checked");
                    data.todos.add(todo);
                }
            }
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
        String address = Session.address(context);
        String token = Session.token(context);
        if (address == null || token == null || !noteId.matches("[0-9a-fA-F-]{36}")) return;
        JSONObject note = new JSONObject(call(address, token, "GET", "/api/notes/" + noteId, null));
        String content = note.getString("content");
        String changed = toggled(content, line, text);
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
