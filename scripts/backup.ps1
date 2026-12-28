# 로컬(Windows) 백업 — DB 덤프와 첨부 파일 묶음을 data\backups 에 남긴다.
# 사용법: powershell.exe -ExecutionPolicy Bypass -File .\scripts\backup.ps1
# 사전조건: Docker Desktop 과 memo-postgres 컨테이너가 떠 있어야 한다 (dev-all.ps1 이 띄운다).
#
#   data\backups\db\memo-YYYYmmdd-HHmmss.dump        pg_dump 커스텀 형식
#   data\backups\uploads\uploads-YYYYmmdd-HHmmss.zip  첨부 전체
#
# 복원: docker cp <dump> memo-postgres:/tmp/r.dump
#       docker exec memo-postgres pg_restore -U memo -d memo --clean --if-exists /tmp/r.dump
#
# data\ 는 Git 에도 동기화 폴더에도 없다. 디스크 고장에 대비하려면 data\backups 를 직접
# 다른 저장 장치로 복사해 둘 것.

param(
    [int] $KeepDb = 14,
    [int] $KeepUploads = 3,
    [string] $ContainerName = "memo-postgres"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$backupRoot = Join-Path $repoRoot "data\backups"
$dbDir = Join-Path $backupRoot "db"
$upDir = Join-Path $backupRoot "uploads"
New-Item -ItemType Directory -Force -Path $dbDir, $upDir | Out-Null

$stamp = (Get-Date).ToString("yyyyMMdd-HHmmss")
$dumpFile = Join-Path $dbDir "memo-$stamp.dump"

# 덤프는 컨테이너 안에 만든 뒤 꺼낸다 (PowerShell 파이프는 이진 데이터를 망가뜨린다).
docker exec $ContainerName pg_dump -U memo -Fc -f /tmp/memo-backup.dump memo
if ($LASTEXITCODE -ne 0) { throw "pg_dump 실패 - Docker Desktop 과 $ContainerName 컨테이너가 떠 있는지 확인하세요." }
docker cp "${ContainerName}:/tmp/memo-backup.dump" $dumpFile
if ($LASTEXITCODE -ne 0) { throw "덤프 파일을 꺼내지 못했습니다." }
docker exec $ContainerName rm -f /tmp/memo-backup.dump | Out-Null
Write-Host "DB 백업: $dumpFile" -ForegroundColor Green

$uploads = Join-Path $repoRoot "data\uploads"
if ((Test-Path $uploads) -and (Get-ChildItem $uploads -Recurse -File | Select-Object -First 1)) {
    $zipFile = Join-Path $upDir "uploads-$stamp.zip"
    Compress-Archive -Path (Join-Path $uploads "*") -DestinationPath $zipFile
    Write-Host "첨부 백업: $zipFile" -ForegroundColor Green
} else {
    Write-Host "첨부 파일이 없어 첨부 백업은 건너뜁니다." -ForegroundColor DarkGray
}

# 오래된 백업 정리 (최신 N 개만 남긴다).
Get-ChildItem $dbDir -Filter "memo-*.dump" | Sort-Object LastWriteTime -Descending | Select-Object -Skip $KeepDb | Remove-Item -Force
Get-ChildItem $upDir -Filter "uploads-*.zip" | Sort-Object LastWriteTime -Descending | Select-Object -Skip $KeepUploads | Remove-Item -Force
