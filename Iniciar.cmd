@echo off
setlocal

set "GREEN_RUNTIME=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies"
if not defined GREEN_NODE if exist "%GREEN_RUNTIME%\node\bin\node.exe" set "GREEN_NODE=%GREEN_RUNTIME%\node\bin\node.exe"
if not defined GREEN_NODE set "GREEN_NODE=node.exe"
if not defined GREEN_PYTHON if exist "%GREEN_RUNTIME%\python\python.exe" set "GREEN_PYTHON=%GREEN_RUNTIME%\python\python.exe"
if not defined GREEN_PYTHON set "GREEN_PYTHON=python.exe"

"%GREEN_NODE%" "%~dp0server.mjs"
exit /b %ERRORLEVEL%
