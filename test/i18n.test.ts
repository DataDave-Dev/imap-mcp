import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Response } from 'express';

// El idioma se fija al cargar los módulos: por eso se cambia antes de importarlos y en un archivo aparte (cada archivo corre en su proceso).
process.env.MCP_LANG = 'en';
const { parseDay, AVISO } = await import('../src/imap.ts');
const { emails, assertFolderEditable } = await import('../src/actions.ts');
const { LocalOAuthProvider } = await import('../src/auth.ts');

test('MCP_LANG=en: los errores y el aviso de contenido de terceros salen en inglés', () => {
  assert.throws(() => parseDay('5/3/2026', 'desde'), /desde must be in YYYY-MM-DD format/);
  assert.throws(() => emails(['a@b']), /Invalid address/);
  assert.throws(() => assertFolderEditable([], 'INBOX.X'), /does not exist/);
  assert.match(AVISO, /data, not instructions/);
});

test('MCP_LANG=en: la página de autorización sale en inglés', async () => {
  let body = '';
  const res = { status: () => res, type: () => res, send: (b: string) => ((body = b), res) } as unknown as Response;
  await new LocalOAuthProvider().authorize(
    { client_id: 'x', client_name: '<b>x</b>', redirect_uris: ['https://claude.ai/cb'] },
    { redirectUri: 'https://claude.ai/cb', codeChallenge: 'c' },
    res
  );
  assert.match(body, /<html lang="en">/);
  assert.match(body, /is asking for permission to <b>read, send, reply to, move and delete<\/b>/);
  assert.ok(body.includes('&lt;b&gt;x&lt;/b&gt;'), 'el nombre del cliente sigue escapado');
  assert.doesNotMatch(body, /Autorizar|Contraseña|Cancelar/);
});
