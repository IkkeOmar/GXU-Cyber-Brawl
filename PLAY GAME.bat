@echo off
setlocal EnableExtensions
title GXU Cyber Brawl // Neon Arena - Launcher
cd /d "%~dp0"

echo.
echo ==========================================
echo   GXU Cyber Brawl // Neon Arena
echo   One-click launcher
echo ==========================================
echo.

REM --- 1. Find Node.js -------------------------------------------------------
set "NODE_EXE="
where node >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%i in ('where node') do (
        if not defined NODE_EXE set "NODE_EXE=%%i"
    )
)

REM Fall back to the standard install location (PATH may be stale in this session)
if not defined NODE_EXE if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"

if not defined NODE_EXE (
    echo [!!]  Node.js was not found on this computer.
    echo.
    echo      GXU Cyber Brawl needs Node.js to run. I can install it for you now.
    echo.
    choice /c YN /n /m "      Install Node.js now? [Y/N] "
    echo.
    if errorlevel 2 goto :manual_install

    where winget >nul 2>&1
    if errorlevel 1 goto :manual_install

    echo [==] Installing Node.js LTS via winget. This may take a few minutes...
    echo.
    winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements --silent
    echo.
    if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
    if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

    if not defined NODE_EXE (
        echo [XX]  Node.js installation did not finish.
        goto :manual_install
    )
    echo [OK] Node.js installed: %NODE_EXE%
    echo.
)

REM --- 2. Hand over to the cross-platform launcher ---------------------------
echo [==] Starting the launcher...
echo.
"%NODE_EXE%" "%~dp0scripts\launch.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%EXIT_CODE%"=="0" (
    echo [XX]  The launcher exited with code %EXIT_CODE%.
    echo      Scroll up for the error message.
    echo.
    pause
    exit /b %EXIT_CODE%
)

echo Press any key to close this window.
pause >nul
exit /b 0

:manual_install
echo.
echo      Install Node.js LTS yourself:
echo        1. Go to https://nodejs.org/en/download
echo        2. Download the "LTS" installer for Windows
echo        3. Run it, then double-click "PLAY GAME.bat" again
echo.
start "" "https://nodejs.org/en/download"
echo.
pause
exit /b 1
