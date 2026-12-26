@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Please install Node.js 20 or newer from nodejs.org
  pause
  exit /b 1
)
node run.mjs
echo.
echo Finished or stopped. Double-click again to go on with what is left.
pause
