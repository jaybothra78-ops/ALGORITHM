@echo off
title Knoxville Divergence Phone Alert Scanner
cd /d "%~dp0"

if exist ".venv\Scripts\activate.bat" (
    call .venv\Scripts\activate.bat
)

echo ========================================================
echo    KNOXVILLE DIVERGENCE PHONE NOTIFIER (1m / 5m / 15m)
echo ========================================================
echo.
python knoxville_notifier.py %*
echo.
pause
