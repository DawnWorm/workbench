@echo off
REM WorkBench 重装依赖 + 编译（Windows 入口）
REM 双击或命令行运行：scripts\rebuild.bat
REM 需要编译后重启服务：scripts\rebuild.bat -Restart
chcp 65001 >nul
setlocal

set "ROOT=%~dp0.."
pushd "%ROOT%" >nul

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0rebuild.ps1" %*
set "CODE=%ERRORLEVEL%"

popd >nul
if not "%CODE%"=="0" (
  echo.
  echo 重装/编译失败，退出码 %CODE%
  pause
)
exit /b %CODE%
