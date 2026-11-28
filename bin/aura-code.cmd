@echo off
:: Aura Code CLI launcher (Windows)
setlocal
set "DIR=%~dp0"
node "%DIR%\..\index.js" %*
