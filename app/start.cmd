@echo off
setlocal
cd /d "%~dp0"
if not exist .env copy .env.example .env >nul
start "AI SMART MATH KZ Server" /min cmd /c "cd /d ""%~dp0"" && node --env-file-if-exists=.env server.js"
timeout /t 2 /nobreak >nul
start "" http://localhost:3210
echo AI SMART MATH KZ server started. Keep its minimized window running.
pause
