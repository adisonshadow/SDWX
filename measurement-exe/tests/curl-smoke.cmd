@echo off
rem Wrapper for curl-smoke.ps1 -- double-click or run from cmd.
setlocal
chcp 65001 >nul 2>&1
set "PS=powershell"
where pwsh >nul 2>&1
if not errorlevel 1 set "PS=pwsh"
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0curl-smoke.ps1" %*
set "RC=%ERRORLEVEL%"
echo.
echo exit code: %RC%
pause
exit /b %RC%
