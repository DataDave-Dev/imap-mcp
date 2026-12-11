import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ImapFlow } from 'imapflow';
import MailComposer from 'nodemailer/lib/mail-composer';
import { simpleParser, type ParsedMail } from 'mailparser';
import { autoReplyMail, isOwnAutoReplyId } from '../src/actions.ts';
import { RuleStore, matches, autoReplyBlock, runRulesOn, addRule, removeRule, tick, MAX_RULES, MAX_REPLIES_PER_HOUR, type NewRule } from '../src/rules-local.ts';

const ME = 'yo@example.test';
const HORA = 60 * 60 * 1000;
const newStore = () => new RuleStore(mkdtempSync(join(tmpdir(), 'reglas-')));
const head = (extra = '', from = 'Juan <juan@cliente.test>', to = ME) => `From: ${from}\r\nTo: ${to}\r\nSubject: Factura 123\r\nMessage-ID: <m1@cliente.test>\r\n${extra}\r\n`;
const mail = (extra = '', from?: string, to?: string) => simpleParser(head(extra, from, to));
const cursor = async () => ({ uidValidity: '1', lastUid: 10 });
const regla = (accion: NewRule['accion'], extra: Partial<NewRule> = {}): NewRule => ({ nombre: `r-${accion}`, de: 'cliente.test', accion, texto: accion === 'contestar' ? 'Recibido.' : undefined, ...extra });

test('matches exige todas las condiciones dadas, sin distinguir mayúsculas, y mira direcciones, no nombres', () => {
  const m = { de: ['juan@cliente.test'], para: [ME, 'copia@otro.test'], asunto: 'Factura 123' };
  assert.ok(matches({ de: 'CLIENTE.test' }, m));
  assert.ok(matches({ de: 'juan', asunto: 'factura', para: 'copia@' }, m));
  assert.ok(!matches({ de: 'juan', asunto: 'cotización' }, m));
  assert.ok(!matches({ para: 'nadie@' }, m));
});

test('un nombre visible que imita una dirección no cumple la condición "de"', async () => {
  const s = newStore();
  await addRule(s, regla('destacar'), cursor);
  const { client, calls } = inbox({ 11: head('', '"juan@cliente.test" <malo@otro.test>') });
  await runRulesOn(client, s, sender().send);
  assert.deepEqual(calls, []);
});

test('autoReplyBlock deja contestar a un correo normal de una persona', async () => {
  assert.equal(autoReplyBlock(await mail(), ME), undefined);
  assert.equal(autoReplyBlock(await mail('Auto-Submitted: no\r\n'), ME), undefined);
  assert.equal(autoReplyBlock(await mail('X-Auto-Response-Suppress: DR, RN, NRN\r\n'), ME), undefined, 'Exchange lo pone en correo normal');
  assert.equal(autoReplyBlock(await mail('', 'ana@casino-reply.test'), ME), undefined, 'el dominio no cuenta, solo la parte local');
  assert.equal(autoReplyBlock(await mail('', undefined, `otra@example.test, ${ME.toUpperCase()}`), ME), undefined);
});

test('autoReplyBlock frena autorespondedores, listas, masivos, rebotes, no-reply, la propia cuenta y lo no dirigido a la cuenta', async () => {
  const casos: [string, string?, string?][] = [
    ['Auto-Submitted: auto-replied\r\n'],
    ['Auto-Submitted: auto-generated\r\n'],
    ['Precedence: bulk\r\n'],
    ['Precedence: list\r\n'],
    ['Precedence: junk\r\n'],
    ['Precedence: auto_reply\r\n'],
    ['List-Id: <boletin.example.test>\r\n'],
    ['List-Unsubscribe: <mailto:baja@example.test>\r\n'],
    ['X-Auto-Response-Suppress: All\r\n'],
    ['X-Auto-Response-Suppress: OOF, AutoReply\r\n'],
    ['X-Autoreply: yes\r\n'],
    ['X-Loop: algo\r\n'],
    ['Return-Path: <>\r\n'],
    ['In-Reply-To: <auto.abc.123@example.test>\r\n'],
    ['References: <otro@x.test> <auto.abc.123@example.test>\r\n'],
    ['', 'no-reply@tienda.test'],
    ['', 'NoReply@tienda.test'],
    ['', 'donotreply@banco.test'],
    ['', 'MAILER-DAEMON@servidor.test'],
    ['', 'postmaster@servidor.test'],
    ['', 'notifications@servicio.test'],
    ['', 'bounce+abc@servicio.test'],
    ['', `Yo <${ME.toUpperCase()}>`],
    ['', undefined, 'lista-interna@example.test']
  ];
  for (const [extra, from, to] of casos) assert.ok(autoReplyBlock(await mail(extra, from, to), ME), `debió frenar: ${extra || from || to}`);
  assert.ok(autoReplyBlock(await simpleParser('Subject: x\r\n\r\n'), ME), 'sin remitente');
});

