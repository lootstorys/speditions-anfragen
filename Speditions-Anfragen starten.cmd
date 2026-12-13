@echo off
title Speditions-Anfragen
if not exist "%~dp0app\start.ps1" goto nichtentpackt
echo.
echo   Speditions-Anfragen wird gestartet ...
echo   Gleich oeffnet sich der Browser. Dieses Fenster schliesst sich von selbst.
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0app\start.ps1"
if errorlevel 1 goto fehler
exit /b 0
:nichtentpackt
echo.
echo   Das Tool ist noch nicht entpackt.
echo   Bitte die ZIP-Datei mit der rechten Maustaste anklicken, "Alle extrahieren" waehlen
echo   und dann im entpackten Ordner "Speditions-Anfragen starten" doppelklicken.
echo.
pause
exit /b 1
:fehler
echo.
echo   Beim Start ist etwas schiefgegangen.
echo   Bitte ein Foto von diesem Fenster an Alex schicken.
echo.
pause
exit /b 1
