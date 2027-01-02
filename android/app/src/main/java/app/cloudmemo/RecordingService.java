package app.cloudmemo;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * 녹음하는 동안 떠 있는 알림. 녹음은 화면(WebView)이 하고 여기서는 소리를 만지지 않는다. 이것이 없으면 안드로이드가
 * 화면이 꺼지거나 다른 앱으로 갔을 때 마이크를 막고 앱을 멈춰, 긴 강의가 조용한 소리로 녹음된다.
 */
public class RecordingService extends Service {
    private static final String CHANNEL = "recording";
    private static final int ID = 7001;

    /** 앱이 화면에 떠 있을 때만 부를 수 있다 (안드로이드의 규칙). 켜지 못하면 false. */
    static boolean start(Context context) {
        try {
            context.startForegroundService(new Intent(context, RecordingService.class));
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, RecordingService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        getSystemService(NotificationManager.class)
                .createNotificationChannel(new NotificationChannel(CHANNEL, "녹음", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PendingIntent.FLAG_IMMUTABLE);
        Notification notice = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_reminder)
                .setContentTitle("녹음하는 중")
                .setContentText("누르면 메모 앱으로 돌아갑니다.")
                .setContentIntent(open)
                .setOngoing(true)
                .setUsesChronometer(true)
                .build();
        try {
            if (Build.VERSION.SDK_INT >= 30) startForeground(ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            else startForeground(ID, notice);
        } catch (RuntimeException e) {
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
