import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ImapFlow, ListResponse } from 'imapflow';
import { config } from '../src/config.ts';
import { folderName, assertFolderEditable, deleteFolderOn, renameFolderOn, createFolder, renameFolder, deleteFolder } from '../src/actions.ts';

const box = (path: string, extra: Partial<ListResponse> = {}, d = '.') =>
  ({ path, name: path.split(d).pop(), parentPath: path.split(d).slice(0, -1).join(d), delimiter: d, subscribed: true, ...extra }) as ListResponse;

const PREFIX = 'INBOX.';
const BOXES = [
  box('INBOX'),
  box('INBOX.Sent'), // sin bandera de uso especial: se protege por nombre
  box('INBOX.Trash', { specialUse: '\\Trash' }),
  box('INBOX.Deleted Items'), // la que crea Outlook; la bandera \Trash ya se la llevó INBOX.Trash
  box('INBOX.Borradores', { specialUse: '\\Drafts' }),
  box('INBOX.Clientes'),
  box('INBOX.Clientes.Acme'),
  box('INBOX.Clientes.Acme.2026', { subscribed: false }),
  box('INBOX.Facturas'),
  box('INBOX.Basura'),
  box('INBOX.Correo'),
  box('INBOX.Correo.Junk E-mail')
];

test('folderName recorta y rechaza nombres vacíos, enormes o con saltos de línea', () => {
  assert.equal(folderName('  INBOX.Facturas '), 'INBOX.Facturas');
  for (const bad of ['', '   ', 'a\r\nb', 'a\u0000b', 'x'.repeat(201)]) assert.throws(() => folderName(bad), /Nombre de carpeta no válido/, JSON.stringify(bad));
});

test('assertFolderEditable devuelve la carpeta del usuario, con o sin el prefijo del servidor', () => {
  assert.equal(assertFolderEditable(BOXES, 'INBOX.Facturas', PREFIX).path, 'INBOX.Facturas');
  assert.equal(assertFolderEditable(BOXES, 'Facturas', PREFIX).path, 'INBOX.Facturas');
});

test('assertFolderEditable manda a list_folders si la carpeta no existe', () => {
  assert.throws(() => assertFolderEditable(BOXES, 'INBOX.NoExiste', PREFIX), /No existe la carpeta INBOX\.NoExiste.*list_folders/);
});

test('assertFolderEditable protege la entrada, las de uso especial y las de nombre conocido con cualquier prefijo o separador', () => {
  for (const p of ['INBOX', 'inbox', 'INBOX.Sent', 'INBOX.Trash', 'INBOX.Deleted Items', 'INBOX.Borradores', 'INBOX.Correo.Junk E-mail'])
    assert.throws(() => assertFolderEditable(BOXES, p, PREFIX), /carpeta del sistema/, p);
  const conBarra = [box('Correo/Sent Items', {}, '/'), box('Correo/Pagos', {}, '/')];
  assert.throws(() => assertFolderEditable(conBarra, 'Correo/Sent Items'), /carpeta del sistema/);
  assert.equal(assertFolderEditable(conBarra, 'Correo/Pagos').path, 'Correo/Pagos');
});

test('assertFolderEditable protege SENT_FOLDER y TRASH_FOLDER aunque vengan sin prefijo o con otras mayúsculas', () => {
  const antes = { sentFolder: config.sentFolder, trashFolder: config.trashFolder };
  try {
    for (const valor of ['INBOX.Basura', 'Basura', 'basura']) {
      Object.assign(config, { sentFolder: undefined, trashFolder: valor });
      assert.throws(() => assertFolderEditable(BOXES, 'INBOX.Basura', PREFIX), /carpeta del sistema/, `TRASH_FOLDER=${valor}`);
      Object.assign(config, { sentFolder: valor, trashFolder: undefined });
      assert.throws(() => assertFolderEditable(BOXES, 'INBOX.Basura', PREFIX), /carpeta del sistema/, `SENT_FOLDER=${valor}`);
    }
  } finally {
    Object.assign(config, antes);
  }
});

function folderClient(opts: { messages?: number | false; subscribeOk?: boolean } = {}) {
  const { messages = 7, subscribeOk = true } = opts;
  const calls: string[] = [];
  const client = {
    namespace: { prefix: PREFIX, delimiter: '.' },
    list: async () => BOXES,
    status: async (path: string) => (calls.push(`status ${path}`), messages === false ? false : { path, messages }),
    mailboxDelete: async (path: string) => (calls.push(`delete ${path}`), { path }),
    mailboxRename: async (path: string, to: string) => (calls.push(`rename ${path} -> ${to}`), { path, newPath: to.startsWith(PREFIX) ? to : PREFIX + to }),
    mailboxSubscribe: async (path: string) => (calls.push(`sub ${path}`), subscribeOk),
    mailboxUnsubscribe: async (path: string) => (calls.push(`unsub ${path}`), true)
  } as unknown as ImapFlow;
  return { client, calls };
}

test('deleteFolderOn sin confirmar no borra y dice cuántos correos se perderían', async () => {
  const { client, calls } = folderClient();
  const res = await deleteFolderOn(client, { carpeta: 'INBOX.Facturas' });
  assert.equal(res.borrada, false);
  assert.equal(res.borrada === false && res.correos, 7);
  assert.match(res.borrada === false ? res.aviso : '', /confirmar: true y correos_esperados: 7/);
  assert.deepEqual(calls, ['status INBOX.Facturas']);
});

