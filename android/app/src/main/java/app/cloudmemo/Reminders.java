package app.cloudmemo;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 시각을 적은 할 일(docs/TODOS.md)을 제시간에 알린다. 앞으로 이레 치 목록을 서버에서 받아 두고 가장 가까운 것에 알람을 건다.
 * 알람이 울리면 서버를 다시 보아 그 사이 끝낸 것은 알리지 않고, 연결이 없으면 받아 둔 것으로 알린다.
 * 목록을 다시 받는 때: 앱에서 나올 때, 위젯에서 적거나 체크했을 때, 30분마다(ReminderJob).
 */
final class Reminders {
    static final String RING = "app.cloudmemo.reminder.RING";
    static final String DONE = "app.cloudmemo.reminder.DONE";
    static final int REQUEST_PERMISSION = 3;

    private static final String TAG = "CloudMemo";
    private static final String CHANNEL = "reminders";
    private static final String KEY_LIST = "list";
    private static final String KEY_RUNG = "rung";
    private static final String KEY_ASKED = "asked";
    private static final int JOB = 1;
    private static final long MINUTE = 60_000;
    private static final long DAY = 24 * 60 * MINUTE;

    /** 한 번에 하나씩 한다. 알람과 새로 읽기가 겹쳐도 두 번 알리지 않는다. */
    private static final ExecutorService WORK = Executors.newSingleThreadExecutor();

