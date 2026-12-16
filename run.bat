@echo off
setlocal
title Zip Arcade Gaming Download Manager

echo ========================================================
echo       ZIP ARCADE - PREMIUM GAMING DOWNLOAD MANAGER
echo ========================================================
echo.

cd /d "%~dp0"

where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Node.js is required but was not found in your PATH.
    echo Please install Node.js 18+ from https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules\" (
    echo [INFO] First time setup: Installing dependencies...
    call npm install
    if %ERRORLEVEL% neq 0 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
)

echo [INFO] Starting Zip Arcade development server and desktop window...
call npm run dev

if %ERRORLEVEL% neq 0 (
    echo.
    echo [INFO] If Electron failed to start due to port conflicts, restart this script.
    pause
)
