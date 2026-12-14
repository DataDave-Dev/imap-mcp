# Demo mailbox / Buzón de demostración

A fake mailbox with made-up emails, to try changes or record a demo without a real account. It only listens on your machine. You need Docker.

*Un buzón falso con correos inventados, para probar cambios o grabar una demostración sin una cuenta real. Solo escucha en tu máquina. Necesitas Docker.*

From the repository folder / Desde la carpeta del repositorio:

```sh
npm ci && npm run build

docker run -d --rm --name imap-mcp-demo \
  -p 127.0.0.1:3993:3993 -p 127.0.0.1:3465:3465 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.smtps -Dgreenmail.setup.test.imaps -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=demo:demo@example.test -Dgreenmail.users.login=email' \
  greenmail/standalone:2.1.18

node demo/seed.mjs
claude mcp add correo-demo -e DOTENV_CONFIG_PATH="$PWD/demo/demo.env" -- node "$PWD/dist/stdio.js"
```

If the seed fails, wait a few seconds for the container and try again. Run it again at any time to reset the mailbox.
*Si el llenado falla, espera unos segundos a que arranque el contenedor y repite. Córrelo otra vez cuando quieras dejar el buzón como al inicio.*

When you finish / Al terminar:

```sh
claude mcp remove correo-demo
docker stop imap-mcp-demo
```

**Limits / Límites:** GreenMail only finds senders by full address (`ana@clientes.example.test`, not `ana`), and there is no cPanel, so rules are not available. *GreenMail solo encuentra remitentes por su dirección completa, y no hay cPanel, así que no hay reglas.*
