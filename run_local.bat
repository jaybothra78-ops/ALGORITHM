@echo off
setlocal EnableDelayedExpansion
title ALGORITHM - Quantitative Trading Terminal
color 0A

echo =====================================================================
echo   Starting ALGORITHM Trading Engine and Local Web Dashboard
echo =====================================================================
echo.

:: 1. Locate the ALGORYTHM project folder
set "APP_DIR="
if exist "%~dp0main.py" (
    set "APP_DIR=%~dp0"
) else if exist "%~dp0ALGORYTHM\main.py" (
    set "APP_DIR=%~dp0ALGORYTHM"
) else if exist "C:\Users\jaybo\OneDrive\Desktop\ALGORYTHM\main.py" (
    set "APP_DIR=C:\Users\jaybo\OneDrive\Desktop\ALGORYTHM"
) else (
    echo [ERROR] Could not find ALGORYTHM folder with main.py!
    echo Please make sure the ALGORYTHM folder is on your Desktop.
    pause
    exit /b 1
)

:: Strip trailing backslash if present
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"

cd /d "%APP_DIR%"
echo Working Directory: %APP_DIR%

:: 2. Locate Python executable (prefer .venv)
set "PY_CMD="
if exist "%APP_DIR%\.venv\Scripts\python.exe" (
    set "PY_CMD=%APP_DIR%\.venv\Scripts\python.exe"
    echo [OK] Using Virtual Environment Python
) else if exist "C:\Users\jaybo\AppData\Local\Python\pythoncore-3.14-64\python.exe" (
    set "PY_CMD=C:\Users\jaybo\AppData\Local\Python\pythoncore-3.14-64\python.exe"
    echo [OK] Using Python 3.14
) else (
    set "PY_CMD=python"
    echo [OK] Using Default Python
)

:: 3. Free port 8000 cleanly (kill any prior server & process trees)
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { try { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } catch {} }; Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*main.py*' -or $_.CommandLine -like '*uvicorn*' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }" >nul 2>&1

for /f "tokens=5" %%p in ('netstat -aon 2^>nul ^| findstr /r ":8000.*LISTENING"') do (
    set "PID_CLEAN=%%p"
    set "PID_CLEAN=!PID_CLEAN: =!"
    if not "!PID_CLEAN!"=="" (
        echo Freeing occupied port 8000 ^(PID !PID_CLEAN!^)
        taskkill /f /t /pid !PID_CLEAN! >nul 2>&1
    )
)

timeout /t 1 /nobreak >nul

:: 4. Verify bindable port (prefer 8000; auto-fallback if Windows reserves/blocks 8000)
set "APP_PORT="
for /f "usebackq delims=" %%p in (`call "%PY_CMD%" -c "from core.config import resolve_local_port; print(resolve_local_port(8000))" 2^>nul`) do (
    set "APP_PORT=%%p"
)
if "%APP_PORT%"=="" set "APP_PORT=8000"

if not "%APP_PORT%"=="8000" (
    echo.
    echo [WARN] Port 8000 is blocked/reserved by Windows or an elevated process ^(WinError 10013^).
    echo [OK]   Automatically switching to available port %APP_PORT%.
)

set "PORT=%APP_PORT%"

echo.
echo Starting web server on http://localhost:%APP_PORT%
for /f "usebackq delims=" %%u in (`call "%PY_CMD%" -c "from main import _get_lan_ipv4_addresses; print('http://' + _get_lan_ipv4_addresses()[0] + ':%APP_PORT%')" 2^>nul`) do (
    echo Mobile Same Wi-Fi URL: %%u
)
echo Mobile 4G/5G Tunnel  : Run start_mobile_tunnel.bat
echo Opening your browser once the server is ready...
echo.
echo *********************************************************************
echo   IMPORTANT: KEEP THIS BLACK WINDOW OPEN!
echo   The server runs inside this window. If you close it, the app stops.
echo   To stop the server anytime: press Ctrl+C or close this window.
echo *********************************************************************
echo.

:: 5. Open browser once server begins listening on APP_PORT
start "" powershell -NoProfile -WindowStyle Hidden -Command "for ($i=0; $i -lt 30; $i++) { Start-Sleep -Milliseconds 500; try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', %APP_PORT%); $c.Close(); Start-Process 'http://localhost:%APP_PORT%'; break } catch {} }"

:: 6. Run FastAPI server
"%PY_CMD%" main.py

if errorlevel 1 (
    echo.
    echo =====================================================================
    echo   [ERROR] Server stopped with error code %errorlevel%
    echo =====================================================================
    pause
) else (
    echo.
    echo Server has stopped.
    pause
)
