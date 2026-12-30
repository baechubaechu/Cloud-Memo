package app.cloudmemo;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.util.Log;
import android.widget.Toast;

/** 새 버전을 설치한 결과. 잘 되면 앱이 이미 바뀌어 꺼졌으므로, 여기로 오는 것은 거의 확인이 필요하거나 안 된 경우다. */
public class UpdateResult extends BroadcastReceiver {
    @Override
    @SuppressWarnings("deprecation") // 형식을 적는 getParcelableExtra 는 Android 13 부터다.
    public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_SUCCESS) return;
        boolean asked = intent.getBooleanExtra("asked", false);
        Log.w("CloudMemo", "update result " + status + " " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
        if (asked && status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return;
        }
        if (!asked) {
            // 이 폰은 묻지 않고는 바꿔 주지 않는다. 다음에 앱을 열 때 창으로 묻는다.
            Updater.prefs(context).edit().putInt(Updater.KEY_ASK_VERSION, intent.getIntExtra("version", 0)).apply();
        } else if (status != PackageInstaller.STATUS_FAILURE_ABORTED) {
            Toast.makeText(context, "업데이트하지 못했습니다. 나중에 다시 해 보겠습니다.", Toast.LENGTH_LONG).show();
        }
    }
}
