import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import type { ImapFlow, MessageStructureObject } from 'imapflow';
import { config } from '../src/config.ts';
import { parseDay, hasAttachments, isTruncated, loadMessage, checkImap, searchMessages, MAX_SOURCE_BYTES } from '../src/imap.ts';

// Par de llaves desechable, generado solo para el servidor IMAP falso de estas pruebas (CN=imap-falso.example.test).
// No es un secreto: no protege nada y no se usa fuera de este archivo.
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgwxbTALm09IDciIh1
7ZqAM2VdP6Y9v9sOuRi48UZvU12hRANCAAQbkn1FZgSX3a7Ky/1Dq/XbrjHiGEgq
uOkLdx9DnjKSWCcBIO5+iGFMOqgkVQxWVH8cSgswL/PWcWH4cYTyS2/b
-----END PRIVATE KEY-----`;
const CERT = `-----BEGIN CERTIFICATE-----
MIIBmjCCAUGgAwIBAgIUGRT8qfpJJ47sRCccDzsLVU/Ts50wCgYIKoZIzj0EAwIw
IjEgMB4GA1UEAwwXaW1hcC1mYWxzby5leGFtcGxlLnRlc3QwIBcNMjYxMjExMTU0
OTQyWhgPMjEyNjExMTcxNTQ5NDJaMCIxIDAeBgNVBAMMF2ltYXAtZmFsc28uZXhh
bXBsZS50ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEG5J9RWYEl92uysv9
Q6v1264x4hhIKrjpC3cfQ54yklgnASDufohhTDqoJFUMVlR/HEoLMC/z1nFh+HGE
8ktv26NTMFEwHQYDVR0OBBYEFFWFKz3kCUOnDrlkxOP7XTJ4IdkuMB8GA1UdIwQY
MBaAFFWFKz3kCUOnDrlkxOP7XTJ4IdkuMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZI
zj0EAwIDRwAwRAIgdPU12mheuJcjvXLhV8pS33SziOcftxT0T0WSoMVDxaUCIAuM
oh6BdP3azN/HEOgQ7DR8/wI6nN8MYwDoa4q8kIXC
-----END CERTIFICATE-----`;

type Reply = (tag: string, socket: net.Socket, raw: net.Socket) => void;

/** Servidor IMAP falso en un puerto libre. `on` decide qué contestar a cada comando; lo demás recibe OK. */
async function fakeImap(opts: { secure: boolean; on?: Record<string, Reply> }, run: (seen: string[]) => Promise<void>) {
  const seen: string[] = [];
  const open = new Set<net.Socket>();
  const server = net.createServer(raw => {
    open.add(raw);
    const socket = opts.secure ? new tls.TLSSocket(raw, { isServer: true, key: KEY, cert: CERT }) : raw;
    socket.on('error', () => {});
    socket.write('* OK listo\r\n');
    let buf = '';
    socket.on('data', d => {
      buf += d;
      for (let i; (i = buf.indexOf('\r\n')) >= 0; buf = buf.slice(i + 2)) {
        const line = buf.slice(0, i);
        seen.push(line);
        const [tag, cmd, sub] = line.split(' ');
        const name = (cmd.toUpperCase() === 'UID' ? `UID ${sub}` : cmd).toUpperCase();
        if (opts.on?.[name]) opts.on[name](tag, socket, raw);
        else if (name === 'CAPABILITY') socket.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK\r\n`);
        else if (name === 'EXAMINE') socket.write(`* 0 EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n* OK [UIDNEXT 1] ok\r\n${tag} OK [READ-ONLY] ok\r\n`);
        else if (name === 'LOGOUT') socket.end(`* BYE\r\n${tag} OK\r\n`);
        else socket.write(`${tag} OK\r\n`);
      }
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const before = { ...config.imap };
  Object.assign(config.imap, { port: (server.address() as net.AddressInfo).port, secure: opts.secure, rejectUnauthorized: false });
  try {
    await run(seen);
  } finally {
    Object.assign(config.imap, before);
    for (const s of open) s.destroy();
    await new Promise(r => server.close(r));
  }
}

test('REG: parseDay construye la fecha en UTC y rechaza otros formatos', () => {
  assert.equal(parseDay('2026-03-05', 'desde').toISOString(), '2026-03-05T00:00:00.000Z');
  assert.throws(() => parseDay('5/3/2026', 'desde'), /desde debe ir como AAAA-MM-DD/);
});

const part = (p: Partial<MessageStructureObject>) => ({ type: 'application/pdf', ...p }) as MessageStructureObject;
const multi = (...childNodes: MessageStructureObject[]) => part({ type: 'multipart/mixed', childNodes });
const text = part({ type: 'text/plain' });

