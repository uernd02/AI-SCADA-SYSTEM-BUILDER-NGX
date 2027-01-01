@echo off
title MERGE AI SCADA SYSTEM BUILDER
cd /d "%~dp0"
set PORT=4720
for /f "tokens=5" %%a in ('netstat -aon ^| findstr /R /C:":%PORT% .*LISTENING"') do (
  if not "%%a"=="0" (
    echo Stopping previous MERGE SCADA server on port %PORT% ^(PID %%a^)...
    taskkill /F /PID %%a >nul 2>&1
  )
)
echo Starting MERGE AI SCADA SYSTEM BUILDER at http://127.0.0.1:%PORT%/ ...
start "" /b cmd /c "ping -n 3 127.0.0.1 >nul & start http://127.0.0.1:%PORT%/?view=catalog"
node server.mjs
pause