test('la respuesta automática va solo al remitente, en el mismo hilo y marcada como automática; su id se reconoce después', async () => {
  const orig = await mail('References: <m0@cliente.test>\r\nReply-To: ventas@otro.test\r\n');
  const raw = String(await new MailComposer({ ...autoReplyMail(orig, 'Recibido.'), from: ME, messageId: '<auto.x1@example.test>' }).compile().build());
  const out = await simpleParser(raw);
  assert.deepEqual(out.to && !Array.isArray(out.to) && out.to.value.map(v => v.address), ['juan@cliente.test']);
  assert.equal(out.subject, 'Re: Factura 123');
  assert.equal(out.inReplyTo, '<m1@cliente.test>');
  assert.deepEqual(out.references, ['<m0@cliente.test>', '<m1@cliente.test>']);
  assert.equal(out.headers.get('auto-submitted'), 'auto-replied');
  assert.equal(out.text?.trim(), 'Recibido.');
  assert.ok(autoReplyBlock(out, 'juan@cliente.test'), 'otro servidor con estas mismas reglas no la contestaría');
  assert.ok(isOwnAutoReplyId('<auto.x1@example.test>'));
  assert.ok(!isOwnAutoReplyId('<auto.x1@otro.test>'));
  assert.ok(!isOwnAutoReplyId('<m1@example.test>'));
});

test('addRule valida nombre, condición y texto, y no admite duplicados ni más del máximo', async () => {
  const s = newStore();
  await assert.rejects(addRule(s, regla('destacar', { nombre: '  ' }), cursor), /Falta el nombre/);
  await assert.rejects(addRule(s, regla('destacar', { de: undefined }), cursor), /al menos una condición/);
  await assert.rejects(addRule(s, regla('contestar', { texto: ' ' }), cursor), /hace falta el texto/);
  await assert.rejects(addRule(s, regla('destacar', { asunto: 'a\u0000b' }), cursor), /asunto no válido/);
  await addRule(s, regla('destacar'), cursor);
  await assert.rejects(addRule(s, regla('destacar', { nombre: 'R-DESTACAR' }), cursor), /Ya existe una regla/);
  for (let i = 1; i < MAX_RULES; i++) await addRule(s, regla('destacar', { nombre: `n${i}` }), cursor);
  await assert.rejects(addRule(s, regla('destacar', { nombre: 'una-mas' }), cursor), /máximo de 50/);
});

