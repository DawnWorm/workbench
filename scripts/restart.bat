@echo off
REM WorkBench 重启脚本（Windows 入口）
chcp 65001 >nul
setlocal

set "ROOT=%~dp0.."
pushd "%ROOT%" >nul

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart.ps1" %*
set "CODE=%ERRORLEVEL%"

popd >nul
if not "%CODE%"=="0" (
  echo.
  echo 重启失败，退出码 %CODE%
  pause
)
exit /b %CODE%
