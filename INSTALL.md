# Running it permanently

English · **[Español](README.es.md#instalación-en-windows)**

First get it working locally with the [README](README.md#run-it-as-a-server). This guide keeps it running after a reboot and makes it reachable from Claude on the web.

If the mailbox belongs to a company, check with whoever manages it first: its email will pass through this server and Claude.

## Linux (systemd)

From the repository folder:

```sh
sudo mkdir -p /opt/imap-mcp && sudo cp -r . /opt/imap-mcp && cd /opt/imap-mcp
sudo npm ci && sudo npm run build
sudo cp -n .env.example .env && sudo nano .env
sudo useradd -r -s /usr/sbin/nologin imapmcp
sudo chown -R imapmcp /opt/imap-mcp && sudo chmod 600 .env
sudo cp imap-mcp.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now imap-mcp
journalctl -u imap-mcp -f
```

The log should show `IMAP OK` and, unless `READ_ONLY=true`, `SMTP OK`.

## Windows (scheduled task)

1. Install Node.js 22 or newer: `winget install OpenJS.NodeJS.LTS`. Open a new terminal afterwards.
2. Put the repository in `C:\imap-mcp` and build it:
   ```
   cd C:\imap-mcp
   npm ci
   npm run build
   copy .env.example .env
   ```
3. Fill in `.env`, run `npm start`, check for `IMAP OK`, and stop it with Ctrl+C.
4. In PowerShell **as administrator**:
   ```
   powershell -ExecutionPolicy Bypass -File .\windows\instalar-tarea.ps1
   ```
5. Set the machine to never sleep.

The task is called `Correo IMAP MCP`. It starts with Windows, even if nobody signs in, and writes to `logs\servidor.log`. The script also restricts the folder's permissions so other users can't read `.env`. To remove the task, run `.\windows\quitar-tarea.ps1`.

The task runs as Local Service, an account without special privileges. **This script has not been tested on Windows yet.** If the server doesn't start, for example because Node is installed inside a user profile, run the script again with `-ComoSystem`. Either way, please [tell us how it went](https://github.com/DataDave-Dev/imap-mcp/issues).

After changing `.env` or rebuilding, restart the task:

```
schtasks /End /TN "Correo IMAP MCP"
schtasks /Run /TN "Correo IMAP MCP"
```

## Publish it with Tailscale Funnel

1. Run `tailscale funnel --bg 3000` (with `sudo` on Linux). It survives reboots.
2. Set `PUBLIC_URL` to the address it gives you, such as `https://your-machine.your-tailnet.ts.net`, and restart the server.
3. Open `PUBLIC_URL/health` from your phone. It should answer `{"ok":true}`.
4. In Claude, add a custom connector with the URL `PUBLIC_URL/mcp`, sign in, and enter `ADMIN_PASSWORD`. Check that the page says it will send you back to `claude.ai`.
5. Keep every tool that writes on "always ask".

Failed passwords are limited per IP address: 10 in 15 minutes. To check that Funnel passes real addresses, enter a wrong password once from your phone's mobile data. The log should show your public IP, not `127.0.0.1`.

## Disconnect

- **Stop Claude from writing:** set `READ_ONLY=true` and restart.
- **Revoke all access:** stop the server, delete `data/state.json`, and start it again. Changing `ADMIN_PASSWORD` alone does not revoke tokens already issued.

## If something doesn't work

- **Sent or Trash not found:** set `SENT_FOLDER` or `TRASH_FOLDER` to the exact name `list_folders` shows.
- **Automatic replies after downtime:** this server's rules catch up on everything that arrived while it was off, so late replies can go out.
- **Duplicate automatic replies:** don't run two copies of the server for the same mailbox.
