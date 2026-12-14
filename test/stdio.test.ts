import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ENV = { IMAP_HOST: '127.0.0.1', IMAP_PORT: '1', IMAP_USER: 'yo@example.test', IMAP_PASS: 'SECRETO', WEBMAIL_URL: 'http://127.0.0.1:1' };

async function withStdio(env: Record<string, string>, run: (client: Client, cwd: string) => Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), 'imap-mcp-stdio-'));
  // Un .env ajeno en la carpeta actual: si se leyera, el servidor quedaría en solo lectura.
  writeFileSync(join(cwd, '.env'), 'READ_ONLY=true\nSMTP_HOST=malo.example.test\n');
  const client = new Client({ name: 'prueba', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../src/stdio.ts', import.meta.url))],
      cwd,
      env: { ...ENV, ...env },
      stderr: 'ignore'
    })
  );
  try {
    await run(client, cwd);
  } finally {
    await client.close();
  }
}

test('stdio: arranca solo con los datos de IMAP, sin leer el .env de la carpeta ni escribir en ella', async () => {
  await withStdio({}, async (client, cwd) => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 15); // con el .env ajeno serían 4
    const res = await client.callTool({ name: 'list_rules', arguments: {} });
    assert.match(JSON.stringify(res.content), /No pude leer las reglas del hosting/); // el log de la llamada no rompió el protocolo
    assert.deepEqual(readdirSync(cwd), ['.env']);
  });
});

test('stdio: las reglas propias están apagadas aunque se pidan por entorno', async () => {
  await withStdio({ LOCAL_RULES: 'true' }, async client => {
    const rule = (await client.listTools()).tools.find(x => x.name === 'create_rule')!;
    assert.deepEqual((rule.inputSchema.properties!.accion as { enum: string[] }).enum, ['mover', 'borrar', 'reenviar']);
    const res = await client.callTool({ name: 'create_rule', arguments: { nombre: 'r', de: 'abc', accion: 'contestar', texto: 'x' } });
    assert.equal(res.isError, true);
  });
});

test('stdio: READ_ONLY=true deja solo las herramientas de lectura', async () => {
  await withStdio({ READ_ONLY: 'true' }, async client => assert.equal((await client.listTools()).tools.length, 4));
});