test('dos create_rule a la vez con el mismo nombre: solo entra una', async () => {
  const s = newStore();
  const r = await Promise.allSettled([addRule(s, regla('destacar'), cursor), addRule(s, regla('destacar'), cursor)]);
  assert.deepEqual(r.map(x => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(s.state.rules.length, 1);
});

test('addRule fija el punto de partida solo con la primera regla y lo guarda en disco; removeRule borra por nombre', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reglas-'));
  const s = new RuleStore(dir);
  let llamadas = 0;
  const c = async () => (llamadas++, { uidValidity: '1', lastUid: 10 });
  await addRule(s, regla('destacar'), c);
  await addRule(s, regla('marcar_leido'), c);
  assert.equal(llamadas, 1);
  const otra = new RuleStore(dir);
  assert.deepEqual(otra.state.cursor, { uidValidity: '1', lastUid: 10 });
  assert.deepEqual(otra.state.rules.map(r => r.nombre), ['r-destacar', 'r-marcar_leido']);
  assert.throws(() => removeRule(otra, 'no-hay'), /No existe una regla/);
  assert.deepEqual(removeRule(otra, ' R-Destacar '), { borrada: true, nombre: 'R-Destacar', donde: 'mcp' });
  assert.deepEqual(new RuleStore(dir).state.rules.map(r => r.nombre), ['r-marcar_leido']);
});

test('RuleStore con rules.json roto o con forma equivocada arranca vacío y aparta el archivo', () => {
  for (const contenido of ['{roto', '{"rules":null}', '{"replied":null}', '{"cursor":{"uidValidity":"1","lastUid":null}}']) {
    const dir = mkdtempSync(join(tmpdir(), 'reglas-'));
    writeFileSync(join(dir, 'rules.json'), contenido);
    const s = new RuleStore(dir);
    assert.deepEqual(s.state, { rules: [], replied: {}, sent: [] }, contenido);
    assert.ok(readdirSync(dir).some(f => f.startsWith('rules.json.danado-')), contenido);
    assert.doesNotThrow(() => s.save());
  }
});

type Msg = string | { headers: string; flags?: string[]; internalDate?: Date };
/** Bandeja falsa: `msgs` es uid -> encabezados (o encabezados + marcas + fecha de llegada). */
function inbox(msgs: Record<number, Msg>, opts: { uidValidity?: bigint; uidNext?: number | null; failUid?: number; dead?: boolean; storeOk?: boolean } = {}) {
  const calls: string[] = [];
  const uids = Object.keys(msgs).map(Number);
  const client = {
    usable: !opts.dead,
    mailbox: { uidValidity: opts.uidValidity ?? 1n, uidNext: opts.uidNext === null ? undefined : (opts.uidNext ?? Math.max(0, ...uids) + 1) },
    search: async (q: { uid: string }) => {
      const desde = Number(q.uid.split(':')[0]);
      const r = uids.filter(u => u >= desde);
      return r.length ? r : uids.slice(-1); // como IMAP: "n:*" devuelve el último aunque sea menor que n
    },
    fetchOne: async (uid: string) => {
      if (Number(uid) === opts.failUid) throw new Error('fallo al leer');
      const m = msgs[Number(uid)];
      const o = typeof m === 'string' ? { headers: m } : m;
      return { headers: Buffer.from(o.headers), flags: new Set(o.flags ?? []), internalDate: o.internalDate ?? new Date(Date.now() + 60_000) };
    },
    messageFlagsAdd: async (uid: string, flags: string[]) => (calls.push(`${flags[0]} ${uid}`), opts.storeOk ?? true)
  } as unknown as ImapFlow;
  return { client, calls };
}
const sender = () => {
  const sent: string[] = [];
  return { sent, send: async (m: ParsedMail, texto: string) => void sent.push(`${m.from?.value[0].address}: ${texto}`) };
};

test('runRulesOn no toca nada si no hay correos nuevos (IMAP devuelve el último aunque sea viejo)', async () => {
  const s = newStore();
  await addRule(s, regla('destacar'), cursor);
  const { client, calls } = inbox({ 9: head(), 10: head() });
  assert.deepEqual(await runRulesOn(client, s, sender().send), { revisados: 0, acciones: 0 });
  assert.deepEqual(calls, []);
});

test('runRulesOn se pone al día con todo lo acumulado: marca, destaca y contesta, y avanza el punto de partida', async () => {
  const s = newStore();
  for (const a of ['contestar', 'marcar_leido', 'destacar'] as const) await addRule(s, regla(a), cursor);
  const { client, calls } = inbox({ 10: head(), 11: head(), 12: head('', 'otro@ajeno.test'), 13: head('', 'Ana <ana@cliente.test>') });
  const { sent, send } = sender();
  assert.deepEqual(await runRulesOn(client, s, send), { revisados: 3, acciones: 6 });
  assert.deepEqual(calls, ['\\Seen 11', '\\Flagged 11', '\\Answered 11', '\\Seen 13', '\\Flagged 13', '\\Answered 13'], 'las marcas van antes que contestar');
  assert.deepEqual(sent, ['juan@cliente.test: Recibido.', 'ana@cliente.test: Recibido.']);
  assert.equal(s.state.cursor?.lastUid, 13);
});

test('contestar: una sola respuesta por remitente y regla cada 24 horas, aunque cambie la +etiqueta, y sobrevive a un reinicio', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reglas-'));
  let s = new RuleStore(dir);
  await addRule(s, regla('contestar', { de: 'mesa.test' }), cursor);
  const { sent, send } = sender();
  const t0 = Date.now();
  const tk = (n: number) => head('', `soporte+id${n}@mesa.test`);
  await runRulesOn(inbox({ 11: tk(1), 12: tk(2) }).client, s, send, t0);
  assert.equal(sent.length, 1, 'dos avisos de una mesa de ayuda con remitente distinto cada vez: una respuesta');
  s = new RuleStore(dir);
  await runRulesOn(inbox({ 12: tk(2), 13: tk(3) }).client, s, send, t0 + 23 * HORA);
  assert.equal(sent.length, 1, 'a las 23 horas, y tras reiniciar, todavía no');
  await runRulesOn(inbox({ 13: tk(3), 14: tk(4) }).client, s, send, t0 + 25 * HORA);
  assert.equal(sent.length, 2, 'a las 25 horas sí');
});

