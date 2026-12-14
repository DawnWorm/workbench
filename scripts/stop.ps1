# WorkBench 停止脚本（Windows / PowerShell）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\stop.ps1

$ErrorActionPreference = 'Continue'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $Root

$RunDir = Join-Path $Root '.run'

function Info($msg) { Write-Host "[stop] $msg" -ForegroundColor Cyan }

$Stopped = $false

# 1) 按 PID 文件结束（含子进程树）
function Stop-ByPidFile($pidFile, $label) {
    if (-not (Test-Path $pidFile)) { return $false }
    $raw = Get-Content $pidFile -ErrorAction SilentlyContinue
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    if (-not $raw) { return $false }
    $procId = [int]$raw.Trim()

    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if (-not $proc) {
        Info "$label (pid $procId) 已不在运行"
        return $false
    }

    Info "停止 $label (pid $procId)…"
    # /T 结束整棵进程树，/F 强制
    & taskkill /PID $procId /T /F 2>$null | Out-Null
    Start-Sleep -Milliseconds 500
    return $true
}

if (Stop-ByPidFile (Join-Path $RunDir 'server.pid') '后端') { $Stopped = $true }
if (Stop-ByPidFile (Join-Path $RunDir 'web.pid') '前端') { $Stopped = $true }

# 2) 兜底：按监听端口清理遗留进程
function Stop-ByPort($port, $label) {
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) { return $false }
    $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($procId in $pids) {
        if (-not $procId -or $procId -eq 0) { continue }
        Info "清理端口 $port 上的遗留进程：$procId ($label)"
        & taskkill /PID $procId /T /F 2>$null | Out-Null
    }
    return $true
}

if (Stop-ByPort 8787 '后端') { $Stopped = $true }
if (Stop-ByPort 5173 '前端') { $Stopped = $true }

if ($Stopped) {
    Info '已停止'
} else {
    Info '没有发现正在运行的服务'
}

exit 0
