@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist littlewar-battles.mjs (
  echo Please unzip the whole folder first, then double-click run.bat there.
  pause
  exit /b 1
)
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Please install Node.js 20 or newer from https://nodejs.org
  pause
  exit /b 1
)
node littlewar-battles.mjs %*
echo.
echo Finished or stopped. Double-click run.bat again to go on with what is left.
pause