test('contestar tiene tope global por hora: una ráfaga de remitentes distintos no saca más respuestas', async () => {
  const s = newStore();
  await addRule(s, regla('contestar', { de: '@' }), cursor);
  const rafaga = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [11 + i, head('', `persona${i}@dominio${i}.test`)]));
  const { sent, send } = sender();
  const t0 = Date.now();
  await runRulesOn(inbox(rafaga).client, s, send, t0);
  assert.equal(sent.length, MAX_REPLIES_PER_HOUR);
  assert.equal(s.state.cursor?.lastUid, 70, 'los demás se dan por vistos: no se contestan después');
  await runRulesOn(inbox({ 70: head(), 71: head('', 'nueva@persona.test') }).client, s, send, t0 + 61 * 60 * 1000);
  assert.equal(sent.length, MAX_REPLIES_PER_HOUR + 1, 'pasada la hora vuelve a contestar');
});

test('contestar no responde a correo viejo devuelto a la bandeja ni a lo ya contestado; marcar sí se aplica', async () => {
  const s = newStore();
  await addRule(s, regla('contestar'), cursor);
  await addRule(s, regla('destacar'), cursor);
  const { client, calls } = inbox({
    11: { headers: head(), internalDate: new Date(Date.now() - 30 * 24 * HORA) },
    12: { headers: head('', 'ana@cliente.test'), flags: ['\\Answered'] }
  });
  const { sent, send } = sender();
  await runRulesOn(client, s, send);
  assert.deepEqual(sent, []);
  assert.deepEqual(calls, ['\\Flagged 11', '\\Flagged 12']);
});

test('dos reglas de contestar que cumplen el mismo correo mandan una sola respuesta', async () => {
  const s = newStore();
  await addRule(s, regla('contestar'), cursor);
  await addRule(s, regla('contestar', { nombre: 'otra', asunto: 'factura', texto: 'Otra.' }), cursor);
  const { sent, send } = sender();
  await runRulesOn(inbox({ 11: head() }).client, s, send);
  assert.deepEqual(sent, ['juan@cliente.test: Recibido.']);
});

test('contestar no responde a correos automáticos, pero las otras reglas sí se les aplican', async () => {
  const s = newStore();
  await addRule(s, regla('contestar'), cursor);
  await addRule(s, regla('destacar'), cursor);
  const { client, calls } = inbox({ 11: head('Auto-Submitted: auto-replied\r\n') });
  const { sent, send } = sender();
  await runRulesOn(client, s, send);
  assert.deepEqual(sent, []);
  assert.deepEqual(calls, ['\\Flagged 11']);
});

