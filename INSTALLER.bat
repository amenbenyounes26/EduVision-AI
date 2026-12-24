@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  echo Python Launcher is missing. Install Python 3.12 from python.org and enable PATH.
  pause
  exit /b 1
)
if not exist "venv\Scripts\python.exe" (
  py -3.12 -m venv venv 2>nul || py -3.13 -m venv venv
  if not exist "venv\Scripts\python.exe" (
    echo Python 3.12 or 3.13 was not found. Install one of them and retry.
    pause
    exit /b 1
  )
)
call "venv\Scripts\activate.bat"
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
if errorlevel 1 (
  echo Installation failed. Check your internet connection and Python version.
  pause
  exit /b 1
)
if not exist ".env" copy ".env.example" ".env" >nul
echo Installation complete. Start the app with LANCER_EDUVISION.bat
pause
