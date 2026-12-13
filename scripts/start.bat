@echo off
REM WorkBeach 启动脚本（Windows 入口）
REM 双击或命令行运行：scripts\start.bat [--foreground]
chcp 65001 >nul
setlocal

set "ROOT=%~dp0.."
pushd "%ROOT%" >nul

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
set "CODE=%ERRORLEVEL%"

popd >nul
if not "%CODE%"=="0" (
  echo.
  echo 启动失败，退出码 %CODE%
  pause
)
exit /b %CODE%
