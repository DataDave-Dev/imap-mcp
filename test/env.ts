// Se importa en la primera línea de cada archivo de pruebas, antes que cualquier módulo de src/.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DOTENV_CONFIG_PATH = join(tmpdir(), 'no-existe.env'); // que dotenv no cargue el .env real
Object.assign(process.env, {
  MCP_LANG: 'es',
  IMAP_HOST: '127.0.0.1',
  IMAP_PORT: '1',
  IMAP_USER: 'yo@example.test',
  IMAP_PASS: 'SECRETO',
  PUBLIC_URL: 'https://mcp.example.test',
  ADMIN_PASSWORD: 'contraseña-de-prueba-1234',
  DATA_DIR: mkdtempSync(join(tmpdir(), 'imap-mcp-'))
});
