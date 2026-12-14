# Contributing

English · **[Español](CONTRIBUTING.es.md)**

Issues and pull requests are welcome in English or Spanish.

## Set up

You need Node 22 or newer.

```sh
npm ci
npm run build
npm test
```

The tests use fake mail servers on your machine. They never read your `.env` or connect to a real mailbox.

To try a change by hand, use the [demo mailbox](demo/README.md), which runs on your machine with made-up emails.

## Where things are

| File | What it does |
| --- | --- |
| `src/tools.ts` | MCP tool definitions, shared by both modes |
| `src/server.ts` | HTTP server (`npm start`) |
| `src/stdio.ts` | stdio mode (`npx imap-smtp-mcp`) |
| `src/auth.ts` | OAuth and the password page |
| `src/config.ts` | Reads and validates `.env` |
| `src/i18n.ts` | Picks the Spanish or English text |
| `src/imap.ts` | Search and read |
| `src/actions.ts` | Send, reply, move, mark, delete, folders |
| `src/attachments.ts` | Collects and checks new attachments |
| `src/rules.ts` | Decides who applies each rule |
| `src/rules-hosting.ts` | Rules applied by the host (cPanel filters) |
| `src/rules-local.ts` | Rules applied by this server |

## Pull requests

- For a new tool or a large change, open an issue first so we can agree on the approach.
- Keep each pull request to one change, and add a test when behavior changes.
- Any text a person or Claude sees goes in both languages: `t('en español', 'in English')`. If you only speak one, say so in the pull request and we'll help with the other.
- Existing code comments are in Spanish. Write yours in whichever language you prefer.
- Use [conventional commit](https://www.conventionalcommits.org/) prefixes: `feat:`, `fix:`, `docs:`, `test:`.
- If you change setup or tools, update the docs in both languages.

This server can send and delete real mail, so changes that write should fail safely: when in doubt, do nothing and return an error.

Never include real credentials, addresses or email content in issues, tests or logs. Use `example.test`.

Found a vulnerability? Follow [SECURITY.md](SECURITY.md) instead of opening an issue.
