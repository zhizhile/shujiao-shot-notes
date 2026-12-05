$ErrorActionPreference = 'Stop'
$shotNotesData = 'D:\ShotNotesData'
$shotNotesUrl = 'http://127.0.0.1:8873/'
$shotNotesServer = Join-Path $PSScriptRoot 'server.py'
$shotNotesLogs = Join-Path $shotNotesData 'logs'

function Test-ShotNotesService {
    try {
        $state = Invoke-RestMethod -Uri ($shotNotesUrl + 'api/state') -TimeoutSec 2
        return ($null -ne $state.revision -and $null -ne $state.projects)
    } catch {
        return $false
    }
}

if (-not (Test-ShotNotesService)) {
    New-Item -ItemType Directory -Path $shotNotesLogs -Force | Out-Null
    $python = (Get-Command python.exe -ErrorAction Stop).Source
    $env:PYTHONUTF8 = '1'
    $server = Start-Process -FilePath $python -ArgumentList @('-B', ('"' + $shotNotesServer + '"')) `
        -WorkingDirectory (Split-Path $PSScriptRoot) -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $shotNotesLogs 'service.log') `
        -RedirectStandardError (Join-Path $shotNotesLogs 'service-error.log')
    $started = $false
    for ($attempt = 0; $attempt -lt 20 -and -not $server.HasExited; $attempt++) {
        Start-Sleep -Milliseconds 500
        if (Test-ShotNotesService) { $started = $true; break }
    }
    if (-not $started) { throw ('Shot Notes could not start. Logs: ' + $shotNotesLogs) }
}

if ($env:SHOT_NOTES_NO_BROWSER -ne '1') { Start-Process $shotNotesUrl }
