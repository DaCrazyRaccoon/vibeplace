@echo off
rem vibeplace commands for Windows. Double-click for a menu, or run: vibeplace.cmd help
cd /d "%~dp0"
if not exist "%~dp0installer\vibeplace.ps1" (
	echo This copy of vibeplace is incomplete: the installer folder is missing. Download it again and extract the whole ZIP.
	pause
	exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer\vibeplace.ps1" %*
if "%~1"=="" if errorlevel 1 pause
