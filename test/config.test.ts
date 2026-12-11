import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { config, bool } from '../src/config.ts';

test('REG: la configuración carga con el entorno de prueba y conserva los valores por defecto', () => {
  assert.equal(config.readOnly, false); // D-1
  assert.equal(config.saveSent, true);
  assert.equal(config.imap.rejectUnauthorized, true);
  assert.equal(config.smtp.secure, true); // 465 por defecto
  assert.equal(config.smtp.host, '127.0.0.1'); // hereda de IMAP
  assert.equal(config.mcpUrl, 'https://mcp.example.test/mcp');
  assert.deepEqual(config.allowedRedirectHosts, ['claude.ai', 'claude.com', 'localhost', '127.0.0.1']);
});

test('P-09: bool acepta las formas conocidas de verdadero y falso', () => {
  for (const v of [undefined, '', '   ']) assert.equal(bool.parse(v), undefined);
  for (const v of ['1', ' TRUE ', 'Sí', 'si', 'yes', 'on']) assert.equal(bool.parse(v), true, v);
  for (const v of ['0', 'no', 'off', 'False']) assert.equal(bool.parse(v), false, v);
});

test('P-09: bool rechaza un valor desconocido en vez de tomarlo como false', () => {
  for (const v of ['treu', 'verdadero', 'y']) {
    const r = bool.safeParse(v);
    assert.equal(r.success, false, v);
    assert.match(r.error!.issues[0].message, /Usa true o false/);
  }
});
