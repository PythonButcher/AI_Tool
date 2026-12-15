@echo off
setlocal
cd /d "%~dp0"
set "DATASTREAM_PYTHONW=pythonw.exe"
if exist "%~dp0.venv\Scripts\pythonw.exe" set "DATASTREAM_PYTHONW=%~dp0.venv\Scripts\pythonw.exe"
if defined VIRTUAL_ENV if exist "%VIRTUAL_ENV%\Scripts\pythonw.exe" set "DATASTREAM_PYTHONW=%VIRTUAL_ENV%\Scripts\pythonw.exe"
if "%DATASTREAM_PYTHONW%"=="pythonw.exe" (
    where /q pythonw.exe
    if errorlevel 1 goto missing_python
)
start "" "%DATASTREAM_PYTHONW%" -m backend.datastream_desktop %*
exit /b %errorlevel%

:missing_python
echo Datastream needs Python on PATH or in the repository's .venv.
pause
exit /b 1
