@echo off
SETLOCAL
SET "REPO=%~dp0.."
cd /d "%REPO%"
SET MSYS_NO_PATHCONV=1
if exist "C:\Program Files\Git\bin\bash.exe" (
  "C:\Program Files\Git\bin\bash.exe" -lc "bash scripts/upgrade-chaincode.sh" > "%REPO%scripts\upgrade-out.txt" 2>&1
) else (
  bash -lc "bash scripts/upgrade-chaincode.sh" > "%REPO%scripts\upgrade-out.txt" 2>&1
)
echo Done. Output in %REPO%scripts\upgrade-out.txt