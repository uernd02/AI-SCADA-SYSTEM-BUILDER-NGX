@echo off
title MERGE AI SCADA SYSTEM BUILDER (Wi-Fi Sync Enabled)
cd /d "%~dp0"
set PORT=4720
set LAN_SYNC_ENABLED=1
if "%LAN_SYNC_PORT%"=="" set LAN_SYNC_PORT=4780
if "%LAN_SYNC_SECRET%"=="" (
  echo.
  echo [Wi-Fi Sync] Enter your team Shared Sync Secret ^(same on all teammates' PCs, min 8 chars^):
  set /p LAN_SYNC_SECRET=Shared Sync Secret: 
)
if "%LAN_SYNC_NAME%"=="" set LAN_SYNC_NAME=%COMPUTERNAME%
for /f "tokens=5" %%a in ('netstat -aon ^| findstr /R /C:":%PORT% .*LISTENING"') do (
  if not "%%a"=="0" (
    echo Stopping previous MERGE SCADA server on port %PORT% ^(PID %%a^)...
    taskkill /F /PID %%a >nul 2>&1
  )
)
for /f "tokens=5" %%a in ('netstat -aon ^| findstr /R /C:":%LAN_SYNC_PORT% .*LISTENING"') do (
  if not "%%a"=="0" (
    echo Stopping previous LAN Sync listener on port %LAN_SYNC_PORT% ^(PID %%a^)...
    taskkill /F /PID %%a >nul 2>&1
  )
)
echo.
echo Starting MERGE AI SCADA SYSTEM BUILDER at http://127.0.0.1:%PORT%/ ...
echo Wi-Fi Multi-Peer Sync Listener: 0.0.0.0:%LAN_SYNC_PORT% ^(Node: %LAN_SYNC_NAME%^)
start "" /b cmd /c "ping -n 3 127.0.0.1 >nul & start http://127.0.0.1:%PORT%/?view=catalog"
node server.mjs
pause
