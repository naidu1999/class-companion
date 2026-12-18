@echo off
setlocal
cd /d "%~dp0"
title Class Companion

if not exist "node_modules\electron\package.json" (
  echo Class Companion is not installed yet.
  echo Double-click Install-Windows.bat first, then run this file again.
  echo.
  pause
  exit /b 1
)
if not exist "python\.venv\Scripts\python.exe" (
  echo The speech helper is not installed yet.
  echo Double-click Install-Windows.bat first, then run this file again.
  echo.
  pause
  exit /b 1
)

call npm start
if errorlevel 1 (
  echo.
  echo Class Companion closed with an error. Read the lines above for the reason.
  echo If you see a sandbox or permission error, see the Troubleshooting part of README.md.
  echo.
  pause
)
