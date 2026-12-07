@echo off
setlocal
set "JH_STATION_BUNDLE=%~dp0"
set "JH_STATION_INSTALLER=%JH_STATION_BUNDLE%data\station-web-worker\install.ps1"
if not exist "%JH_STATION_INSTALLER%" (
  echo Extract the COMPLETE JH Station delivery ZIP before starting.
  echo The data folder or installer is missing.
  pause
  exit /b 2
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -File "%JH_STATION_INSTALLER%" -BundleRoot "%JH_STATION_BUNDLE%." %*
set "JH_STATION_EXIT=%ERRORLEVEL%"
if not "%JH_STATION_EXIT%"=="0" echo Setup needs attention. Read RESULT.txt or the error shown above.
pause
exit /b %JH_STATION_EXIT%
