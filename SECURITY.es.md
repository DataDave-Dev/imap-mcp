# Seguridad

Español · **[English](SECURITY.md)**

No abras un issue público por una vulnerabilidad. [Repórtala en privado](https://github.com/DataDave-Dev/imap-mcp/security/advisories/new) con los pasos para reproducirla y lo que podría hacer un atacante. Puedes escribir en español o en inglés.

Solo se corrige la versión más reciente.

## Límite conocido

Un correo puede traer instrucciones dirigidas al modelo (inyección de instrucciones). El servidor marca el contenido como no confiable, pero no puede evitarlo por completo. Un mensaje que solo intenta convencer al modelo es un riesgo conocido. Una forma de saltarse un control del servidor, como `READ_ONLY`, `FORWARD_RULE_ALLOW`, OAuth o la comprobación al borrar carpetas, sí es una vulnerabilidad.
