@echo off
cd /d "%~dp0"
if not exist node_modules\playwright-core call npm install
call npm start
pause
