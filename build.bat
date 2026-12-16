@echo off
setlocal
title Build Zip Arcade Standalone App

echo ========================================================
echo       BUILDING ZIP ARCADE WINDOWS EXECUTABLE
echo ========================================================
echo.

cd /d "%~dp0"

where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Node.js is required but was not found.
    pause
    exit /b 1
)

if not exist "node_modules\" (
    echo [INFO] Installing required dependencies...
    call npm install
)

echo [INFO] Compiling TypeScript and bundling Vite frontend...
call npm run build

if %ERRORLEVEL% neq 0 (
    echo [ERROR] Build failed during compilation.
    pause
    exit /b 1
)

echo [INFO] Packaging Windows application installer with electron-builder...
call npx electron-builder --win

if %ERRORLEVEL% equ 0 (
    echo.
    echo ========================================================
    echo  SUCCESS: Zip Arcade installer generated in release\
    echo ========================================================
) else (
    echo [ERROR] Packaging failed.
)

pause
