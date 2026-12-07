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
set "JH_STATION_NODE_EXE=%JH_STATION_BUNDLE%runtime\node.exe"
if not exist "%JH_STATION_NODE_EXE%" (
  echo The bundled runtime is missing. Extract the COMPLETE delivery ZIP.
  goto finish
)
if not exist "%JH_STATION_BUNDLE%runtime\runtime-manifest.json" (
  echo The bundled runtime manifest is missing. Extract the COMPLETE delivery ZIP.
  goto finish
)
echo Preparing the included JH Station runtime. No file selection is needed.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; try { $nodeItem=Get-Item -LiteralPath $env:JH_STATION_NODE_EXE; if(($nodeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 12 }; $nodeDigest=(Get-FileHash -LiteralPath $env:JH_STATION_NODE_EXE -Algorithm SHA256).Hash; if($nodeDigest -cne '__NODE_SHA256__'.ToUpperInvariant()) { exit 12 }; exit 0 } catch { exit 13 }"
set "JH_STATION_EXIT=%ERRORLEVEL%"
if not "%JH_STATION_EXIT%"=="0" (
  echo BUNDLED_NODE_VERIFICATION_FAILED
  goto finish
)
"%JH_STATION_NODE_EXE%" "%JH_STATION_INSTALLER%" --bundle-root "%JH_STATION_BUNDLE%." --launch-id "%JH_STATION_LAUNCH_ID%" %JH_STATION_ACTION%
set "JH_STATION_EXIT=%ERRORLEVEL%"
goto finish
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
