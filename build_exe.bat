@echo off
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.10 or newer is required. Install it from https://www.python.org/downloads/
  pause
  exit /b 1
)
python -m pip install --upgrade numpy pyinstaller
if errorlevel 1 goto fail
python -m PyInstaller --noconfirm --clean --onefile --name AntennaBench ^
  --paths backend --add-data "web;web" --collect-submodules antlab launcher.py
if errorlevel 1 goto fail
echo.
echo Done. Your program is at dist\AntennaBench.exe
pause
exit /b 0
:fail
echo Build failed. See the messages above.
pause
exit /b 1
