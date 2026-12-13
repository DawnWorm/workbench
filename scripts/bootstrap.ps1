# WorkBeach 一键初始化（Windows / PowerShell）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1
$ErrorActionPreference = 'Continue'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $Root

Write-Host '==> [1/3] 检查 Node 版本' -ForegroundColor Cyan
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host '    未找到 node，请先安装 Node.js 22+：https://nodejs.org' -ForegroundColor Red
    exit 1
}
$nodeVersion = (& node -p "process.versions.node").Trim()
$nodeMajor = [int]($nodeVersion.Split('.')[0])
if ($nodeMajor -lt 22) {
    Write-Host "    当前 Node $nodeVersion 低于 22，请升级后重试" -ForegroundColor Red
    exit 1
}
Write-Host "    Node $nodeVersion ✓" -ForegroundColor Green

Write-Host '==> [2/3] 安装 Node 依赖（pnpm）' -ForegroundColor Cyan
$pnpmCmd = Get-Command pnpm -ErrorAction SilentlyContinue
if (-not $pnpmCmd) {
    Write-Host '    未检测到 pnpm，尝试 corepack 启用'
    & corepack enable
    & corepack prepare pnpm@12.23.0 --activate
}
& pnpm install
if ($LASTEXITCODE -ne 0) {
    Write-Host '    依赖安装失败' -ForegroundColor Red
    exit 1
}

Write-Host '==> [3/3] 检查 Python 环境（uv，可选）' -ForegroundColor Cyan
$uvCmd = Get-Command uv -ErrorAction SilentlyContinue
if ($uvCmd) {
    & uv sync
} else {
    Write-Host '    未检测到 uv，跳过 Python 工具链（如需请安装：winget install astral-sh.uv）'
}

Write-Host ''
Write-Host '初始化完成。启动方式：' -ForegroundColor Green
Write-Host '   双击 scripts\start.bat   或   pnpm start:bg'
Write-Host '   停止：scripts\stop.bat   或   pnpm stop'
Write-Host '   状态：pnpm status'
