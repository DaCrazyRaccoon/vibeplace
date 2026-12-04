@echo off
rem vibeplace installer for Windows: double-click this file.
title vibeplace installer
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer\vibeplace.ps1" install %*
echo.
pause
