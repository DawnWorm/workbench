# WorkBench 重装依赖 + 编译脚本（Windows / PowerShell）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\rebuild.ps1 [-Restart]
#   -Restart  编译完成后自动调用 restart.ps1 重启服务
param(
    [switch]$Restart
)

$ErrorActionPreference = 'Stop'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $Root

# ---- 自愈：scripts 下所有 .ps1 必须带 UTF-8 BOM ----
# Windows PowerShell 5.1 对无 BOM 文件按 ANSI/GBK 解析，
# 脚本里的中文会把字符串引号错切导致语法错误（历史坑）。
Get-ChildItem -Path $PSScriptRoot -Filter '*.ps1' | ForEach-Object {
    $bytes = [System.IO.File]::ReadAllBytes($_.FullName)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) { return }
    $new = New-Object byte[] ($bytes.Length + 3)
    $new[0] = 0xEF; $new[1] = 0xBB; $new[2] = 0xBF
    [Array]::Copy($bytes, 0, $new, 3, $bytes.Length)
    [System.IO.File]::WriteAllBytes($_.FullName, $new)
    Write-Host "[rebuild] 已为 $($_.Name) 补 UTF-8 BOM（修复 PowerShell 中文解析）" -ForegroundColor Yellow
}

function Info($msg) { Write-Host "[rebuild] $msg" -ForegroundColor Cyan }
function Fail($msg) { Write-Host "[rebuild] $msg" -ForegroundColor Red }
function Ok($msg)   { Write-Host "[rebuild] $msg" -ForegroundColor Green }

# ---- 前置检查 ----
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Fail '未找到 node，请先安装 Node.js 22+（https://nodejs.org）'; exit 1 }
$nodeVersion = (& node -p "process.versions.node").Trim()
$nodeMajor = [int]($nodeVersion.Split('.')[0])
if ($nodeMajor -lt 22) { Fail "Node.js 版本过低（当前 $nodeVersion），需要 >= 22"; exit 1 }
Info "Node $nodeVersion ✓"

$pnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
if (-not $pnpmCmd) {
    Info '未检测到 pnpm，尝试 corepack 启用'
    & corepack enable
    if ($LASTEXITCODE -ne 0) { Fail 'corepack enable 失败'; exit 1 }
    & corepack prepare pnpm@12.23.0 --activate
    if ($LASTEXITCODE -ne 0) { Fail 'corepack prepare 失败'; exit 1 }
}

# ---- 端口检测：服务在跑时提醒先停，但不自动停，避免打断当前工作 ----
$busy = $false
foreach ($p in 8787, 5173) {
    try {
        if (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) { $busy = $true }
    } catch { }
}
if ($busy) {
    Info '检测到 8787/5173 端口被占用（服务可能正在运行），编译前建议先停止：scripts\stop.bat'
}

# ---- 1/2 重装依赖 ----
# --force：忽略本地缓存，强制重新获取并链接所有依赖（node_modules 已存在也会重来）。
Info '重装依赖（pnpm install --force）…'
& pnpm install --force
if ($LASTEXITCODE -ne 0) { Fail '依赖重装失败'; exit 1 }
Ok '依赖重装完成'

# ---- 2/2 编译 ----
# pnpm build = pnpm -r build：server 走 tsc，web 走 tsc -b && vite build。
Info '编译（pnpm build）…'
& pnpm build
if ($LASTEXITCODE -ne 0) { Fail '编译失败'; exit 1 }
Ok '编译完成'

# ---- 可选：重启服务 ----
if ($Restart) {
    Info '重启服务…'
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'restart.ps1')
    exit $LASTEXITCODE
}

Write-Host ''
Ok '重装依赖 + 编译完成。'
Write-Host '  启动：scripts\start.bat   重启：scripts\restart.bat'
Write-Host ''
exit 0
