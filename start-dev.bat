@echo off
chcp 65001 >nul
setlocal EnableExtensions
title SDWX 开发环境一键启动

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "IPS_DIR=%ROOT%\IPS"
set "WEB_DIR=%ROOT%\web"

echo ==============================================
echo   SDWX 开发环境一键启动（Windows）
echo   IPS : BFF 6081 / 管理端 6082
echo   web : BFF 5180 / 工位端 5181
echo ==============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 未找到 Node.js，请先安装 Node.js ^>= 20 并加入 PATH。
    goto :fail
)
where pnpm >nul 2>nul
if errorlevel 1 (
    echo [错误] 未找到 pnpm，请先安装 pnpm ^>= 10 并加入 PATH。
    goto :fail
)

if not exist "%IPS_DIR%\package.json" (
    echo [错误] 找不到 "%IPS_DIR%\package.json"。
    echo        请确认 start-dev.bat 位于 SDWX 仓库根目录。
    goto :fail
)
if not exist "%WEB_DIR%\package.json" (
    echo [错误] 找不到 "%WEB_DIR%\package.json"。
    echo        请确认 start-dev.bat 位于 SDWX 仓库根目录。
    goto :fail
)

set "BUSY="
for %%P in (6081 6082 5180 5181) do (
    netstat -ano 2>nul | findstr /R /C:":%%P .*LISTENING" >nul
    if not errorlevel 1 (
        echo [错误] 端口 %%P 已被占用。
        set "BUSY=1"
    )
)
if defined BUSY (
    echo        请先停止占用上述端口的进程，再重新运行本脚本。
    goto :fail
)

if not exist "%ROOT%\node_modules" (
    echo [安装] 根工作区依赖缺失，正在执行 pnpm install ...
    call pnpm --dir "%ROOT%" install
    if errorlevel 1 (
        echo [错误] 根工作区依赖安装失败，请手动在 "%ROOT%" 执行 pnpm install 查看原因。
        goto :fail
    )
)
if not exist "%IPS_DIR%\node_modules" (
    echo [安装] IPS 依赖缺失，正在执行 pnpm install ...
    call pnpm --dir "%IPS_DIR%" install
    if errorlevel 1 (
        echo [错误] IPS 依赖安装失败，请手动在 "%IPS_DIR%" 执行 pnpm install 查看原因。
        goto :fail
    )
)

echo.
echo [启动] 打开 4 个服务窗口...
start "SDWX IPS backend :6081" /D "%IPS_DIR%\backend" cmd /k pnpm dev
start "SDWX IPS frontend :6082" /D "%IPS_DIR%\frontend" cmd /k pnpm dev
start "SDWX web backend :5180" /D "%WEB_DIR%\backend" cmd /k pnpm dev
start "SDWX web frontend :5181" /D "%WEB_DIR%\frontend" cmd /k pnpm dev

echo.
echo [完成] 已在 4 个新窗口启动开发服务：
echo   IPS BFF     http://localhost:6081
echo   IPS 管理端  http://localhost:6082
echo   web BFF     http://localhost:5180
echo   web 工位端  http://localhost:5181
echo.
echo 前提：EADAF 已启动（API :29526 / 管理台 :29527）。
echo 停止：关闭对应的服务窗口，或在窗口内按 Ctrl+C。
echo 关闭本窗口不会影响已启动的服务。
echo.
pause
endlocal
exit /b 0

:fail
echo.
pause
endlocal
exit /b 1
