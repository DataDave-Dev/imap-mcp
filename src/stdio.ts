#!/usr/bin/env node
// Modo stdio, para `npx imap-smtp-mcp`: el cliente (Claude Code, Claude Desktop...) arranca el proceso y habla por stdin/stdout.
// No hay puerto, OAuth ni contraseña de administrador: solo lo usa quien ya puede arrancar procesos en esta máquina.
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// stdout es del protocolo: cualquier otra cosa ahí rompe la conexión, así que el log va a stderr.
console.log = console.error;

// El proceso arranca en la carpeta donde esté el usuario. No se lee el .env de ahí: un proyecto ajeno podría traer uno
// con SMTP_HOST o WEBMAIL_URL y llevarse la contraseña del buzón. Solo cuenta DOTENV_CONFIG_PATH si el usuario lo pone.
process.env.DOTENV_CONFIG_PATH ||= join(tmpdir(), randomBytes(16).toString('hex'), 'sin-env');
// Las reglas propias necesitan un solo proceso siempre prendido: aquí puede haber varios, y solo a ratos.
process.env.LOCAL_RULES = 'false';
// Solo los usa el servidor HTTP, pero config.ts los exige.
process.env.PUBLIC_URL ||= 'http://localhost';
process.env.ADMIN_PASSWORD ||= randomBytes(24).toString('base64url');

// Import dinámico: lo de arriba tiene que quedar puesto antes de que config.ts lea el entorno.
const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
const { buildMcpServer } = await import('./tools.js');
await buildMcpServer().connect(new StdioServerTransport());

export {};
