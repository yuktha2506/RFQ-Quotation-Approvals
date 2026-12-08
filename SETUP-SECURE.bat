@echo off
setlocal
title RFQ ^& Quotation Approvals - Secure setup
rem ------------------------------------------------------------------------------
rem  Double-click this file ON THE IIS SERVER, inside the site folder.
rem  It switches on: sign-in screen, users and roles, online approvals, shared data.
rem  Needs on the server: Node.js LTS, IIS URL Rewrite, IIS Application Request Routing.
rem  Safe to run again (for example after copying an update).
rem ------------------------------------------------------------------------------
cd /d "%~dp0"

rem --- ask for administrator rights if we do not have them ---
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Asking Windows for administrator rights...
  echo  Click "Yes" in the window that appears.
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

if not exist "%~dp0setup-secure.ps1" (
  echo.
  echo  [STOP] setup-secure.ps1 is not in this folder:
  echo         %~dp0
  echo         Copy ALL files from Quotation-approval-RFQ.zip into the site folder,
  echo         then run this file from there.
  echo.
  pause
  exit /b 1
)

echo.
echo  Running secure setup in: %~dp0
echo  ------------------------------------------------------------------
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-secure.ps1" %*
set RESULT=%errorlevel%
echo  ------------------------------------------------------------------
if "%RESULT%"=="0" (
  echo  Finished. Open the site in a browser and press Ctrl+F5.
  echo  First sign-in: User ID  Admin - password is in the data folder, file FIRST-ADMIN-PASSWORD.txt. Change it, then delete that file.
) else (
  echo  Setup stopped. Read the red [STOP] line above, fix that item, and run this file again.
)
echo  A copy of everything above is saved in: %~dp0setup-secure.log
echo.
pause
exit /b %RESULT%
