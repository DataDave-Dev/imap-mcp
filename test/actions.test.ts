import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import type { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from '../src/config.ts';
import { emails, existingUids, missing, assertSafeExpunge, replySubject, replyRecipients, checkSmtp } from '../src/actions.ts';

const ME = 'yo@example.test';

test('REG: emails valida la forma de cada dirección y quita vacíos', () => {
  assert.deepEqual(emails([' a@b.co ', '', 'Juan <a@b.co>']), ['a@b.co', 'Juan <a@b.co>']);
  assert.deepEqual(emails(undefined), []);
  for (const bad of ['a@b', 'a b@c.d', 'a@b.co\nBcc: x@y.zz']) assert.throws(() => emails([bad]), /Dirección no válida/, bad);
});

const searchClient = (result: unknown, calls: unknown[] = []) =>
  ({ search: async (...args: unknown[]) => (calls.push(args), result) }) as unknown as ImapFlow;

test('P-07: existingUids devuelve solo los uid que el servidor confirma', async () => {
  const calls: unknown[] = [];
  const found = await existingUids(searchClient([5], calls), [5, 99], 'INBOX');
  assert.deepEqual(found, [5]);
  assert.deepEqual(calls, [[{ uid: '5,99' }, { uid: true }]]);
  assert.deepEqual(missing([5, 99], found), [99]);
  assert.equal(missing([5], found), undefined);
});

test('P-07: existingUids lanza si ningún uid existe o si el servidor rechaza la consulta', async () => {
  await assert.rejects(existingUids(searchClient([]), [99], 'INBOX'), /Ninguno de esos uid existe en INBOX/);
  await assert.rejects(existingUids(searchClient(false), [5], 'INBOX'), /rechazó la consulta/);
});

const caps = (...names: string[]) => ({ capabilities: new Map(names.map(n => [n, true])) }) as unknown as ImapFlow;

test('P-14: assertSafeExpunge se niega a mover o borrar sin UIDPLUS ni MOVE', () => {
  assert.throws(() => assertSafeExpunge(caps(), true), /no soporta UIDPLUS ni MOVE/);
  assert.throws(() => assertSafeExpunge(caps(), false), /no soporta UIDPLUS ni MOVE/);
  assert.doesNotThrow(() => assertSafeExpunge(caps('MOVE'), true));
  assert.throws(() => assertSafeExpunge(caps('MOVE'), false), /UIDPLUS/);
  assert.doesNotThrow(() => assertSafeExpunge(caps('UIDPLUS'), true));
  assert.doesNotThrow(() => assertSafeExpunge(caps('UIDPLUS'), false));
});

test('P-16: replySubject antepone "Re:" salvo que ya sea una respuesta', () => {
  assert.equal(replySubject('Hola'), 'Re: Hola');
  assert.equal(replySubject('RE: Hola'), 'RE: Hola');
  assert.equal(replySubject('RV: Hola'), 'Re: RV: Hola');
  assert.equal(replySubject(undefined), 'Re: ');
});

const mail = (headers: string) => simpleParser(`${headers}\r\nSubject: x\r\n\r\ncuerpo\r\n`);

test('P-17: contestar un correo ajeno va al remitente o a su Reply-To', async () => {
  const ajeno = await mail(`From: Juan <juan@example.test>\r\nTo: ${ME}, otra@example.test\r\nCc: copia@example.test`);
  assert.deepEqual(replyRecipients(ajeno, ME), { to: ['juan@example.test'], cc: [] });
  assert.deepEqual(replyRecipients(ajeno, ME, true), { to: ['juan@example.test'], cc: ['otra@example.test', 'copia@example.test'] });
  const conReplyTo = await mail(`From: juan@example.test\r\nReply-To: ventas@example.test\r\nTo: ${ME}`);
  assert.deepEqual(replyRecipients(conReplyTo, ME).to, ['ventas@example.test']);
});

test('P-17: contestar un correo propio va a sus destinatarios, no a uno mismo', async () => {
  const propio = await mail(`From: Yo <${ME.toUpperCase()}>\r\nTo: juan@example.test, ${ME}\r\nCc: copia@example.test, juan@example.test, ${ME}, copia@example.test`);
  assert.deepEqual(replyRecipients(propio, ME), { to: ['juan@example.test'], cc: [] });
  assert.deepEqual(replyRecipients(propio, ME, true), { to: ['juan@example.test'], cc: ['copia@example.test'] });
});

test('P-04: SMTP sin STARTTLS se rechaza y no se manda la contraseña', async () => {
  const seen: string[] = [];
  const server = net.createServer(socket => {
    socket.on('error', () => {});
    socket.write('220 falso ESMTP\r\n');
    socket.on('data', d => {
      for (const line of String(d).split('\r\n').filter(Boolean)) {
        seen.push(line);
        if (/^EHLO/i.test(line)) socket.write('250-falso\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^STARTTLS/i.test(line)) socket.write('502 no disponible\r\n');
        else if (/^QUIT/i.test(line)) socket.end('221 adios\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  Object.assign(config.smtp, { port: (server.address() as net.AddressInfo).port, secure: false });
  try {
    await assert.rejects(checkSmtp());
    assert.ok(seen.some(l => /^EHLO/i.test(l)), 'el cliente llegó a hablar con el servidor');
    assert.ok(!seen.some(l => /^AUTH/i.test(l)), seen.join(' | '));
  } finally {
    await new Promise(r => server.close(r));
  }
});