test('P-08: hasAttachments reconoce adjuntos con y sin Content-Disposition', () => {
  assert.equal(hasAttachments(undefined), false);
  assert.equal(hasAttachments(text), false);
  assert.equal(hasAttachments(multi(text, part({ type: 'text/html' }))), false);
  assert.equal(hasAttachments(part({ disposition: 'attachment' })), true);
  assert.equal(hasAttachments(part({ disposition: 'inline', dispositionParameters: { filename: 'x.pdf' } })), true);
  assert.equal(hasAttachments(part({ parameters: { name: 'x.pdf' } })), true);
  assert.equal(hasAttachments(multi(text, multi(text, part({ disposition: 'ATTACHMENT' })))), true);
  assert.equal(hasAttachments(part({ type: 'message/rfc822', disposition: 'attachment', childNodes: [text] })), true);
});

test('REG: hasAttachments no cuenta una imagen incrustada en el cuerpo', () => {
  const logo = part({ type: 'image/png', disposition: 'inline', id: '<logo@x>', dispositionParameters: { filename: 'logo.png' } });
  assert.equal(hasAttachments(logo), false);
  assert.equal(hasAttachments(multi(text, logo)), false);
});

test('P-06: isTruncated solo es verdadero si el correo pesa más que el límite', () => {
  assert.equal(isTruncated(MAX_SOURCE_BYTES + 1, MAX_SOURCE_BYTES), true);
  assert.equal(isTruncated(MAX_SOURCE_BYTES, MAX_SOURCE_BYTES), false);
  assert.equal(isTruncated(undefined, MAX_SOURCE_BYTES), false);
});

const RAW = Buffer.from('From: a@example.test\r\nTo: yo@example.test\r\nSubject: Hola\r\n\r\nTexto\r\n');
const fetchClient = (msg: unknown) => ({ fetchOne: async () => msg }) as unknown as ImapFlow;

test('P-06: loadMessage marca como cortado el correo que pesa más que lo descargado', async () => {
  const big = await loadMessage(fetchClient({ source: RAW, size: MAX_SOURCE_BYTES + 1, flags: new Set(['\\Seen']) }), 7, 'INBOX');
  assert.equal(big.cortado, true);
  assert.equal(big.parsed.subject, 'Hola');
  assert.equal(big.flags?.has('\\Seen'), true);
  const small = await loadMessage(fetchClient({ source: RAW, size: RAW.length }), 7, 'INBOX');
  assert.equal(small.cortado, false);
});

test('P-06: loadMessage lanza si el correo no existe', async () => {
  await assert.rejects(loadMessage(fetchClient(false), 7, 'INBOX'), /No encontré el correo con uid 7 en INBOX/);
});

test('REG: checkImap contra un servidor sano devuelve el total de INBOX', async () => {
  const on = { STATUS: (tag: string, s: net.Socket) => s.write(`* STATUS INBOX (MESSAGES 3)\r\n${tag} OK\r\n`) };
  await fakeImap({ secure: true, on }, async seen => {
    assert.equal(await checkImap(), 'INBOX con 3 correos');
    assert.ok(seen.some(l => / LOGIN /.test(l)));
  });
});

test('P-03: un corte de conexión a media sesión rechaza la llamada y no tumba el proceso', async () => {
  await fakeImap({ secure: true, on: { STATUS: (_tag, _s, raw) => raw.resetAndDestroy() } }, async seen => {
    await assert.rejects(checkImap(), { code: 'ECONNRESET' });
    assert.ok(seen.some(l => / STATUS /.test(l)), 'el corte ocurrió después de iniciar sesión');
  });
});

test('P-03: el proceso sigue vivo después del corte y un rechazo a STATUS no se reporta como "IMAP OK"', async () => {
  await fakeImap({ secure: true, on: { STATUS: (tag, s) => s.write(`${tag} BAD no se puede\r\n`) } }, async () => {
    await assert.rejects(checkImap(), /no respondió a STATUS/);
  });
});

test('P-04: sin STARTTLS la conexión se rechaza y la contraseña no sale en claro', async () => {
  await fakeImap({ secure: false }, async seen => {
    await assert.rejects(checkImap(), /STARTTLS/);
    assert.ok(seen.length > 0, 'el cliente llegó a hablar con el servidor');
    assert.ok(!seen.some(l => /LOGIN|AUTHENTICATE|SECRETO/i.test(l)), seen.join(' | '));
  });
});

test('P-12: una búsqueda rechazada por el servidor es un error, no "0 coincidencias"', async () => {
  await fakeImap({ secure: true, on: { 'UID SEARCH': (tag, s) => s.write(`${tag} NO busqueda rechazada\r\n`) } }, async seen => {
    await assert.rejects(searchMessages({ carpeta: 'INBOX', limite: 20 }), /rechazó la búsqueda/);
    assert.ok(seen.some(l => / UID SEARCH /.test(l)));
  });
});