test('deleteFolderOn con confirmar y el conteo correcto borra una vez, quita la suscripción y reporta lo borrado', async () => {
  const { client, calls } = folderClient();
  assert.deepEqual(await deleteFolderOn(client, { carpeta: 'INBOX.Facturas', confirmar: true, correos_esperados: 7 }), {
    borrada: true,
    carpeta: 'INBOX.Facturas',
    correos_borrados: 7
  });
  assert.deepEqual(calls, ['status INBOX.Facturas', 'delete INBOX.Facturas', 'unsub INBOX.Facturas']);
});

test('deleteFolderOn no borra si se confirma sin conteo o con un conteo que ya no coincide', async () => {
  const { client, calls } = folderClient();
  await assert.rejects(deleteFolderOn(client, { carpeta: 'INBOX.Facturas', confirmar: true }), /tiene 7 correos y se esperaban sin indicar/);
  await assert.rejects(deleteFolderOn(client, { carpeta: 'INBOX.Facturas', confirmar: true, correos_esperados: 5 }), /tiene 7 correos y se esperaban 5/);
  assert.ok(!calls.some(c => c.startsWith('delete')), calls.join(' | '));
});

test('deleteFolderOn se niega si la carpeta tiene subcarpetas (a cualquier nivel) o es del sistema, aunque se confirme', async () => {
  const { client, calls } = folderClient();
  await assert.rejects(deleteFolderOn(client, { carpeta: 'INBOX.Clientes', confirmar: true, correos_esperados: 7 }), /subcarpetas.*INBOX\.Clientes\.Acme, INBOX\.Clientes\.Acme\.2026/);
  await assert.rejects(deleteFolderOn(client, { carpeta: 'INBOX.Deleted Items', confirmar: true, correos_esperados: 7 }), /carpeta del sistema/);
  assert.deepEqual(calls, []);
});

test('deleteFolderOn no borra si el servidor no dice cuántos correos hay', async () => {
  const { client, calls } = folderClient({ messages: false });
  await assert.rejects(deleteFolderOn(client, { carpeta: 'INBOX.Facturas', confirmar: true, correos_esperados: 7 }), /no dijo cuántos correos/);
  assert.deepEqual(calls, ['status INBOX.Facturas']);
});

test('renameFolderOn renombra y pasa las suscripciones de la carpeta y sus subcarpetas suscritas', async () => {
  const { client, calls } = folderClient();
  assert.deepEqual(await renameFolderOn(client, 'INBOX.Clientes', 'INBOX.Cuentas'), { de: 'INBOX.Clientes', a: 'INBOX.Cuentas', aviso: undefined });
  assert.deepEqual(calls, [
    'rename INBOX.Clientes -> INBOX.Cuentas',
    'unsub INBOX.Clientes',
    'sub INBOX.Cuentas',
    'unsub INBOX.Clientes.Acme',
    'sub INBOX.Cuentas.Acme'
  ]);
});

test('renameFolderOn avisa si renombró pero no pudo suscribir la carpeta nueva', async () => {
  const { client } = folderClient({ subscribeOk: false });
  assert.match((await renameFolderOn(client, 'INBOX.Facturas', 'Pagos')).aviso!, /no se pudo suscribir INBOX\.Pagos/);
});

test('renameFolderOn se niega con carpetas del sistema, inexistentes, destinos ocupados o dentro de una del sistema', async () => {
  const { client, calls } = folderClient();
  await assert.rejects(renameFolderOn(client, 'INBOX.Sent', 'INBOX.Otra'), /carpeta del sistema/);
  await assert.rejects(renameFolderOn(client, 'INBOX.NoExiste', 'INBOX.Otra'), /No existe la carpeta/);
  await assert.rejects(renameFolderOn(client, 'INBOX.Correo', 'INBOX.Otra'), /contiene INBOX\.Correo\.Junk E-mail/);
  await assert.rejects(renameFolderOn(client, 'INBOX.Facturas', 'Clientes'), /Ya existe una carpeta INBOX\.Clientes/);
  await assert.rejects(renameFolderOn(client, 'INBOX.Facturas', 'INBOX.Trash.Facturas'), /dentro de INBOX\.Trash/);
  await assert.rejects(renameFolderOn(client, 'INBOX.Facturas', '  '), /Nombre de carpeta no válido/);
  assert.deepEqual(calls, []);
});

test('READ_ONLY bloquea crear, renombrar y borrar carpetas antes de conectar', async () => {
  config.readOnly = true;
  try {
    await assert.rejects(createFolder({ carpeta: 'INBOX.Nueva' }), /solo lectura/);
    await assert.rejects(renameFolder({ carpeta: 'INBOX.Facturas', nuevo_nombre: 'INBOX.Pagos' }), /solo lectura/);
    await assert.rejects(deleteFolder({ carpeta: 'INBOX.Facturas', confirmar: true, correos_esperados: 0 }), /solo lectura/);
  } finally {
    config.readOnly = false;
  }
});
