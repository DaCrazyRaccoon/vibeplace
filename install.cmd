@echo off
rem vibeplace installer for Windows: double-click this file.
title vibeplace installer
cd /d "%~dp0"
if not exist "%~dp0installer\vibeplace.ps1" (
	echo This copy of vibeplace is incomplete: the installer folder is missing.
	echo If you opened this file inside the ZIP, extract the whole ZIP first, then start install.cmd from the extracted folder.
	echo.
	pause
	exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer\vibeplace.ps1" install %*
echo.
pause
