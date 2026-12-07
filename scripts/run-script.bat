@echo off
setlocal
if "%~1"=="" (
  echo Usage: scripts\run-script.bat ^<repository-script^> [arguments...]
  exit /b 2
)
node "%~dp0run-script.js" %*
exit /b %ERRORLEVEL%
