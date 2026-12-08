@echo off
rem Starts the secure RFQ & Quotation Approvals service for IIS (listens on this server only).
rem Data is kept OUTSIDE the site folder so replacing the site files never touches it.
cd /d "%~dp0"
if "%DATA_DIR%"=="" set DATA_DIR=%~d0\Quotation-Data
if "%PORT%"=="" set PORT=8090
set HOST=127.0.0.1
if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"
if "%NODE_EXE%"=="" set NODE_EXE=node
"%NODE_EXE%" server.js %PORT% >> "%DATA_DIR%\server.log" 2>&1
