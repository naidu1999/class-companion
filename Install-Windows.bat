@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Class Companion - Install

echo.
echo  Class Companion - one-time setup
echo  =================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing.
  echo Install Node.js LTS from https://nodejs.org  ^(choose Windows, then run the installer^).
  echo After that, double-click Install-Windows.bat again.
  echo.
  pause
  exit /b 1
)
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%v"
if %NODE_MAJOR% LSS 22 (
  echo Node.js 22 or newer is needed. Your version is:
  node --version
  echo Install the current LTS from https://nodejs.org and run this file again.
  echo.
  pause
  exit /b 1
)

set "PYEXE="
py -3.12 -c "import sys" >nul 2>nul
if not errorlevel 1 set "PYEXE=py -3.12"
if not defined PYEXE (
  py -3.11 -c "import sys" >nul 2>nul
  if not errorlevel 1 set "PYEXE=py -3.11"
)
if not defined PYEXE (
  py -3.10 -c "import sys" >nul 2>nul
  if not errorlevel 1 set "PYEXE=py -3.10"
)
if not defined PYEXE (
  echo Python 3.10, 3.11, or 3.12 is missing.
  echo Install Python 3.12 from https://www.python.org/downloads/  ^(tick "Add python.exe to PATH"^).
  echo After that, double-click Install-Windows.bat again.
  echo.
  pause
  exit /b 1
)

echo [1/4] Creating the local Python environment...
if not exist "python\.venv\Scripts\python.exe" (
  %PYEXE% -m venv "python\.venv"
  if errorlevel 1 (
    echo Could not create the Python environment. Check the Python installation and try again.
    pause
    exit /b 1
  )
)

echo [2/4] Installing the speech-to-text components. This can take a few minutes...
"python\.venv\Scripts\python.exe" -m pip install --upgrade pip
if errorlevel 1 (
  echo Could not update pip. Check your internet connection and try again.
  pause
  exit /b 1
)
"python\.venv\Scripts\python.exe" -m pip install -r "python\requirements.txt"
if errorlevel 1 (
  echo Could not install the speech-to-text components. Check your internet connection and try again.
  pause
  exit /b 1
)

echo [3/4] Installing the desktop app...
call npm install --omit=dev --no-audit --no-fund
if errorlevel 1 (
  echo Could not install the desktop app. Check your internet connection and try again.
  pause
  exit /b 1
)

echo [4/4] Downloading the desktop runtime. This can take a minute...
node "node_modules\electron\install.js"
if errorlevel 1 (
  echo Could not download the desktop runtime. Check your internet connection and run Install-Windows.bat again.
  pause
  exit /b 1
)

echo.
echo Install complete.
echo Double-click Start-Windows.bat to open Class Companion.
echo The first class downloads the Whisper speech model once.
echo.
pause
