package app.cloudmemo;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** PC 에서 적은 할 일도 알릴 수 있게 30분마다 목록을 다시 받는다 (Reminders.schedule). */
public class ReminderJob extends JobService {
    @Override
    public boolean onStartJob(JobParameters params) {
        Reminders.refresh(this, () -> jobFinished(params, false));
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
