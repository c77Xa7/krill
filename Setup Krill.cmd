@echo off
rem Sets up and starts Krill with Docker, see setup.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
pause
