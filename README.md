# imap-mcp

[![CI](https://github.com/DataDave-Dev/imap-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/DataDave-Dev/imap-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%3E%3D22-339933)
[![imap-mcp MCP server](https://glama.ai/mcp/servers/DataDave-Dev/imap-mcp/badges/score.svg)](https://glama.ai/mcp/servers/DataDave-Dev/imap-mcp)

**[Español](README.es.md)** · English

> **¿Hablas español?** La [guía completa](README.es.md) está en tu idioma, y las herramientas también.

Let Claude work with a regular IMAP/SMTP mailbox: search, read, reply, file, and set up rules. Self-hosted, with built-in OAuth, so you can add it to Claude on the web as a custom connector, or run it with one command on your own machine.

![Claude finds three unread invoices and moves them to the Facturas folder, then drafts a reply and shows it before sending](https://raw.githubusercontent.com/DataDave-Dev/imap-mcp/main/demo/demo.gif)

*A real session in Spanish with the [demo mailbox](https://github.com/DataDave-Dev/imap-mcp/tree/main/demo), with the waiting time cut out.*

> "Find the unread invoices from this month and move them to Invoices."
>
> "Draft a reply to Ana's last email and show it to me before sending."
>
> "From now on, send everything from @newsletter.example to the trash."

## Why this one

- **OAuth is built in.** Dynamic client registration, PKCE, rotating refresh tokens, tokens stored as hashes. No external identity provider.
- **Rules that keep working while the server is off.** On cPanel hosting, move, delete and forward rules are created as real mail filters on the host.
- **Careful with your mail.** Delete goes to Trash. Deleting a folder takes a second call with the exact number of emails that would be lost. Forwarding rules are off until you allow specific destinations.
- **Read-only switch.** `READ_ONLY=true` removes every tool that writes.
- **English and Spanish.** One setting switches the tools, messages and sign-in page.
- **Small.** About 2,100 lines of TypeScript, no database, and tests that never touch a real mailbox.

## Quick start

You need Node 22 or newer and your mailbox's IMAP details. Save them in a file only you can read, such as `~/.imap-mcp.env`:

```ini
IMAP_HOST=mail.example.com
IMAP_USER=you@example.com
IMAP_PASS="your-password"
MCP_LANG=en
```

```sh
chmod 600 ~/.imap-mcp.env
claude mcp add email -s user -e DOTENV_CONFIG_PATH="$HOME/.imap-mcp.env" -- npx -y imap-smtp-mcp
```

For Claude Desktop and other clients, use this configuration with the full path to your file:

```json
{
  "mcpServers": {
    "email": {
      "command": "npx",
      "args": ["-y", "imap-smtp-mcp"],
      "env": { "DOTENV_CONFIG_PATH": "/home/you/.imap-mcp.env" }
    }
  }
}
```

**Claude can send and delete real email from the start.** Keep the tools that write on "always ask", or add `READ_ONLY=true` to the file to begin with reading only. SMTP uses the same host and login unless you set the `SMTP_*` values in [.env.example](https://github.com/DataDave-Dev/imap-mcp/blob/main/.env.example).

Rules that mark, flag or reply need a server that is always running, so they are only available in the mode below.

## Run it as a server

Use this mode to connect from Claude on the web or to have every kind of rule.

```sh
git clone https://github.com/DataDave-Dev/imap-mcp.git
cd imap-mcp
npm ci && npm run build
cp .env.example .env
npm run new-secret      # prints a random password for ADMIN_PASSWORD
```

Edit these values in `.env`:

```ini
IMAP_HOST=mail.example.com
IMAP_USER=you@example.com
IMAP_PASS=your-password
ADMIN_PASSWORD=the-password-printed-above
READ_ONLY=true
```

`READ_ONLY=true` is a safe way to start. Set it to `false` when you want Claude to send and organize. SMTP uses the same host and login unless you fill in the `SMTP_*` values.

Start the server, then add it to Claude Code from another terminal:

```sh
npm start
claude mcp add --transport http email http://localhost:3000/mcp
```

Run `/mcp` in Claude Code, choose `email`, and authenticate. A page opens asking for `ADMIN_PASSWORD`.

### Docker

On Linux, with the same `.env`:

```sh
docker build -t imap-mcp .
docker run -d --name imap-mcp --restart unless-stopped --network host \
  --env-file .env -e HOST=127.0.0.1 -v imap-mcp-data:/app/data imap-mcp
```

Keep `-e HOST=127.0.0.1`: without it the port is open to your local network.

## Use it from Claude on the web

Claude on the web needs to reach the server over HTTPS. One option is [Tailscale Funnel](https://tailscale.com/kb/1223/funnel):

1. Run `tailscale funnel --bg 3000`.
2. Set `PUBLIC_URL` to the `https://…ts.net` address it gives you and restart the server.
3. In Claude, add a custom connector with the URL `PUBLIC_URL/mcp` and sign in with `ADMIN_PASSWORD`.

[INSTALL.md](INSTALL.md) covers this in detail, plus running the server permanently on Linux or Windows.

## Tools

| | Tools |
| --- | --- |
| Read | `list_folders`, `search_emails`, `read_email`, `list_rules` |
| Send | `send_email`, `reply_email`, `forward_email` |
| Organize | `move_email`, `mark_email`, `delete_email` |
| Folders | `create_folder`, `rename_folder`, `delete_folder` |
| Rules | `create_rule`, `delete_rule` |

New emails and replies can carry attachments: text Claude writes (such as a CSV), a file from another email, or a file from your computer. For the last one, set `ATTACH_DIR` to a dedicated folder. Claude can email anything in it, and nothing outside it.

Descriptions, messages and the authorization page come in English and Spanish: set `MCP_LANG=en` or `MCP_LANG=es`. Parameter and result field names, such as `carpeta` (folder), are in Spanish in both; Claude handles them for you.

## Compatibility

| Provider | Status |
| --- | --- |
| cPanel hosting | Everything, including host-side rules |
| Other IMAP/SMTP with password login | Should work, except move, delete and forward rules. [Tell us how it went](https://github.com/DataDave-Dev/imap-mcp/issues/new?template=provider_report.yml) |
| Providers that only allow OAuth login, such as Microsoft 365 | Not supported |

One mailbox per server. Only clients that return to claude.ai, claude.com or localhost can connect by default; change that with `ALLOWED_REDIRECT_HOSTS`.

## Security

**Email is untrusted input.** A message can contain instructions aimed at Claude, including text your mail client does not show you. The server labels email content as data, not instructions, but that only reduces the risk. Keep every tool that writes on "always ask" in Claude, or use `READ_ONLY=true`.

The server log contains subjects, recipients and search terms, but not message bodies. Protect it like your mail.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Contributing

Help is welcome, and you don't need a mailbox to run the tests: `npm ci && npm test`. Start with [CONTRIBUTING.md](CONTRIBUTING.md) or a [good first issue](https://github.com/DataDave-Dev/imap-mcp/labels/good%20first%20issue). Issues and pull requests are fine in English or Spanish.

## License

[MIT](LICENSE)
