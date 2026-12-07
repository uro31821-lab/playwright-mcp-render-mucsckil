@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "JH_STATION_BUNDLE=%~dp0"
set "JH_STATION_INSTALLER=%JH_STATION_BUNDLE%data\station-web-worker\install.mjs"
set "JH_STATION_ACTION="
if /I "%~1"=="--remove" set "JH_STATION_ACTION=--remove"
if /I "%~1"=="-Remove" set "JH_STATION_ACTION=--remove"
:launch_id
set "JH_STATION_LAUNCH_ID=launch-00000%RANDOM%-00000%RANDOM%-00000%RANDOM%"
set "JH_STATION_FALLBACK=%LOCALAPPDATA%\JHStation\delivery-results\%JH_STATION_LAUNCH_ID%"
if exist "%JH_STATION_FALLBACK%" goto launch_id
mkdir "%JH_STATION_FALLBACK%" >nul 2>&1
if not exist "%JH_STATION_FALLBACK%" set "JH_STATION_FALLBACK=%TEMP%\JHStation-%JH_STATION_LAUNCH_ID%"
if not exist "%JH_STATION_FALLBACK%" mkdir "%JH_STATION_FALLBACK%" >nul 2>&1
set "JH_STATION_EXIT=2"
if not exist "%JH_STATION_INSTALLER%" (
  echo Extract the COMPLETE JH Station delivery ZIP before starting.
  echo The data folder or installer is missing.
  goto finish
)
if defined JH_STATION_NODE_EXE if not exist "%JH_STATION_NODE_EXE%" set "JH_STATION_NODE_EXE="
if defined JH_STATION_NODE_EXE goto node_found
for /f "delims=" %%N in ('where.exe node.exe 2^>nul') do if not defined JH_STATION_NODE_EXE set "JH_STATION_NODE_EXE=%%N"
if defined JH_STATION_NODE_EXE goto node_found
for %%N in ("%ProgramFiles%\nodejs\node.exe" "%ProgramFiles(x86)%\nodejs\node.exe" "%LOCALAPPDATA%\Programs\nodejs\node.exe" "%LOCALAPPDATA%\JHStation\node.exe" "%LOCALAPPDATA%\JHStation\runtime\node.exe" "%USERPROFILE%\JH-STATION\node.exe" "C:\JH-STATION\node.exe" "C:\JH-STATION\node\node.exe" "C:\JH-STATION\runtime\node.exe") do if not defined JH_STATION_NODE_EXE if exist "%%~N" set "JH_STATION_NODE_EXE=%%~N"
if defined JH_STATION_NODE_EXE goto node_found
echo Select the EXISTING Node runtime. No application will be installed.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -Command "Add-Type -AssemblyName System.Windows.Forms; $picker=New-Object System.Windows.Forms.OpenFileDialog; $picker.Title='Select the existing Node runtime'; $picker.Filter='Node runtime (node.exe)|node.exe'; $picker.CheckFileExists=$true; try { if($picker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK -or [IO.Path]::GetFileName($picker.FileName) -ne 'node.exe') { exit 2 }; if($env:JH_STATION_ACTION -eq '--remove') { & $picker.FileName $env:JH_STATION_INSTALLER --bundle-root $env:JH_STATION_BUNDLE --launch-id $env:JH_STATION_LAUNCH_ID --remove } else { & $picker.FileName $env:JH_STATION_INSTALLER --bundle-root $env:JH_STATION_BUNDLE --launch-id $env:JH_STATION_LAUNCH_ID }; exit $LASTEXITCODE } finally { $picker.Dispose() }"
set "JH_STATION_EXIT=%ERRORLEVEL%"
goto finish
:node_found
"%JH_STATION_NODE_EXE%" "%JH_STATION_INSTALLER%" --bundle-root "%JH_STATION_BUNDLE%." --launch-id "%JH_STATION_LAUNCH_ID%" %JH_STATION_ACTION%
set "JH_STATION_EXIT=%ERRORLEVEL%"
:finish
"%SystemRoot%\System32\findstr.exe" /L /C:"%JH_STATION_LAUNCH_ID%" "%JH_STATION_BUNDLE%RESULT.txt" >nul 2>&1
if not errorlevel 1 goto reported
if exist "%JH_STATION_FALLBACK%\RESULT.txt" goto reported
> "%JH_STATION_FALLBACK%\RESULT.txt" (
  echo JH Station launch: %JH_STATION_LAUNCH_ID%
  echo State: BOOTSTRAP_NOT_CONFIRMED
  echo Exit code: %JH_STATION_EXIT%
  echo The installer did not record a result for this launch.
  echo No PowerShell policy, account permission, or security setting was changed.
  echo Read the error in this window. Earlier result files were preserved.
)
"%SystemRoot%\System32\findstr.exe" /L /C:"%JH_STATION_LAUNCH_ID%" "%JH_STATION_FALLBACK%\RESULT.txt" >nul 2>&1
if errorlevel 1 (
  echo RESULT_WRITE_FAILED
) else (
  echo Result: "%JH_STATION_FALLBACK%\RESULT.txt"
)
:reported
if not "%JH_STATION_EXIT%"=="0" echo Setup needs attention. Read the result or the error shown above.
pause
exit /b %JH_STATION_EXIT%
