# Detiene y borra la tarea programada. Ejecútalo como administrador.
$name = 'Correo IMAP MCP'
Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $name -Confirm:$false
Write-Host "Tarea '$name' eliminada."
