# WorkBench 重启脚本（Windows / PowerShell）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\restart.ps1 [-Foreground]
param(
    [switch]$Foreground
)

$ErrorActionPreference = 'Continue'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $Root

function Info($msg) { Write-Host "[restart] $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "[restart] $msg" -ForegroundColor Red }

# ---- 1. 停止 ----
Info '停止现有服务…'
try {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'stop.ps1')
} catch {
    Fail "停止过程报错，仍尝试继续启动：$($_.Exception.Message)"
}

# ---- 2. 等待端口释放（最多 10 秒）----
function Test-PortInUse($port) {
    try {
        $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        return [bool]$conn
    } catch {
        return $false
    }
}

Info '等待端口释放…'
$released = $false
for ($i = 0; $i -lt 20; $i++) {
    if (-not (Test-PortInUse 8787) -and -not (Test-PortInUse 5173)) {
        $released = $true
        break
    }
    Start-Sleep -Milliseconds 500
}

if (-not $released) {
    Fail '端口仍被占用（8787/5173），可能有其他程序占用，请手动检查'
    exit 1
}

# ---- 3. 启动 ----
Info '重新启动…'
$startArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'start.ps1'))
if ($Foreground) { $startArgs += '-Foreground' }

& powershell @startArgs
exit $LASTEXITCODE