    private Reminders() { }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("reminders", Context.MODE_PRIVATE);
    }

    // ── 언제 하는지 ─────────────────────────────────────────────────────────────

    /** 목록을 다시 받고 알람을 새로 건다. 끝나면 then 을 화면 스레드에서 부른다. */
    static void refresh(Context context, Runnable then) {
        Context app = context.getApplicationContext();
        WORK.execute(() -> {
            try {
                update(app);
            } finally {
                if (then != null) new Handler(Looper.getMainLooper()).post(then);
            }
        });
    }

    /** 방송을 받은 쪽에서: 10초 안에 끝났다고 알려야 하므로 8초에 먼저 알리고 일은 마저 한다. */
    static void inBackground(BroadcastReceiver.PendingResult result, Runnable work) {
        AtomicBoolean told = new AtomicBoolean();
        Runnable tell = () -> {
            if (told.compareAndSet(false, true)) result.finish();
        };
        new Handler(Looper.getMainLooper()).postDelayed(tell, 8000);
        WORK.execute(() -> {
            try {
                work.run();
            } finally {
                tell.run();
            }
        });
    }

    /** 30분마다 목록을 다시 받게 해 둔다. 폰을 껐다 켜도 남는다. */
    static void schedule(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs == null || jobs.getPendingJob(JOB) != null) return;
        jobs.schedule(new JobInfo.Builder(JOB, new ComponentName(context, ReminderJob.class))
                .setPeriodic(30 * MINUTE).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build());
    }

    // ── 목록과 알람 ─────────────────────────────────────────────────────────────

    private static String key(JSONObject item) {
        return item.optLong("at") / 1000 + ":" + Integer.toHexString(item.optString("label").hashCode());
    }

    private static List<JSONObject> stored(Context context) {
        List<JSONObject> list = new ArrayList<>();
        try {
            JSONArray rows = new JSONArray(prefs(context).getString(KEY_LIST, "[]"));
            for (int i = 0; i < rows.length(); i++) list.add(rows.getJSONObject(i));
        } catch (JSONException e) {
            // 읽지 못하면 다음에 서버에서 받는다.
        }
        return list;
    }

    /** WORK 스레드에서만 부른다. */
    static void update(Context context) {
        long now = System.currentTimeMillis();
        List<JSONObject> before = stored(context);
        List<JSONObject> list = before;
        if (Session.address(context) == null || Session.token(context) == null) {
            list = new ArrayList<>(); // 로그아웃했다
        } else {
            try {
                Set<String> known = new HashSet<>();
                for (JSONObject item : before) known.add(key(item));
                JSONArray rows = new JSONObject(WidgetData.call(context, "GET", "/api/calendar/reminders?back=12&ahead=168", null)).getJSONArray("reminders");
                list = new ArrayList<>();
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject item = rows.getJSONObject(i);
                    // 이미 지난 시각을 적은 것은 알리지 않는다. 폰이 꺼져 있던 동안 지난 것은 앞의 목록에 있다.
                    if (item.getLong("at") > now - 2 * MINUTE || known.contains(key(item))) list.add(item);
                }
            } catch (Exception e) {
                Log.i(TAG, "reminders kept: " + e.getClass().getSimpleName());
                list = before;
            }
        }

        Set<String> rung = new HashSet<>();
        for (String key : prefs(context).getStringSet(KEY_RUNG, new HashSet<>())) {
            if (Long.parseLong(key.substring(0, key.indexOf(':'))) * 1000 > now - 3 * DAY) rung.add(key);
        }
        long next = Long.MAX_VALUE;
        JSONArray keep = new JSONArray();
        for (JSONObject item : list) {
            long at = item.optLong("at");
            if (at < now - DAY) continue;
            keep.put(item);
            if (rung.contains(key(item))) continue;
            if (at > now) {
                next = Math.min(next, at);
                continue;
            }
            rung.add(key(item));
            show(context, item, null);
        }
        prefs(context).edit().putString(KEY_LIST, keep.toString()).putStringSet(KEY_RUNG, rung).apply();
        arm(context, next);
        if (BuildConfig.DEBUG) Log.i(TAG, "reminders: " + keep.length() + ", next in " + (next == Long.MAX_VALUE ? "-" : (next - now) / 1000 + "s"));
    }

    private static void arm(Context context, long at) {
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        if (alarms == null) return;
        PendingIntent ring = PendingIntent.getBroadcast(context, 0, new Intent(context, ReminderReceiver.class).setAction(RING),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (at == Long.MAX_VALUE) {
            alarms.cancel(ring);
        } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()) {
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring);
        } else {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring); // 몇 분 늦을 수 있다
        }
    }

    // ── 알림 ────────────────────────────────────────────────────────────────────

    private static boolean allowed(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    /** 알릴 것이 생겼는데 아직 허락을 묻지 않았으면 한 번 묻는다. 물었으면 true. */
    static boolean askPermission(Activity activity) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || allowed(activity) || prefs(activity).getBoolean(KEY_ASKED, false)
                || stored(activity).isEmpty()) return false;
        prefs(activity).edit().putBoolean(KEY_ASKED, true).apply();
        activity.requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQUEST_PERMISSION);
        return true;
    }

    /** problem 이 있으면 조용히 그 글로 바꿔 보인다. */
    private static void show(Context context, JSONObject item, String problem) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !allowed(context)) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL, "할 일 알림", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("할 일에 @내일 14:00 처럼 적은 시각에 알립니다.");
        manager.createNotificationChannel(channel);

        long at = item.optLong("at");
        String key = key(item);
        String day = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(at));
        String when = new SimpleDateFormat(day.equals(WidgetData.today()) ? "H:mm" : "M월 d일 H:mm", Locale.KOREAN).format(new Date(at));
        Notification.Builder builder = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_reminder)
                .setColor(context.getColor(R.color.widget_accent))
                .setContentTitle(item.optString("label"))
                .setContentText(problem != null ? problem : when)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setWhen(at).setShowWhen(true)
                .setOnlyAlertOnce(problem != null)
                .setAutoCancel(true)
                .setContentIntent(TodayWidget.open(context, "note/" + item.optString("note_id")));
        if (item.optBoolean("can_check")) {
            Intent done = new Intent(context, ReminderReceiver.class).setAction(DONE)
                    .setData(Uri.parse("cloudmemo:done/" + key)).putExtra("item", item.toString());
            builder.addAction(new Notification.Action.Builder(null, "완료",
                    PendingIntent.getBroadcast(context, 0, done, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)).build());
        }
        manager.notify(key, 1, builder.build());
    }

    /** 알림의 「완료」. WORK 스레드에서만 부른다. */
    static void done(Context context, String json) {
        try {
            JSONObject item = new JSONObject(json);
            try {
                WidgetData.check(context, item.getString("note_id"), item.getInt("line_index"), item.getString("text"));
            } catch (Exception e) {
                show(context, item, "체크하지 못했습니다. 연결을 확인하고 다시 눌러 주세요.");
                return;
            }
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            if (manager != null) manager.cancel(key(item), 1);
        } catch (JSONException e) {
            return;
        }
        TodayWidget.refresh(context);
        update(context);
    }
}
