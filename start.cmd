@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 oder neuer wurde nicht gefunden.
  echo Bitte Node.js installieren und erneut starten.
  pause
  exit /b 1
)
if not exist "node_modules\pdfkit\package.json" (
  echo PDF-Funktion wird eingerichtet ...
  call npm ci --omit=dev
  if errorlevel 1 (
    echo Die Einrichtung ist fehlgeschlagen. Bitte Internetverbindung pruefen und erneut starten.
    pause
    exit /b 1
  )
)
echo ConsentAuge startet unter http://127.0.0.1:4387
echo Dieses Fenster geoeffnet lassen. Zum Beenden Strg+C druecken.
node src\server.js
pause
