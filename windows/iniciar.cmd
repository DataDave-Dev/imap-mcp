@echo off
rem Arranca el servidor y guarda lo que imprime en logs\servidor.log
cd /d "%~dp0.."
if not exist logs mkdir logs
rem NO PROBADO en Windows. Si el log pasa de 10 MB se guarda como servidor.anterior.log (queda uno solo) y se empieza otro.
rem ponytail: rota solo al arrancar; si la maquina pasa meses sin reiniciar y el log crece, rotar con una tarea diaria
if exist logs\servidor.log for %%F in (logs\servidor.log) do if %%~zF GTR 10485760 move /y logs\servidor.log logs\servidor.anterior.log >nul
echo [%date% %time%] Arranque >> logs\servidor.log
node dist\server.js >> logs\servidor.log 2>&1
