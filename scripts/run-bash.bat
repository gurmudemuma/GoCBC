@echo off
setlocal
node "%~dp0run-script.js" "scripts\deploy-chaincode-full.sh" %*
exit /b %ERRORLEVEL%
