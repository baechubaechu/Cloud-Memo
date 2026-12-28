# Copy the server's backups to this PC, so a dead server disk does not take the notes with it.
#
#   powershell.exe -ExecutionPolicy Bypass -File .\scripts\pull-server-backup.ps1 -Server root@memo.example.org
#
# The server writes a database dump and an archive of the attachments once a day
# (deploy/backup/backup.sh). This script downloads the ones this PC does not have yet into
# data\server-backups\db and data\server-backups\uploads, checks each database dump, and keeps
# the newest -KeepDb dumps and -KeepUploads archives. It only reads from the server.
#
# Needs: OpenSSH (ssh, scp; built into Windows) and a key that logs in without a prompt.
# Schedule it with Task Scheduler to run daily; see deploy/README.md.
# (ASCII only on purpose: Windows PowerShell 5.1 misreads UTF-8 scripts without a BOM.)

param(
    [Parameter(Mandatory = $true)] [string] $Server,
    [string] $RemoteDir = "/opt/cloud-memo-data/backups",
    [string] $Dest = "",
    [int] $KeepDb = 30,
    [int] $KeepUploads = 5
)

$ErrorActionPreference = "Stop"
if (-not $Dest) { $Dest = Join-Path (Split-Path -Parent $PSScriptRoot) "data\server-backups" }
$log = Join-Path $Dest "pull.log"
New-Item -ItemType Directory -Force -Path (Join-Path $Dest "db"), (Join-Path $Dest "uploads") | Out-Null

function Write-Log([string] $text) {
    $line = "{0} {1}" -f (Get-Date).ToString("yyyy-MM-dd HH:mm:ss"), $text
    Add-Content -Path $log -Value $line -Encoding utf8
    Write-Output $line
}

$sshOptions = @("-o", "BatchMode=yes", "-o", "ConnectTimeout=20")
$failed = $false

foreach ($kind in @(
        @{ Name = "db"; Pattern = '^memo-\d{8}-\d{6}\.dump$'; Keep = $KeepDb },
        @{ Name = "uploads"; Pattern = '^uploads-\d{8}-\d{6}\.tar\.gz$'; Keep = $KeepUploads })) {
    $localDir = Join-Path $Dest $kind.Name
    $remote = & ssh @sshOptions $Server "ls -1 $RemoteDir/$($kind.Name) 2>/dev/null"
    if ($LASTEXITCODE -ne 0) { Write-Log "ERROR could not list $($kind.Name) on the server"; $failed = $true; continue }
    # Names sort by time. Only the newest ones are worth having, and only names of the expected shape are used.
    $names = @($remote | Where-Object { $_ -match $kind.Pattern } | Sort-Object | Select-Object -Last $kind.Keep)
    if ($names.Count -eq 0) { Write-Log "ERROR the server has no $($kind.Name) backups"; $failed = $true; continue }
    foreach ($name in $names) {
        $target = Join-Path $localDir $name
        if (Test-Path $target) { continue }
        $partial = "$target.part"
        & scp @sshOptions -q "${Server}:$RemoteDir/$($kind.Name)/$name" $partial
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $partial)) {
            Write-Log "ERROR download failed: $name"; $failed = $true
            Remove-Item $partial -ErrorAction SilentlyContinue
            continue
        }
        if ($kind.Name -eq "db") {
            # A pg_dump custom-format file starts with "PGDMP".
            $head = New-Object byte[] 5
            $stream = [System.IO.File]::OpenRead($partial)
            try { [void] $stream.Read($head, 0, 5) } finally { $stream.Close() }
            if ([System.Text.Encoding]::ASCII.GetString($head) -ne "PGDMP") {
                Write-Log "ERROR not a database dump: $name"; $failed = $true
                Remove-Item $partial
                continue
            }
        }
        Move-Item $partial $target
        Write-Log ("saved {0} ({1:N0} bytes)" -f $name, (Get-Item $target).Length)
    }
    Get-ChildItem $localDir -File | Where-Object { $_.Name -match $kind.Pattern } |
        Sort-Object Name -Descending | Select-Object -Skip $kind.Keep | Remove-Item
}

$newest = Get-ChildItem (Join-Path $Dest "db") -File -Filter "memo-*.dump" | Sort-Object Name | Select-Object -Last 1
if ($newest) { Write-Log "newest database backup on this PC: $($newest.Name)" }
if ($failed) { exit 1 }
