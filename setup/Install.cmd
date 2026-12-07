@echo off
cd /d "%~dp0"
where npm >nul 2>nul || (
  echo Agent Deck needs Node.js 20 or newer. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
where agent-deck >nul 2>nul && call agent-deck stop
echo Installing Agent Deck. This takes a minute or two.
set PACKAGE=
for %%f in (agent-deck-*.tgz) do set PACKAGE=%%f
if not defined PACKAGE (
  echo The agent-deck .tgz file is missing from this folder.
  pause
  exit /b 1
)
call npm install -g --no-fund --no-audit --loglevel=error ".\%PACKAGE%"
if errorlevel 1 (
  echo The install did not finish. The message above says why.
  pause
  exit /b 1
)
rem Without the .ps1 file, PowerShell uses agent-deck.cmd, which it never blocks.
for /f "delims=" %%i in ('where agent-deck.cmd') do del "%%~dpiagent-deck.ps1" 2>nul
call agent-deck setup
pause
