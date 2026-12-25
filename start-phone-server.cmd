@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Please install Node.js from https://nodejs.org/ and run this file again.
  echo Alternatively, follow the mobile deployment guide in README.md.
  pause
  exit /b 1
)
node "tools\phone-server.cjs"
if errorlevel 1 pause
