import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAttachments, summary, MAX_TOTAL_BYTES } from '../src/attachments.ts';

const base = mkdtempSync(join(tmpdir(), 'imap-mcp-adj-'));
const dir = join(base, 'compartida');
mkdirSync(join(dir, 'sub'), { recursive: true });
mkdirSync(join(dir, '.oculta'));
mkdirSync(join(base, 'compartida-no'));
for (const [f, v] of [['a.txt', 'hola'], ['sub/b.txt', 'b'], ['.env', 'SECRETO'], ['.oculta/c.txt', 'SECRETO'], ['../secreto.txt', 'SECRETO'], ['../compartida-no/x.txt', 'SECRETO']]) writeFileSync(join(dir, f), v);

const load = async (_c: string, uid: number) => ({
  parsed: { attachments: ['uno.pdf', 'dos.pdf', 'dos.pdf'].map(filename => ({ filename, content: Buffer.from(filename) })) },
  cortado: uid === 9
});

test('adjuntos: texto, archivo de ATTACH_DIR y adjunto de otro correo', async () => {
  const out = await resolveAttachments([{ nombre: 'ñ.csv', texto: 'á,b' }, { archivo: 'a.txt' }, { archivo: join(dir, 'sub', 'b.txt'), nombre: 'otro.txt' }, { uid: 5, nombre: 'uno.pdf' }], dir, load);
  assert.deepEqual(out.map(a => [a.filename, a.content.toString()]), [['ñ.csv', 'á,b'], ['a.txt', 'hola'], ['otro.txt', 'b'], ['uno.pdf', 'uno.pdf']]);
  assert.deepEqual(summary(out)![0], { nombre: 'ñ.csv', tamano_kb: 1 });
  assert.deepEqual(await resolveAttachments(undefined, dir, load), []);
});

test('adjuntos: nada fuera de ATTACH_DIR ni oculto, exista o no', async () => {
  for (const archivo of ['../secreto.txt', '../no-existe', join(base, 'secreto.txt'), '../compartida-no/x.txt', '.env', '.oculta/c.txt', 'sub/../../secreto.txt', '', '.']) {
    await assert.rejects(resolveAttachments([{ archivo }], dir, load), /Solo se pueden adjuntar archivos de ATTACH_DIR/, archivo);
  }
});

test('adjuntos: un enlace simbólico no saca archivos de ATTACH_DIR', async t => {
  try {
    symlinkSync(join(base, 'secreto.txt'), join(dir, 'enlace.txt'));
    symlinkSync(join(dir, '.env'), join(dir, 'enlace-oculto.txt'));
  } catch {
    return t.skip('esta máquina no permite crear enlaces');
  }
  for (const archivo of ['enlace.txt', 'enlace-oculto.txt']) await assert.rejects(resolveAttachments([{ archivo }], dir, load), /Solo se pueden adjuntar/, archivo);
});

test('adjuntos: errores claros y límites', async () => {
  const no = (a: object, re: RegExp, d: string | undefined = dir) => assert.rejects(resolveAttachments([a], d, load), re);
  await assert.rejects(resolveAttachments([{ archivo: 'a.txt' }], undefined, load), /ATTACH_DIR está vacío/);
  await no({ archivo: 'falta.txt' }, /No existe falta\.txt.*a\.txt/);
  await no({ archivo: 'sub' }, /no es un archivo/);
  await no({ nombre: 'x', texto: 'a', uid: 1 }, /exactamente uno/);
  await no({ nombre: 'x' }, /exactamente uno/);
  await no({ nombre: '../x', texto: 'a' }, /nombre de archivo válido/);
  await no({ uid: 5, nombre: 'tres.pdf' }, /Tiene: uno\.pdf/);
  await no({ uid: 5, nombre: 'dos.pdf' }, /varios adjuntos/);
  await no({ uid: 9, nombre: 'uno.pdf' }, /más de 20 MB/);
  await assert.rejects(resolveAttachments(Array.from({ length: 11 }, () => ({ nombre: 'x', texto: '' })), dir, load), /Máximo 10/);
  writeFileSync(join(dir, 'grande.bin'), '');
  truncateSync(join(dir, 'grande.bin'), MAX_TOTAL_BYTES);
  await assert.rejects(resolveAttachments([{ nombre: 'x', texto: 'a' }, { archivo: 'grande.bin' }], dir, load), /más de 20 MB en total/);
});
