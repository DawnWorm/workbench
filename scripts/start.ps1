# WorkBeach 启动脚本（Windows / PowerShell）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\start.ps1 [-Foreground]
param(
    [switch]$Foreground
)

$ErrorActionPreference = 'Stop'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $Root

$RunDir = Join-Path $Root '.run'
New-Item -ItemType Directory -Force -Path $RunDir | Out-Null

$ServerLog = Join-Path $RunDir 'server.log'
$WebLog = Join-Path $RunDir 'web.log'
$ServerPidFile = Join-Path $RunDir 'server.pid'
$WebPidFile = Join-Path $RunDir 'web.pid'

function Info($msg) { Write-Host "[start] $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "[start] $msg" -ForegroundColor Red }

# ---- 前置检查 ----
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Fail '未找到 node，请先安装 Node.js 22+（https://nodejs.org）'
    exit 1
}

$nodeVersion = (& node -p "process.versions.node").Trim()
$nodeMajor = [int]($nodeVersion.Split('.')[0])
if ($nodeMajor -lt 22) {
    Fail "Node.js 版本过低（当前 $nodeVersion），需要 >= 22"
    exit 1
}

$pnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
if (-not $pnpmCmd) {
    Fail '未找到 pnpm，请先执行：npm i -g pnpm'
    exit 1
}

if (-not (Test-Path (Join-Path $Root 'node_modules'))) {
    Info '首次运行，安装依赖…'
    & pnpm install
    if ($LASTEXITCODE -ne 0) { Fail '依赖安装失败'; exit 1 }
}

# ---- 端口预检 ----
function Test-PortInUse($port) {
    try {
        $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        return [bool]$conn
    } catch {
        return $false
    }
}

foreach ($p in 8787, 5173) {
    if (Test-PortInUse $p) {
        Info "端口 $p 已被占用（可能已在运行），如需重启请先执行 scripts\stop.bat"
    }
}

# ---- 启动 ----
if ($Foreground) {
    Info '前台启动（Ctrl+C 退出）'
    Info '后端 http://127.0.0.1:8787  ·  前端 http://127.0.0.1:5173'
    & pnpm dev
    exit $LASTEXITCODE
}

function Start-Background($pnpmArgs, $logPath, $pidFile, $label) {
    Info "后台启动$label…"
    $proc = Start-Process -FilePath 'cmd.exe' `
        -ArgumentList '/c', "pnpm $pnpmArgs > `"$logPath`" 2>&1" `
        -WorkingDirectory $Root `
        -WindowStyle Hidden `
        -PassThru
    Set-Content -Path $pidFile -Value $proc.Id -Encoding ASCII
    return $proc
}

Start-Background 'dev:server' $ServerLog $ServerPidFile '后端' | Out-Null
Start-Background 'dev:web' $WebLog $WebPidFile '前端' | Out-Null

# ---- 等待就绪 ----
function Wait-Http($url, $name, $tries = 120) {
    for ($i = 0; $i -lt $tries; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 500) { return $true }
        } catch {
            # 继续等待
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

Info '等待后端就绪…'
if (-not (Wait-Http 'http://127.0.0.1:8787/health' '后端')) {
    Fail "后端启动超时，请查看日志：$ServerLog"
    exit 1
}
Info '后端已就绪'

Info '等待前端就绪…'
if (-not (Wait-Http 'http://127.0.0.1:5173/' '前端')) {
    Fail "前端启动超时，请查看日志：$WebLog"
    exit 1
}
Info '前端已就绪'

Write-Host ''
Write-Host '  工作台已启动' -ForegroundColor Green
Write-Host ''
Write-Host '  前端    http://127.0.0.1:5173'
Write-Host '  后端    http://127.0.0.1:8787'
Write-Host "  日志    $RunDir\*.log"
Write-Host '  停止    scripts\stop.bat'
Write-Host ''

# 可选：自动打开浏览器
try {
    Start-Process 'http://127.0.0.1:5173' | Out-Null
} catch {
    # 忽略
}

exit 0
