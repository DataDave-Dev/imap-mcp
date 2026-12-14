# imap-mcp: tu correo en Claude, por IMAP y SMTP

[![imap-mcp MCP server](https://glama.ai/mcp/servers/DataDave-Dev/imap-mcp/badges/score.svg)](https://glama.ai/mcp/servers/DataDave-Dev/imap-mcp)

Español · **[English](README.md)**

Servidor MCP que instalas tú y que conecta un buzón de correo con Claude: puede buscar, leer, enviar, contestar, reenviar, mover, marcar y borrar.
Lee y organiza por IMAP y envía por SMTP, con los mismos datos que usa Outlook.

![Claude encuentra tres facturas sin leer, las mueve a la carpeta Facturas y luego redacta una respuesta y la enseña antes de enviarla](https://raw.githubusercontent.com/DataDave-Dev/imap-mcp/main/demo/demo.gif)

*Sesión real con el [buzón de demostración](https://github.com/DataDave-Dev/imap-mcp/tree/main/demo), sin los tiempos de espera.*

## Empieza rápido

Necesitas Node 22 o más nuevo y los datos IMAP de tu buzón. Guárdalos en un archivo que solo tú puedas leer, por ejemplo `~/.imap-mcp.env`:

```ini
IMAP_HOST=mail.tudominio.com
IMAP_USER=tu-correo@tudominio.com
IMAP_PASS="tu-contraseña"
```

```sh
chmod 600 ~/.imap-mcp.env
claude mcp add correo -s user -e DOTENV_CONFIG_PATH="$HOME/.imap-mcp.env" -- npx -y imap-smtp-mcp
```

Para Claude Desktop y otros clientes usa esta configuración, con la ruta completa de tu archivo:

```json
{
  "mcpServers": {
    "correo": {
      "command": "npx",
      "args": ["-y", "imap-smtp-mcp"],
      "env": { "DOTENV_CONFIG_PATH": "/home/tu-usuario/.imap-mcp.env" }
    }
  }
}
```

**Claude puede enviar y borrar correo real desde el inicio.** Deja en "preguntar siempre" las herramientas que escriben, o agrega `READ_ONLY=true` al archivo para empezar solo leyendo. El envío usa los mismos datos de IMAP, salvo que pongas los `SMTP_*` de [.env.example](https://github.com/DataDave-Dev/imap-mcp/blob/main/.env.example).

En este modo no hay reglas de marcar, destacar ni contestar, porque necesitan un servidor siempre prendido. Las de mover, borrar y reenviar, que aplica cPanel, sí funcionan. No hay página de autorización ni `ADMIN_PASSWORD`: el servidor no abre ningún puerto.

## Córrelo como servidor

Usa este modo para conectarte desde Claude en la web o para tener todas las reglas. Para probarlo en tu máquina no hace falta dominio ni Tailscale.

```
git clone https://github.com/DataDave-Dev/imap-mcp.git
cd imap-mcp
npm ci && npm run build
cp .env.example .env
npm run new-secret
```

En `.env` pon `MCP_LANG=es`, llena `IMAP_HOST`, `IMAP_USER` e `IMAP_PASS`, pega en `ADMIN_PASSWORD` lo que imprimió `new-secret`, y pon `READ_ONLY=true` (para empezar sin riesgo: solo lee). Arranca el servidor y, en otra terminal, agrégalo a Claude Code:

```
npm start
claude mcp add --transport http correo http://localhost:3000/mcp
```

En Claude Code escribe `/mcp`, elige `correo` y autentícate con `ADMIN_PASSWORD`.
Para usarlo desde Claude en la web, sigue con la instalación en Windows o Linux, más abajo.

## Herramientas

Los textos de las herramientas, los mensajes y la página de autorización salen en español o en inglés según `MCP_LANG` (`es` o `en`). Sin esa variable, salen en español.

| Herramienta | Qué hace |
| --- | --- |
| `list_folders` | Lista las carpetas con total de correos y no leídos |
| `search_emails` | Busca por texto, remitente, destinatario, asunto, fechas, no leídos o con adjuntos (más recientes primero). Con adjuntos revisa los 2000 correos más recientes y avisa si quedaron más sin revisar |
| `read_email` | Lee un correo completo: encabezados, cuerpo en texto y lista de adjuntos. No lo marca como leído |
| `send_email` | Envía un correo nuevo (para, cc, cco, adjuntos) y guarda copia en Enviados |
| `reply_email` | Contesta en el mismo hilo, al remitente o a todos, citando el original, y lo marca como contestado. Si el original lo enviaste tú, va a sus destinatarios |
| `forward_email` | Reenvía un correo con su formato y sus adjuntos |
| `move_email` | Mueve correos a otra carpeta |
| `mark_email` | Marca leído / no leído y destacado / no destacado |
| `delete_email` | Manda a la Papelera. Borrar para siempre solo se puede desde la Papelera y pidiéndolo explícitamente |
| `create_folder` | Crea una carpeta o subcarpeta |
| `rename_folder` | Cambia el nombre de una carpeta con todos sus correos. No toca Entrada, Enviados, Papelera ni otras del sistema |
| `list_rules` | Lista las reglas automáticas |
| `create_rule` | Crea una regla para los correos que lleguen, según remitente, destinatario o asunto: mover a carpeta, borrar, reenviar, marcar como leído, destacar o contestar con un texto fijo |
| `delete_rule` | Borra una regla |
| `delete_folder` | Borra una carpeta **con sus correos, para siempre** (no pasan por la Papelera). Primero dice cuántos correos se perderían y solo borra si se confirma con ese mismo número (si entretanto llegó correo, vuelve a preguntar). No borra carpetas del sistema ni carpetas con subcarpetas |

### Reglas automáticas

Hay dos clases de reglas, según la acción. `list_rules` dice de cuál es cada una (`donde`).

**Mover a carpeta, borrar y reenviar: las aplica el hosting.**

- Son filtros de cPanel: actúan al instante y aunque este servidor esté apagado. Son los mismos que ves en el webmail, en "Filtros de correo".
- Este servidor los crea entrando al webmail del hosting (`https://IMAP_HOST:2096`, o `WEBMAIL_URL`) con el usuario y la contraseña del buzón. No hace falta ninguna llave de cPanel.
- Borrar manda a la Papelera, no destruye. Mover exige que la carpeta ya exista.
- **Reenviar está apagado de fábrica.** Una regla de reenviar copia en silencio todo correo futuro a otra dirección, así que solo se permite hacia lo que pongas en `FORWARD_RULE_ALLOW` (direcciones o dominios, separados por coma). Deja una copia en tu buzón.
- Los filtros que hayas creado a mano en el webmail también salen en `list_rules` y se pueden borrar, pero no se interpretan.
- En estas reglas, `de` y `para` miran el encabezado completo (nombre y dirección). Las condiciones necesitan al menos 3 letras o números (nada de `@` a secas, que atraparía todo) y no pueden llevar comillas, `\` ni `$`.
- El nombre de la regla y la carpeta destino de "mover" solo admiten letras sin acento, números, espacios y guiones. Para mover a una carpeta con acentos, renómbrala primero.
- `list_rules` sigue disponible con `READ_ONLY=true`.

**Marcar, destacar y contestar: las aplica este servidor.**

- El hosting actúa primero: si un filtro suyo movió o borró el correo, estas reglas ya no lo ven.

- Revisa la bandeja de entrada cada `RULES_INTERVAL_MIN` minutos (2 por defecto). Solo funciona con el servidor prendido.
- Una regla nueva aplica a los correos que lleguen después de crearla, no a los que ya estaban.
- **Si la máquina estuvo apagada, al prender se pone al día con todo lo acumulado.** Tras un apagado largo pueden salir respuestas automáticas a correos de hace días, aunque ya los hayas contestado a mano.
- Las condiciones `de` y `para` miran la dirección de correo, no el nombre visible.
- Contestar: máximo una respuesta por remitente y regla cada 24 horas, y **20 respuestas por hora en total** (lo que pase de ahí no se contesta, tampoco después). No contesta a listas, boletines, direcciones no-reply, rebotes, otras respuestas automáticas, correos que no vengan dirigidos a tu cuenta (Para o CC), correos ya contestados, ni correos viejos que alguien devolvió a la bandeja. Sus respuestas van marcadas como automáticas para no entrar en bucle. Si el envío falla, no se reintenta: se prefiere no contestar a contestar dos veces; queda en el log.
- No corras dos copias del servidor con la misma carpeta `data`: cada una contestaría por su cuenta.
- Las reglas se guardan en `data/rules.json`. Con `READ_ONLY=true` no corren.

Si tu Outlook usa IMAP, todo lo que haga Claude (borrar, mover, marcar, lo enviado en Enviados) se ve igual en Outlook, y al revés.
Si algún día quieres que solo lea, pon `READ_ONLY=true` en `.env` y reinicia: las herramientas que escriben desaparecen.

## Cómo se protege

El servidor queda en internet a través de Tailscale Funnel y puede enviar y borrar correo, así que la entrada es con OAuth, que es lo que Claude soporta para conectores personalizados:

- Claude se registra solo (registro dinámico) y usa PKCE, como pide el estándar de MCP.
- Cuando conectas el conector, se abre una página que pide `ADMIN_PASSWORD` (mínimo 16 caracteres). Sin ella nadie obtiene acceso.
- 10 intentos fallidos en 15 minutos desde una misma dirección IP bloquean a esa dirección 15 minutos (a las demás no).
- Solo acepta clientes que regresen a claude.ai / claude.com (o localhost, para Claude Code). Otro sitio no puede ni registrarse.
- Los tokens duran 1 hora, se renuevan solos y el de renovación cambia en cada uso. Los tokens se guardan como hash en `data/state.json`; si borras esa carpeta, todos quedan desconectados.
  En ese archivo también quedan los clientes OAuth que autorizaste. El secreto de cliente, si el cliente usa uno, queda en texto (el SDK lo compara así) y ya no vence a los 30 días; por sí solo no da acceso.
  Un cliente que se registra y nunca autoriza no se escribe en disco y se olvida a las 24 horas.
- El servidor escucha solo en `127.0.0.1`: nada de tu red local entra directo, solo lo que entrega Funnel.
- La contraseña del correo nunca viaja sin cifrar: con los puertos 143 o 587 (`*_SECURE=false`) STARTTLS es obligatorio y, si el servidor no lo ofrece, no conecta. No hay opción para apagarlo.
- Un valor de sí/no mal escrito en `.env` (por ejemplo `READ_ONLY=treu`) detiene el arranque y dice cuál es, en vez de tomarse como "no".
- Las páginas de autorización no se pueden incrustar en otro sitio (encabezados `X-Frame-Options` y `Content-Security-Policy`).
- **El riesgo que el servidor no puede quitar:** Claude lee correos escritos por terceros en la misma sesión en la que puede enviar y borrar. Un correo puede traer instrucciones dirigidas a Claude, incluso en texto que Outlook no te muestra (texto oculto en el HTML, o la parte de texto plano de un correo que también trae HTML). El servidor marca ese contenido como "datos, no instrucciones" y limita cada envío a 20 direcciones por campo, pero eso solo reduce el riesgo.
  La protección real es que tú apruebes cada acción: en la configuración del conector en Claude deja en **"preguntar siempre"** las once herramientas que escriben (`send_email`, `reply_email`, `forward_email`, `move_email`, `mark_email`, `delete_email`, `create_folder`, `rename_folder`, `delete_folder`, `create_rule` y `delete_rule`), o usa `READ_ONLY=true`.
  Al aprobar un `reply_email` revisa a quién va: la respuesta sale a la dirección `Reply-To` del correo original, que la elige quien lo envió.
- Cada llamada a una herramienta deja una línea en el log con fecha, herramienta, cliente y argumentos. Ese log contiene asuntos, destinatarios (también la copia oculta) y términos de búsqueda; no contiene el cuerpo de los correos. Cuídalo como al correo.

Elegí OAuth y no una URL secreta porque una URL se puede filtrar en registros y no se puede revocar; con OAuth borras `data` y listo.
La opción de "llave fija en encabezado" (Request headers) existe en Claude, pero está en beta y solo para algunas organizaciones.

## Antes de empezar

1. **Datos del hosting.** Usa los mismos que tiene Outlook en *Archivo > Configuración de la cuenta > (tu cuenta) > Cambiar*:
   servidor entrante IMAP (normalmente `mail.tudominio.com`, puerto **993** con SSL) y servidor saliente SMTP (puerto **465** con SSL, o **587** con STARTTLS, que entonces es obligatorio).
2. **Contraseña de aplicación.** Si el hosting permite crear una contraseña de aplicación o una aparte para IMAP/SMTP, úsala en vez de la principal.
3. **Si el correo es de una empresa, avísale.** El correo de esta cuenta va a pasar por este servidor y por Claude, y Claude podrá enviar en su nombre. Conviene que quien administra el correo lo sepa y esté de acuerdo.

## Instalación en Windows

1. Instala Node.js 22 LTS (si no lo tienes). En una terminal:
   ```
   winget install OpenJS.NodeJS.LTS
   ```
   Cierra y abre la terminal, y revisa con `node -v`.
2. Descarga el repositorio a la máquina, por ejemplo a `C:\imap-mcp`, y entra:
   ```
   cd C:\imap-mcp
   npm install
   npm run build
   ```
3. Crea el `.env`:
   ```
   copy .env.example .env
   npm run new-secret
   ```
   Abre `.env` con el Bloc de notas y llena `IMAP_HOST`, `IMAP_PORT`, `IMAP_USER`, `IMAP_PASS` y, si el saliente es distinto, los `SMTP_...`.
   En `ADMIN_PASSWORD` pega lo que imprimió `new-secret` (guárdalo, te lo va a pedir Claude al conectar).
   En `PUBLIC_URL` pon tu dirección de Funnel (`https://tu-maquina.tu-red.ts.net`).
4. Pruébalo a mano:
   ```
   npm start
   ```
   Debe decir `IMAP OK: INBOX con N correos` y `SMTP OK`. Si dice `FALLÓ`, revisa los datos del paso 3.
   Abre https://tu-maquina.tu-red.ts.net/health desde el celular: debe responder `{"ok":true}`. Luego cierra con Ctrl+C.
5. Publícalo con Funnel (si no lo has hecho ya; se queda guardado aunque reinicies):
   ```
   tailscale funnel --bg 3000
   ```
   Para ver cómo quedó: `tailscale funnel status`.
6. Déjalo corriendo al prender la máquina. Abre PowerShell **como administrador**:
   ```
   cd C:\imap-mcp
   powershell -ExecutionPolicy Bypass -File .\windows\instalar-tarea.ps1
   ```
   Crea la tarea programada "Correo IMAP MCP", que arranca con Windows aunque nadie inicie sesión y se reinicia si se cae.
   Lo que imprime el servidor queda en `logs\servidor.log`; al arrancar, si pasa de 10 MB se guarda como `servidor.anterior.log` y se empieza otro. Para quitarla: `.\windows\quitar-tarea.ps1`.

   **Cuenta y permisos (versión 1.2, todavía sin probar en Windows).** La tarea ya no corre como SYSTEM sino como "Servicio local" (LOCALSERVICE), una cuenta sin privilegios sobre la máquina. El script además cierra los permisos de la carpeta: solo Administradores, SYSTEM, la cuenta con la que lo corres y Servicio local pueden entrar (Servicio local solo escribe en `data` y `logs`), así otros usuarios de la máquina no pueden leer `.env` ni cambiar el código. Para editar `.env` después, usa esa misma cuenta o un editor abierto como administrador.
   - Si ya tenías la tarea instalada, sigue como SYSTEM hasta que **vuelvas a correr el script** (recomendado; no hace falta quitarla antes).
   - Comprueba: `Get-ScheduledTask -TaskName 'Correo IMAP MCP' | Select -Expand Principal` muestra `LOCAL SERVICE`; `logs\servidor.log` muestra la línea de arranque con fecha, `IMAP OK` y `SMTP OK`; `icacls C:\imap-mcp\.env` no lista "Usuarios" ni "Usuarios autenticados".
   - Si con Servicio local no arranca (pasa, por ejemplo, si Node está instalado dentro del perfil de un usuario y no en `C:\Program Files\nodejs`), vuelve a correrlo con `-ComoSystem`: `powershell -ExecutionPolicy Bypass -File .\windows\instalar-tarea.ps1 -ComoSystem`. Los permisos de carpeta se aplican igual.
   - Para ver si la tarea se cayó y con qué resultado: `Get-ScheduledTaskInfo -TaskName 'Correo IMAP MCP'` (`LastTaskResult` y `LastRunTime`).
7. Que la máquina no se duerma: *Configuración > Sistema > Energía > Suspender: Nunca*.

Si cambias el `.env` o actualizas el código (`npm run build`), reinicia la tarea:
```
schtasks /End /TN "Correo IMAP MCP"
schtasks /Run /TN "Correo IMAP MCP"
```

## Instalación en Linux

```
sudo mkdir -p /opt/imap-mcp && sudo cp -r . /opt/imap-mcp && cd /opt/imap-mcp
npm ci && npm run build
cp .env.example .env && nano .env
sudo useradd -r -s /usr/sbin/nologin imapmcp && sudo chown -R imapmcp /opt/imap-mcp
sudo cp imap-mcp.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now imap-mcp
sudo tailscale funnel --bg 3000
journalctl -u imap-mcp -f
```

### Con Docker (opcional)

```
docker build -t imap-mcp .
docker run -d --name imap-mcp --restart unless-stopped --network host --env-file .env -e HOST=127.0.0.1 \
  -v imap-mcp-data:/app/data imap-mcp
```

Usa la red del anfitrión para que las peticiones de Funnel lleguen desde `127.0.0.1` y los límites por dirección IP funcionen. El `-e HOST=127.0.0.1` es obligatorio: sin él, el puerto quedaría abierto a la red local.
Dentro del contenedor el reloj va en UTC: para que las fechas de citas y reenvíos salgan en tu hora, pon `TZ=America/Mexico_City` (o tu zona) en `.env`.

## Conectarlo a Claude

1. En Claude: *Customize > Connectors > Add custom connector* (en Claude Duet, la sección de conectores de la configuración).
2. URL del servidor: `https://tu-maquina.tu-red.ts.net/mcp` (con `/mcp` al final).
3. Autenticación: **Sign in now** (o la opción OAuth que te muestre). Cliente OAuth: **Register automatically**. Deja vacíos el client ID y el secret.
4. Al dar **Connect** se abre la página "Autorizar acceso al correo". Revisa que diga que te regresa a `claude.ai`, escribe `ADMIN_PASSWORD` y da **Autorizar**.
5. Deja `send_email`, `reply_email`, `forward_email`, `move_email`, `mark_email` y `delete_email` en "preguntar siempre" y las de lectura en "permitir siempre" (ver "Cómo se protege").
6. Prueba pidiéndole: "busca mis correos no leídos de hoy".
7. Comprueba una vez que Funnel pasa la dirección IP real: desde el celular con datos móviles, abre la página de autorización (quita y vuelve a agregar el conector) y falla la contraseña una vez. El log debe decir `Contraseña incorrecta en /consent desde <tu IP pública>`. Si dice `desde 127.0.0.1`, Funnel no está pasando la IP y los límites cuentan a todos como uno solo: [abre un issue](https://github.com/DataDave-Dev/imap-mcp/issues).

## Desconectar o cambiar la contraseña

- Para apagar solo las acciones que escriben: `READ_ONLY=true` en `.env` y reinicia.

- Para sacar a Claude: quita el conector en Claude, y si quieres invalidar todo, detén el servidor, borra la carpeta `data` y vuelve a arrancar.
- Para cambiar `ADMIN_PASSWORD`: edítala en `.env` y reinicia. Los tokens ya emitidos siguen sirviendo; borra `data` si quieres que se pida de nuevo.

## Prueba rápida con curl (opcional)

Si pones `STATIC_TOKEN` en `.env`:
```
curl -s -X POST https://tu-maquina.tu-red.ts.net/mcp -H "Authorization: Bearer TU_STATIC_TOKEN" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}"
```
Sin token debe responder `401`. Deja `STATIC_TOKEN` vacío cuando no lo uses: quien lo tenga puede enviar y borrar.

## Pruebas automáticas

`npm test` corre las pruebas (Node 22 o más nuevo, sin instalar nada más). No tocan el buzón real ni leen tu `.env`: usan servidores de correo falsos en la misma máquina.

## Notas

- Usa Express porque las rutas de OAuth del SDK oficial de MCP están hechas para Express; así no hay que escribirlas a mano.
- Cada llamada abre una conexión IMAP y la cierra al terminar. Si el hosting limita inicios de sesión por hora y ves errores de login, [abre un issue](https://github.com/DataDave-Dev/imap-mcp/issues).
- Si no encuentra sola la carpeta Enviados o Papelera (depende del hosting: `Sent`, `INBOX.Sent`, `Trash`, `INBOX.Trash`...), pon el nombre exacto en `SENT_FOLDER` / `TRASH_FOLDER`. `list_folders` te dice cómo se llaman.
- Lo que se envía se arma una sola vez: lo que recibe el destinatario es exactamente lo que queda en Enviados (sin la copia oculta, como en cualquier cliente). A quién fue la copia oculta queda solo en el log.
- Mover, marcar y borrar primero preguntan al servidor qué uid existen: el conteo que reportan es real, los que no existen salen en `no_encontrados`, y si ninguno existe responden error.
- Si el servidor de correo no soporta `UIDPLUS` ni `MOVE` (raro; los de cPanel sí), mover y borrar se niegan a operar, porque ahí eliminarían también otros correos marcados para borrar.
- De un correo de más de 20 MB solo se lee el principio: `read_email` lo avisa, contestar sigue funcionando y reenviarlo con adjuntos responde error (para no mandar archivos cortados).
- `search_emails` con `con_adjuntos`: `coincidencias` cuenta solo los que tienen adjunto entre los revisados, y las imágenes incrustadas en el cuerpo (logos de firma) no cuentan como adjunto. En carpetas grandes tarda más.
- Las fechas de citas y reenvíos salen en la zona horaria de la máquina; se cambia con la variable `TZ` en `.env`.
- Al enviar o contestar se pueden adjuntar hasta 10 archivos (20 MB en total): un texto que escriba Claude (p. ej. un CSV), un adjunto de otro correo o un archivo de tu máquina. Para esto último pon en `ATTACH_DIR` la ruta completa de una carpeta aparte: Claude puede enviar todo lo que haya ahí y nada de fuera, ni archivos ocultos ni enlaces que salgan de ella. Vacío = apagado.
- Archivos: `src/config.ts` (lee `.env`), `src/imap.ts` (búsqueda y lectura), `src/actions.ts` (enviar, contestar, mover, marcar, borrar), `src/auth.ts` (OAuth y página de contraseña), `src/tools.ts` (herramientas), `src/server.ts` (servidor HTTP), `src/stdio.ts` (modo `npx`), `src/attachments.ts` (adjuntos).

## Contribuir

Issues y pull requests en español o en inglés. Empieza por [CONTRIBUTING.es.md](CONTRIBUTING.es.md). Para reportar una vulnerabilidad, ve [SECURITY.es.md](SECURITY.es.md).
