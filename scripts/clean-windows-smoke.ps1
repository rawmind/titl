param([string]$Titl, [string]$Wav, [string]$Expected)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$keys = 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64'
function Test-Runtime { [bool]($keys | Where-Object { (Get-ItemProperty $_ -ErrorAction SilentlyContinue).Installed -eq 1 }) }

if (Test-Runtime) { throw 'this image already has the Visual C++ runtime, so the test proves nothing' }

& $Titl install --download-model tiny
if ($LASTEXITCODE -ne 0) { throw "titl install failed (exit code $LASTEXITCODE)" }
if (-not (Test-Runtime)) { throw 'titl install finished but the Visual C++ runtime is still missing' }

$config = Get-Content (Join-Path $env:LOCALAPPDATA 'titl\config.json') -Raw | ConvertFrom-Json
$port = 18092
$server = Start-Process $config.server -ArgumentList '-m', "`"$($config.model)`"", '--host', '127.0.0.1', '--port', $port -WorkingDirectory (Split-Path $config.server) -PassThru -NoNewWindow
try {
    $ready = $false
    for ($i = 0; $i -lt 120 -and -not $ready; $i++) {
        try { (New-Object Net.Sockets.TcpClient('127.0.0.1', $port)).Dispose(); $ready = $true } catch { Start-Sleep -Milliseconds 500 }
    }
    if (-not $ready) { throw "whisper-server did not start (exited: $($server.HasExited), code $($server.ExitCode))" }
    $text = curl.exe -sf -F "file=@$Wav" -F 'language=en' "http://127.0.0.1:$port/inference"
    Write-Output $text
    if ($text -notmatch $Expected) { throw "transcript does not contain '$Expected'" }
} finally {
    Stop-Process -Id $server.Id -ErrorAction SilentlyContinue
}
