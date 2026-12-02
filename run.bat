@echo off
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.10 or newer is required. Install it from https://www.python.org/downloads/
  echo and tick "Add python.exe to PATH" in the installer.
  pause
  exit /b 1
)
python -c "import numpy" >nul 2>nul
if errorlevel 1 (
  echo Installing NumPy, one time only...
  python -m pip install numpy
)
python launcher.py
pause
