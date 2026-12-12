param(
  [int]$Port = 3212,
  [int]$TimeoutSeconds = 25
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

function Resolve-Binary {
  param(
    [string]$CommandName,
    [string[]]$Candidates
  )
  $cmd = Get-Command $CommandName -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in $Candidates) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }
  return $null
}

$cloudflared = Resolve-Binary 'cloudflared' @(
  'C:\Program Files (x86)\cloudflared\cloudflared.exe',
  'C:\Program Files\cloudflared\cloudflared.exe'
)
if (-not $cloudflared) {
  throw 'No se encontró cloudflared.exe. Instálalo desde https://developers.cloudflare.com/tunnel/downloads/#windows'
}

$runtimeRoot = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies'
$nodeExe = Resolve-Binary 'node' @(
  $env:GREEN_NODE,
  (Join-Path $runtimeRoot 'node\bin\node.exe')
)
if (-not $nodeExe) {
  throw 'No se encontró node.exe. Define GREEN_NODE o agrega Node.js 22+ al PATH.'
}

$pythonExe = Resolve-Binary 'python' @(
  $env:GREEN_PYTHON,
  (Join-Path $runtimeRoot 'python\python.exe')
)

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logDir = Join-Path $Root ".local\assistant-runtime\tunnel-$stamp"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$tunnelOut = Join-Path $logDir 'stdout.log'
$tunnelErr = Join-Path $logDir 'stderr.log'
$appOut = Join-Path $logDir 'app-stdout.log'
$appErr = Join-Path $logDir 'app-stderr.log'

$tunnelProc = $null
$appProc = $null

try {
  Write-Host "Iniciando túnel temporal de Cloudflare hacia http://127.0.0.1:$Port ..."
  $tunnelProc = Start-Process -FilePath $cloudflared `
    -ArgumentList @('tunnel', '--url', "http://127.0.0.1:$Port") `
    -WorkingDirectory $Root `
    -RedirectStandardOutput $tunnelOut `
    -RedirectStandardError $tunnelErr `
    -PassThru -NoNewWindow

  $origin = $null
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if ($tunnelProc.HasExited) {
      throw "cloudflared terminó inesperadamente (código $($tunnelProc.ExitCode)). Revisa $tunnelErr"
    }
    foreach ($logFile in @($tunnelErr, $tunnelOut)) {
      if (Test-Path $logFile) {
        $text = Get-Content $logFile -Raw -ErrorAction SilentlyContinue
        if ($text -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
          $origin = $Matches[0]
          break
        }
      }
    }
    if ($origin) { break }
    Start-Sleep -Milliseconds 400
  }

  if (-not $origin) {
    throw "No se obtuvo una URL *.trycloudflare.com en $TimeoutSeconds s. Revisa $tunnelErr"
  }

  Write-Host "Enlace detectado: $origin"
  Write-Host "Iniciando Green Intelligence en http://127.0.0.1:$Port autorizado para $origin ..."

  $prevPort = $env:PORT
  $prevOrigin = $env:GREEN_PUBLIC_ORIGIN
  $prevProxy = $env:GREEN_PUBLIC_PROXY
  $prevPython = $env:GREEN_PYTHON

  $env:PORT = "$Port"
  $env:GREEN_PUBLIC_ORIGIN = $origin
  $env:GREEN_PUBLIC_PROXY = 'cloudflare'
  if ($pythonExe) { $env:GREEN_PYTHON = $pythonExe }

  $appProc = Start-Process -FilePath $nodeExe `
    -ArgumentList @((Join-Path $Root 'server.mjs')) `
    -WorkingDirectory $Root `
    -RedirectStandardOutput $appOut `
    -RedirectStandardError $appErr `
    -PassThru -NoNewWindow

  $env:PORT = $prevPort
  $env:GREEN_PUBLIC_ORIGIN = $prevOrigin
  $env:GREEN_PUBLIC_PROXY = $prevProxy
  $env:GREEN_PYTHON = $prevPython

  $localOk = $false
  $appDeadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $appDeadline) {
    if ($appProc.HasExited) {
      throw "server.mjs terminó inesperadamente (código $($appProc.ExitCode)). Revisa $appErr"
    }
    try {
      $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/" -UseBasicParsing -TimeoutSec 2
      if ($resp.StatusCode -eq 200) { $localOk = $true; break }
    } catch {
      Start-Sleep -Milliseconds 400
    }
  }
  if (-not $localOk) {
    throw "El servidor local en el puerto $Port no respondió HTTP 200 a tiempo."
  }

  $publicOk = $false
  for ($i = 0; $i -lt 5; $i++) {
    try {
      $pub = Invoke-WebRequest -Uri "$origin/api/session" -UseBasicParsing -TimeoutSec 5
      if ($pub.StatusCode -eq 200) { $publicOk = $true; break }
    } catch {
      Start-Sleep -Seconds 2
    }
  }

  @{
    origin = $origin
    port = $Port
    tunnelPid = $tunnelProc.Id
    appPid = $appProc.Id
    publicHttpOk = $publicOk
    started = (Get-Date).ToString('o')
  } | ConvertTo-Json | Set-Content (Join-Path $logDir 'tunnel.json') -Encoding UTF8

  Write-Host ''
  Write-Host '============================================================' -ForegroundColor Green
  Write-Host " Enlace temporal activo: $origin" -ForegroundColor Green
  Write-Host " Verificación pública (/api/session): $(if ($publicOk) { 'HTTP 200 OK' } else { 'Pendiente de propagación DNS' })"
  Write-Host ' Presiona Ctrl+C para cerrar el servidor temporal y el túnel.'
  Write-Host '============================================================'

  while (-not $tunnelProc.HasExited -and -not $appProc.HasExited) {
    Start-Sleep -Seconds 1
  }
} finally {
  if ($appProc -and -not $appProc.HasExited) { Stop-Process -Id $appProc.Id -Force -ErrorAction SilentlyContinue }
  if ($tunnelProc -and -not $tunnelProc.HasExited) { Stop-Process -Id $tunnelProc.Id -Force -ErrorAction SilentlyContinue }
}
