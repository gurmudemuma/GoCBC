@echo off
SETLOCAL
SET "REPO=%~dp0.."
cd /d "%REPO%"
SET MSYS_NO_PATHCONV=1
SET MSYS2_ARG_CONV_EXCL=*
where bash >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
  if exist "C:\Program Files\Git\bin\bash.exe" (
    "C:\Program Files\Git\bin\bash.exe" -lc "bash scripts/upgrade-seq2.sh" > "%REPO%scripts\upgrade-seq2-out.txt" 2>&1
  ) else (
    echo Git Bash not found. Install Git for Windows or run: bash scripts/upgrade-seq2.sh
    exit /b 1
  )
) else (
  bash -lc "bash scripts/upgrade-seq2.sh" > "%REPO%scripts\upgrade-seq2-out.txt" 2>&1
)
echo Done. Output in %REPO%scripts\upgrade-seq2-out.txt