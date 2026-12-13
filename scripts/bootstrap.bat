@echo off
REM WorkBeach 一键初始化（Windows 入口）
chcp 65001 >nul
setlocal

set "ROOT=%~dp0.."
pushd "%ROOT%" >nul

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0bootstrap.ps1" %*
set "CODE=%ERRORLEVEL%"

popd >nul
if not "%CODE%"=="0" (
  echo.
  echo 初始化失败，退出码 %CODE%
  pause
)
exit /b %CODE%
