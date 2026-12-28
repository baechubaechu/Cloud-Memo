#!/bin/sh
# 자동 백업 — DB 덤프와 첨부 파일 묶음을 /backups 에 남긴다 (compose 의 memo-backup 서비스).
#
#   /backups/db/memo-YYYYmmdd-HHMMSS.dump          pg_dump 커스텀 형식 (pg_restore 로 복원)
#   /backups/uploads/uploads-YYYYmmdd-HHMMSS.tar.gz 첨부 전체
#
# 환경 변수: BACKUP_INTERVAL_HOURS(기본 24), BACKUP_KEEP_DB(기본 14), BACKUP_KEEP_UPLOADS(기본 3),
#            PGHOST / PGUSER / PGPASSWORD / PGDATABASE.
# `sh backup.sh once` 는 한 번만 하고 끝낸다.
#
# 같은 디스크에 두는 백업은 실수(삭제·덮어쓰기)는 막아 주지만 디스크 고장은 못 막는다.
# /backups 를 주기적으로 다른 기기에 복사해 둘 것 (deploy/README.md).
set -eu

INTERVAL=$(( ${BACKUP_INTERVAL_HOURS:-24} * 3600 ))
KEEP_DB=${BACKUP_KEEP_DB:-14}
KEEP_UPLOADS=${BACKUP_KEEP_UPLOADS:-3}
mkdir -p /backups/db /backups/uploads

# 최신 $2 개만 남긴다.
prune() {
  ls -1t $1 2>/dev/null | tail -n +$(( $2 + 1 )) | while read -r old; do rm -f "$old"; done
}

run_once() {
  stamp=$(date -u +%Y%m%d-%H%M%S)
  db="/backups/db/memo-$stamp.dump"
  if pg_dump -Fc -f "$db.tmp"; then
    mv "$db.tmp" "$db"
    echo "backup: wrote $db"
  else
    rm -f "$db.tmp"
    echo "backup: pg_dump failed" >&2
    return 1
  fi
  if [ -d /uploads ]; then
    up="/backups/uploads/uploads-$stamp.tar.gz"
    if tar -czf "$up.tmp" -C /uploads .; then
      mv "$up.tmp" "$up"
      echo "backup: wrote $up"
    else
      rm -f "$up.tmp"
      echo "backup: uploads archive failed" >&2
      return 1
    fi
  fi
  prune "/backups/db/memo-*.dump" "$KEEP_DB"
  prune "/backups/uploads/uploads-*.tar.gz" "$KEEP_UPLOADS"
}

if [ "${1:-}" = "once" ]; then
  run_once
  exit $?
fi

while true; do
  run_once || true
  sleep "$INTERVAL"
done
