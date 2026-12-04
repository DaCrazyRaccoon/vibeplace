@echo off
rem vibeplace commands for Windows. Run: vibeplace.cmd help
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer\vibeplace.ps1" %*
