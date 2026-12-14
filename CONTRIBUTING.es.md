# Contribuir

Español · **[English](CONTRIBUTING.md)**

Issues y pull requests son bienvenidos en español o en inglés.

## Preparar el proyecto

Necesitas Node 22 o más nuevo.

```sh
npm ci
npm run build
npm test
```

Las pruebas usan servidores de correo falsos en tu máquina. Nunca leen tu `.env` ni se conectan a un buzón real.

Para probar un cambio a mano usa el [buzón de demostración](demo/README.md), que corre en tu máquina con correos inventados.

## Dónde está cada cosa

| Archivo | Qué hace |
| --- | --- |
| `src/tools.ts` | Herramientas MCP, iguales en los dos modos |
| `src/server.ts` | Servidor HTTP (`npm start`) |
| `src/stdio.ts` | Modo stdio (`npx imap-smtp-mcp`) |
| `src/auth.ts` | OAuth y página de contraseña |
| `src/config.ts` | Lee y valida `.env` |
| `src/i18n.ts` | Elige entre los textos en español y en inglés |
| `src/imap.ts` | Buscar y leer |
| `src/actions.ts` | Enviar, contestar, mover, marcar, borrar y carpetas |
| `src/attachments.ts` | Reúne y revisa los adjuntos nuevos |
| `src/rules.ts` | Decide quién aplica cada regla |
| `src/rules-hosting.ts` | Reglas que aplica el hosting (filtros de cPanel) |
| `src/rules-local.ts` | Reglas que aplica este servidor |

## Pull requests

- Para una herramienta nueva o un cambio grande, abre primero un issue para acordar el enfoque.
- Un solo cambio por pull request, con una prueba si cambia el comportamiento.
- Todo texto que vea una persona o Claude va en los dos idiomas: `t('en español', 'in English')`. Si solo dominas uno, dilo en el pull request y te ayudamos con el otro.
- Los comentarios del código están en español; escribe los tuyos en el idioma que prefieras.
- Usa prefijos de [commits convencionales](https://www.conventionalcommits.org/es/): `feat:`, `fix:`, `docs:`, `test:`.
- Si cambias la instalación o las herramientas, actualiza los documentos en los dos idiomas.

Este servidor puede enviar y borrar correo real, así que lo que escribe debe fallar de forma segura: ante la duda, no hacer nada y devolver un error.

Nunca pongas credenciales, direcciones ni contenido de correos reales en issues, pruebas o logs. Usa `example.test`.

¿Encontraste una vulnerabilidad? Sigue [SECURITY.es.md](SECURITY.es.md) en vez de abrir un issue.
