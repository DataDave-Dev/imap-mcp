# Security

English · **[Español](SECURITY.es.md)**

Please don't open a public issue for a vulnerability. [Report it privately](https://github.com/DataDave-Dev/imap-mcp/security/advisories/new) with the steps to reproduce it and what an attacker could do. English or Spanish is fine.

Fixes go into the latest version only.

## Known limit

Email can carry instructions aimed at the model (prompt injection). The server labels email content as untrusted, but it cannot stop this completely. A message that merely tries to persuade the model is a known risk. A way around a server-side control, such as `READ_ONLY`, `FORWARD_RULE_ALLOW`, OAuth or the folder deletion check, is a vulnerability.
