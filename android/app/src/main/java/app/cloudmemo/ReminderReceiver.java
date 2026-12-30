package app.cloudmemo;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 할 일을 알릴 시각, 알림의 「완료」, 그리고 걸어 둔 알람이 사라지는 때(폰을 다시 켬, 앱을 업데이트함). */
public class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        Context app = context.getApplicationContext();
        String item = Reminders.DONE.equals(intent.getAction()) ? intent.getStringExtra("item") : null;
        Reminders.inBackground(goAsync(), () -> {
            if (item != null) Reminders.done(app, item);
            else Reminders.update(app);
        });
    }
}
