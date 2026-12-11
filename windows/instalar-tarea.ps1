#Requires -RunAsAdministrator
# Crea una tarea programada que arranca el servidor al prender la máquina
# (aunque nadie inicie sesión) y lo reinicia si se cae.
# Ejecútalo en PowerShell "como administrador", desde la carpeta del proyecto:
#   powershell -ExecutionPolicy Bypass -File .\windows\instalar-tarea.ps1
#
# La tarea corre con la cuenta "Servicio local" (LOCALSERVICE), que no tiene privilegios sobre la máquina.
# Si con esa cuenta el servidor no arranca (por ejemplo, Node instalado dentro del perfil de un usuario),
# vuelve a correr el script con -ComoSystem para usar la cuenta SYSTEM, como en versiones anteriores:
#   powershell -ExecutionPolicy Bypass -File .\windows\instalar-tarea.ps1 -ComoSystem
# En los dos casos cierra los permisos de la carpeta del proyecto (ahí está .env con las contraseñas).
#
# NO PROBADO: esta versión se escribió sin acceso a una máquina Windows. Sigue las comprobaciones del README.

param([switch]$ComoSystem)   # debe ser la primera instrucción del script

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cmd  = Join-Path $root 'windows\iniciar.cmd'
$name = 'Correo IMAP MCP'

if (-not (Test-Path (Join-Path $root 'dist\server.js'))) { throw 'Primero corre: npm run build' }
if (-not (Test-Path (Join-Path $root '.env')))           { throw 'Falta el archivo .env (copia .env.example)' }

# Permisos de carpeta. Se usan identificadores (SID) y no nombres porque en Windows en español los grupos se llaman distinto.
# Administradores (S-1-5-32-544), SYSTEM (S-1-5-18) y quien instala: control total. Servicio local (S-1-5-19): leer y ejecutar,
# y modificar solo en data\ y logs\. Los demás usuarios de la máquina dejan de poder leer .env y de cambiar el código.
$data = Join-Path $root 'data'
$logs = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $data, $logs | Out-Null
icacls $root /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "${env:USERDOMAIN}\${env:USERNAME}:(OI)(CI)F" '*S-1-5-19:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls no pudo cambiar los permisos de $root" }
icacls $data /grant '*S-1-5-19:(OI)(CI)M' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls no pudo cambiar los permisos de $data" }
icacls $logs /grant '*S-1-5-19:(OI)(CI)M' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls no pudo cambiar los permisos de $logs" }

$action    = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$cmd`"" -WorkingDirectory $root
$trigger   = New-ScheduledTaskTrigger -AtStartup
if ($ComoSystem) {
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
} else {
  $principal = New-ScheduledTaskPrincipal -UserId 'LOCALSERVICE' -LogonType ServiceAccount -RunLevel Limited
}
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
               -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
               -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
Write-Host "Listo. La tarea '$name' quedó instalada y arrancada como $($principal.UserId). Revisa logs\servidor.log"
