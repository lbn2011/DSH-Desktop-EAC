REM t187: OPTIONAL. Not a required collection step -- this is a convenience for
REM reproducing the shortcut command line in a VISIBLE console, so the launcher's
REM plan/started/error lines (which nsExec::Exec discards on the shortcut path) are
REM visible. The corrected report does not ask for this to be run.
@echo off
rem t186 — run the shortcut's own command line in a *visible* console.
rem
rem The NSIS stub runs exactly this command line through nsExec::Exec, which hides
rem the child console and throws away its stdout/stderr. This script keeps the
rem console and keeps the output, so the launcher's own plan/started/error lines
rem become visible.
rem
rem It writes one file only: a probe JSON in %TEMP% (nothing inside the install,
rem nothing in your profile).
rem
rem Usage:  launch-in-console.cmd ["D:\EAC Qt"]

setlocal
set "INSTALL=%~1"
if "%INSTALL%"=="" set "INSTALL=%ProgramFiles%\EAC Qt"

set "NODE=%INSTALL%\node\node.exe"
set "ENTRY=%INSTALL%\dsh-desktop\scripts\desktop-launch.js"
set "QTCACHE=%INSTALL%\dsh-desktop\vendor\qt\windows-x64"

echo install root : %INSTALL%
if not exist "%NODE%"  ( echo MISSING: "%NODE%" & goto :fail )
if not exist "%ENTRY%" ( echo MISSING: "%ENTRY%" & goto :fail )

rem The three variables the stub sets before it calls nsExec::Exec (launcher.nsi:57-59).
set "QT_PLUGIN_PATH=%QTCACHE%\app\plugins"
set "QML_IMPORT_PATH=%QTCACHE%\app\qml"
set "QML2_IMPORT_PATH=%QTCACHE%\app\qml"

echo node          : %NODE%
echo entry         : %ENTRY%
echo QT_PLUGIN_PATH: %QT_PLUGIN_PATH%
echo.
echo Running for 25 s. Watch for a window appearing; the launcher also prints
echo its plan line (entry/reason/diagnosis/appBinary) before it starts the kernel.
echo.

"%NODE%" "%ENTRY%" --node "%NODE%" --json --probe-file "%TEMP%\t186-probe.json" --exit-after-ms 25000
set "CODE=%ERRORLEVEL%"

echo.
echo launcher exit code: %CODE%
echo probe file        : %TEMP%\t186-probe.json  (exists: )
if exist "%TEMP%\t186-probe.json" ( echo probe file        : present ) else ( echo probe file        : absent )
echo.
echo Interpretation:
echo   exit 0 + window appears      -^> Qt and the payload are fine; the shortcut's hidden start is what differs
echo   exit 0 + no window           -^> Qt or the bridge broke downstream: read %%LOCALAPPDATA%%\Deepseek Harness EAC\logs\dsh-web.log
echo   exit 3                       -^> payload incomplete (the stub would have shown a message box)
echo   exit 1                       -^> launch failed: the error line above names the reason
endlocal
exit /b 0

:fail
echo.
echo The install root does not contain the files the shortcut needs.
endlocal
exit /b 2
