@echo off
setlocal
title STRATLAB - Mobile HTTPS Tunnel (Android & iOS)

set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
if not exist "%APP_DIR%\main.py" (
    if exist "C:\Users\jaybo\OneDrive\Desktop\ALGORYTHM\main.py" (
        set "APP_DIR=C:\Users\jaybo\OneDrive\Desktop\ALGORYTHM"
    )
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%\mobile_tunnel.ps1" -AppDir "%APP_DIR%"
echo.
pause
