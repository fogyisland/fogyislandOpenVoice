@echo off
setlocal
title OpenVoice Node - Local Server
cd /d "%~dp0"

set "NODE_EXE="
if exist "%~dp0node\node.exe" set "NODE_EXE=%~dp0node\node.exe"

if defined NODE_EXE (
  set "PATH=%~dp0node;%PATH%"
  echo [OpenVoice] Using bundled Node runtime:
  "%NODE_EXE%" -v
) else (
  where node >nul 2>&1
  if errorlevel 1 (
    echo [ERROR] Node.js not found. Install Node 24 LTS or run: npm run bundle:node
    pause
    exit /b 1
  )
  set "NODE_EXE=node"
  echo [OpenVoice] Using system Node runtime:
  "%NODE_EXE%" -v
)

for /f "tokens=1 delims=." %%v in ('"%NODE_EXE%" -v') do set "VER=%%v"
set "MAJOR=%VER:v=%"
if %MAJOR% LSS 22 (
  echo [ERROR] Node 22+ required, current version: %VER%
  pause
  exit /b 1
)

"%NODE_EXE%" scripts\onnx-model.mjs --ensure
if errorlevel 1 goto :failed

echo [OpenVoice] Checking model files in Model\ ...
"%NODE_EXE%" scripts\model-check.mjs
if errorlevel 1 (
  echo [ERROR] Model files are missing or incomplete. Check the message above.
  pause
  exit /b 1
)

if not exist "%~dp0node_modules" (
  echo [OpenVoice] Installing dependencies...
  call npm install
  if errorlevel 1 goto :failed
)

if not exist "%~dp0.env" (
  echo [OpenVoice] Generating .env ...
  "%NODE_EXE%" scripts\setup-check.mjs --force
)

if exist "%~dp0dist\index.js" (
  echo [OpenVoice] Building TypeScript...
  call npm run build
  if errorlevel 1 goto :failed
)

echo.
echo [OpenVoice] Starting at http://127.0.0.1:4877
echo [OpenVoice] Close this window or press Ctrl+C to stop.
echo.

"%NODE_EXE%" "%~dp0dist\index.js"
if errorlevel 1 goto :failed
exit /b 0

:failed
echo.
echo [ERROR] Startup failed. Check the messages above.
pause
exit /b 1
