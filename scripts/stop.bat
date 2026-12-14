@echo off
REM WorkBench 停止脚本（Windows 入口）
chcp 65001 >nul
setlocal

set "ROOT=%~dp0.."
pushd "%ROOT%" >nul

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop.ps1" %*
set "CODE=%ERRORLEVEL%"

popd >nul
if not "%CODE%"=="0" (
  echo.
  echo 停止过程出现问题，退出码 %CODE%
  pause
)
exit /b %CODE%
