@echo off
rem Temo local demo launcher. Lives outside both repositories.
rem Usage:  serve.cmd          -> starts on 3000
rem         serve.cmd 3001     -> starts on 3001 (used to prove the launcher works)
cd /d D:\temo\temo-web
set NODE_ENV=development
set PORT=3000
if not "%~1"=="" set PORT=%~1
set DB_HOST=127.0.0.1
set DB_PORT=3307
set DB_NAME=temo_demo
set DB_USER=root
set DB_PASSWORD=
set PUBLIC_URL=http://127.0.0.1:%PORT%
"C:\Users\eslam\.workbuddy-ai\binaries\node\versions\22.23.4-6\node.exe" app.js >> "D:\temo\.local-run\server-%PORT%.log" 2>&1
