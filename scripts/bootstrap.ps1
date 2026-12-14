# WorkBench 一键初始化（Windows / PowerShell）
# 用法：powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1
$ErrorActionPreference = 'Continue'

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
    Write-Host "    已为 $($_.Name) 补 UTF-8 BOM（修复 PowerShell 中文解析）" -ForegroundColor Yellow
}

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