test('si el servidor renumera la bandeja (UIDVALIDITY), se empieza desde ahí sin procesar lo anterior', async () => {
  const s = newStore();
  await addRule(s, regla('destacar'), cursor);
  const { client, calls } = inbox({ 1: head(), 2: head() }, { uidValidity: 2n });
  assert.deepEqual(await runRulesOn(client, s, sender().send), { revisados: 0, acciones: 0 });
  assert.deepEqual(calls, []);
  assert.deepEqual(s.state.cursor, { uidValidity: '2', lastUid: 2 });
});

test('sin UIDNEXT no se hace nada: nunca se trata todo el buzón como nuevo', async () => {
  const s = newStore();
  await addRule(s, regla('contestar'), cursor);
  const { sent, send } = sender();
  await assert.rejects(runRulesOn(inbox({ 1: head(), 2: head() }, { uidNext: null }).client, s, send), /UIDNEXT/);
  assert.deepEqual(sent, []);
  assert.deepEqual(s.state.cursor, { uidValidity: '1', lastUid: 10 });
});

test('un correo que falla no detiene a los demás; con la conexión caída se reintenta en la siguiente vuelta', async () => {
  const s = newStore();
  await addRule(s, regla('destacar'), cursor);
  const viva = inbox({ 11: head(), 12: head(), 13: head() }, { failUid: 12 });
  await runRulesOn(viva.client, s, sender().send);
  assert.deepEqual(viva.calls, ['\\Flagged 11', '\\Flagged 13']);
  assert.equal(s.state.cursor?.lastUid, 13);

  const caida = inbox({ 14: head(), 15: head() }, { failUid: 14, dead: true });
  await assert.rejects(runRulesOn(caida.client, s, sender().send), /fallo al leer/);
  assert.equal(s.state.cursor?.lastUid, 13, 'el correo 14 queda pendiente');
  const marcaMuerta = inbox({ 14: head() }, { storeOk: false, dead: true });
  await assert.rejects(runRulesOn(marcaMuerta.client, s, sender().send), /no puso la marca/);
  assert.equal(s.state.cursor?.lastUid, 13, 'una marca que el servidor no puso con la conexión caída también se reintenta');
  const otraVez = inbox({ 14: head(), 15: head() });
  await runRulesOn(otraVez.client, s, sender().send);
  assert.deepEqual(otraVez.calls, ['\\Flagged 14', '\\Flagged 15']);
});

test('si el envío falla, las marcas ya quedaron y la respuesta no se reintenta: mejor no contestar que contestar dos veces', async () => {
  const s = newStore();
  await addRule(s, regla('contestar'), cursor);
  await addRule(s, regla('destacar'), cursor);
  const fallido = async () => {
    throw new Error('SMTP caído');
  };
  const primera = inbox({ 11: head() });
  await runRulesOn(primera.client, s, fallido);
  assert.deepEqual(primera.calls, ['\\Flagged 11']);
  const { sent, send } = sender();
  await runRulesOn(inbox({ 11: head(), 12: head() }).client, s, send);
  assert.deepEqual(sent, []);
});

test('tick no se solapa, nunca lanza y deja correr la siguiente vuelta tras un fallo', async () => {
  let corriendo = 0;
  let maximo = 0;
  let soltar = () => {};
  const lenta = () =>
    new Promise<undefined>(r => {
      maximo = Math.max(maximo, ++corriendo);
      soltar = () => (corriendo--, r(undefined));
    });
  const a = tick(lenta);
  const b = tick(lenta); // llega mientras la primera sigue: no hace nada
  await b;
  soltar();
  await a;
  assert.equal(maximo, 1);
  await assert.doesNotReject(tick(async () => { throw new Error('IMAP caído'); }));
  let corrio = false;
  await tick(async () => void (corrio = true));
  assert.ok(corrio);
});
