# 옵시디언 볼트를 Cloud Memo 로 가져온다. 볼트의 파일은 읽기만 한다.
# 사용법 (레포 루트에서, 앱이 켜져 있어야 함):
#   powershell.exe -ExecutionPolicy Bypass -File .\scripts\import-obsidian.ps1 -Vault "C:\경로\볼트" -DryRun     # 보기만
#   powershell.exe -ExecutionPolicy Bypass -File .\scripts\import-obsidian.ps1 -Vault "C:\경로\볼트" -Limit 10   # 10개 시험
#   powershell.exe -ExecutionPolicy Bypass -File .\scripts\import-obsidian.ps1 -Vault "C:\경로\볼트"             # 전체
# 서버에 올린 뒤에는 -Server "https://내주소" 를 붙인다. 설명: docs\OBSIDIAN_IMPORT.md

param(
    [Parameter(Mandatory = $true)]
    [string] $Vault,
    [string] $Server = "http://localhost:8000",
    [int] $Limit = 0,
    [string] $Into = "",
    [switch] $DryRun,
    [switch] $RestoreTrashed
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$venvPy = Join-Path $repoRoot "api\.venv\Scripts\python.exe"
if (-not (Test-Path $venvPy)) {
    Write-Host "api\.venv 가 없습니다. 먼저 (1회):" -ForegroundColor Yellow
    Write-Host "  cd api; python -m venv .venv; .\.venv\Scripts\python -m pip install -r requirements.txt; cd .."
    exit 1
}

# 끝의 역슬래시가 닫는 따옴표를 삼키지 않게 뗀다.
$importArgs = @((Join-Path $PSScriptRoot "import_obsidian.py"), $Vault.TrimEnd('\', '/'), "--server", $Server)
if ($Limit -gt 0) { $importArgs += @("--limit", "$Limit") }
if ($Into) { $importArgs += @("--into", $Into) }
if ($DryRun) { $importArgs += "--dry-run" }
if ($RestoreTrashed) { $importArgs += "--restore-trashed" }

$env:PYTHONUTF8 = "1"
& $venvPy @importArgs
exit $LASTEXITCODE
