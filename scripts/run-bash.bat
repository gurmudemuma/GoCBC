@echo off
SETLOCAL
SET "REPO=%~dp0.."
cd /d "%REPO%"
SET MSYS_NO_PATHCONV=1
SET MSYS2_ARG_CONV_EXCL=*
if exist "C:\Program Files\Git\bin\bash.exe" (
  "C:\Program Files\Git\bin\bash.exe" -lc "bash scripts/deploy-chaincode-full.sh"
) else (
  bash -lc "bash scripts/deploy-chaincode-full.sh"
)