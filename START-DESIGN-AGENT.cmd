@echo off
setlocal
cd /d "%~dp0services\design-agent"
if not exist ".venv\Scripts\python.exe" (
  echo [DESIGN-AGENT] Python virtual environment not found at services\design-agent\.venv
  exit /b 1
)
echo [DESIGN-AGENT] Starting Standalone Agentic Design Builder AI on http://127.0.0.1:8787 ...
".venv\Scripts\python.exe" main.py
endlocal
