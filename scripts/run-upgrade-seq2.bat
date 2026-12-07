@echo off
setlocal
node "%~dp0run-script.js" "scripts\upgrade-seq2.sh" %* > "%~dp0upgrade-seq2-out.txt" 2>&1
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" (
  echo Done. Output in %~dp0upgrade-seq2-out.txt
) else (
  echo Upgrade script failed with exit code %EXIT_CODE%. See %~dp0upgrade-seq2-out.txt
)
exit /b %EXIT_CODE%
