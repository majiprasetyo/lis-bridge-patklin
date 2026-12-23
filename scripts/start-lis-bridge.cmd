@echo off
setlocal
set "APP_DIR=%~dp0.."
cd /d "%APP_DIR%"

set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

if not exist "%APP_DIR%\data" mkdir "%APP_DIR%\data"
set "LOG_FILE=%APP_DIR%\data\bridge.log"

:: Prevent duplicate instance if port 3000 is already listening
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul 2>&1
if %errorlevel%==0 (
  echo [%date% %time%] LIS Bridge already listening on port 3000. Exiting duplicate launcher.>> "%LOG_FILE%"
  exit /b 0
)

:loop
echo [%date% %time%] Starting LIS Bridge Patklin...>> "%LOG_FILE%"
"%NODE_EXE%" src/index.ts >> "%LOG_FILE%" 2>&1
echo [%date% %time%] LIS Bridge exited with code %errorlevel%. Restarting in 5s...>> "%LOG_FILE%"
timeout /t 5 /nobreak >nul
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul 2>&1
if %errorlevel%==0 exit /b 0
goto loop
