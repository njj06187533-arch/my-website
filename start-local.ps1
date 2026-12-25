param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$projectDirectory = $PSScriptRoot
$healthUrl = 'http://127.0.0.1:3081/api/health'
$browserUrl = 'http://localhost:3081/'

function Test-VideoService {
    try {
        $result = Invoke-RestMethod -Uri $healthUrl -TimeoutSec 2
        return ($result.ok -eq $true -and $result.version -eq '0.1.0')
    } catch { return $false }
}

try {
    if (-not (Test-VideoService)) {
        $nodeCandidates = @(
            (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
            "$env:ProgramFiles\nodejs\node.exe",
            "$env:LOCALAPPDATA\Programs\nodejs\node.exe",
            "$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
        )
        $nodeExecutable = $null
        foreach ($candidate in $nodeCandidates) {
            if ($candidate -and (Test-Path -LiteralPath $candidate)) {
                $majorVersion = & $candidate -p 'parseInt(process.versions.node)'
                if ($LASTEXITCODE -eq 0 -and [int]$majorVersion -ge 22) {
                    $nodeExecutable = $candidate
                    break
                }
            }
        }
        if (-not $nodeExecutable) { throw 'Install Node.js 22 or newer from https://nodejs.org/ and try again.' }
        if (Get-NetTCPConnection -LocalPort 3081 -State Listen -ErrorAction SilentlyContinue) {
            throw 'Port 3081 is occupied by another service. No process was stopped.'
        }
        $env:HOST = '127.0.0.1'
        $env:PORT = '3081'
        foreach ($variable in @('PUBLIC_ORIGIN', 'CODESPACES', 'CODESPACE_NAME', 'GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN')) {
            Remove-Item "Env:$variable" -ErrorAction SilentlyContinue
        }
        $serviceProcess = Start-Process -FilePath $nodeExecutable -ArgumentList 'server.mjs' -WorkingDirectory $projectDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $projectDirectory 'local-server.log') -RedirectStandardError (Join-Path $projectDirectory 'local-server-error.log')
        $ready = $false
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            if (Test-VideoService) { $ready = $true; break }
            $serviceProcess.Refresh()
            if ($serviceProcess.HasExited) { break }
            Start-Sleep -Milliseconds 300
        }
        if (-not $ready) {
            $details = Get-Content (Join-Path $projectDirectory 'local-server-error.log') -Tail 12 -ErrorAction SilentlyContinue
            throw ("Startup failed. See local-server-error.log. " + ($details -join ' '))
        }
    }
    Write-Host "Ready at $browserUrl"
    if (-not $NoBrowser) { Start-Process $browserUrl }
    exit 0
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
