import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser';
import { z } from 'zod';
import { config } from './config.js';
import { t } from './i18n.js';
import { withFolder } from './imap.js';
import { assertWritable, sendAutoReply, isOwnAutoReplyId } from './actions.js';

// Reglas que aplica el propio MCP: marcar como leído, destacar o contestar los correos que llegan a la bandeja de entrada.
// Los filtros del hosting no saben hacer esto, así que un temporizador revisa INBOX cada RULES_INTERVAL_MIN minutos.
// - Solo corre con la máquina prendida; al volver se pone al día con todo lo que llegó mientras tanto.
// - El hosting actúa antes: lo que un filtro suyo movió o borró ya no está en INBOX y estas reglas no lo ven.
// - Contestar es lo delicado: un bucle con otro autorespondedor o una ráfaga a remitentes falsos mete al dominio en listas negras.
//   Por eso hay varias capas (encabezados, remitente, hilo propio, tope por remitente y tope global) y ante la duda NO se contesta.
// ponytail: sondeo y no IDLE; el retraso de minutos está aceptado. Si hace falta inmediatez, cambiar a client.idle().

const ACCIONES = ['marcar_leido', 'destacar', 'contestar'] as const;
export type AccionLocal = (typeof ACCIONES)[number];
const ruleSchema = z.object({
  nombre: z.string(),
  condicion: z.object({ de: z.string().optional(), para: z.string().optional(), asunto: z.string().optional() }),
  accion: z.enum(ACCIONES),
  texto: z.string().optional(),
  creada: z.string()
});
const stateSchema = z.object({
  rules: z.array(ruleSchema).default([]),
  cursor: z.object({ uidValidity: z.string(), lastUid: z.number().int().min(0) }).optional(),
  replied: z.record(z.string(), z.number()).default({}), // "regla|remitente" -> cuándo se le contestó
  sent: z.array(z.number()).default([]) // cuándo salió cada respuesta automática (para el tope global)
});
export type LocalRule = z.infer<typeof ruleSchema>;
export type Condicion = LocalRule['condicion'];
type State = z.infer<typeof stateSchema>;
type Cursor = NonNullable<State['cursor']>;

export const MAX_RULES = 50;
export const MAX_REPLIES_PER_HOUR = 20; // tope global: frena ráfagas a remitentes distintos (falsificados o no)
const HOUR_MS = 60 * 60 * 1000;
const REPLY_EVERY_MS = 24 * HOUR_MS; // una respuesta automática por remitente y regla cada 24 horas
const MAX_PER_TICK = 200; // ponytail: tope por vuelta; lo que sobre se procesa en la siguiente

export class RuleStore {
  state: State = stateSchema.parse({});
  private file: string;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'rules.json');
    if (!existsSync(this.file)) return;
    try {
      this.state = stateSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      // Se aparta el archivo en vez de pisarlo: así las reglas se pueden recuperar a mano.
      const aparte = `${this.file}.danado-${Date.now()}`;
      renameSync(this.file, aparte);
      console.error(t(`No pude leer rules.json (lo dejé en ${aparte}): las reglas del MCP quedan vacías hasta que las vuelvas a crear.`, `Could not read rules.json (moved to ${aparte}): the MCP rules are empty until you create them again.`));
    }
  }

  save(now = Date.now()) {
    for (const [k, t] of Object.entries(this.state.replied)) if (now - t > REPLY_EVERY_MS) delete this.state.replied[k];
    this.state.sent = this.state.sent.filter(t => now - t < HOUR_MS);
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

const list = (v?: AddressObject | AddressObject[]) => (v ? (Array.isArray(v) ? v : [v]) : []).flatMap(a => a.value).map(x => (x.address ?? '').toLowerCase()).filter(Boolean);
const has = (texto: string, parte?: string) => parte === undefined || texto.toLowerCase().includes(parte.toLowerCase());
/** `de` y `para` se comparan solo con las direcciones, no con el nombre visible: ese lo escribe quien envía. */
export const matches = (c: Condicion, m: { de: string[]; para: string[]; asunto: string }) =>
  (c.de === undefined || m.de.some(a => has(a, c.de))) && (c.para === undefined || m.para.some(a => has(a, c.para))) && has(m.asunto, c.asunto);

const headerText = (m: ParsedMail, name: string) => {
  const v = m.headers.get(name);
  return v === undefined ? undefined : typeof v === 'string' ? v : JSON.stringify(v);
};
const AUTO_LOCAL = /^(mailer-daemon|postmaster|bounces?|notifications?|owner-.+|.+-request)$|no[-_.]?reply|do[-_.]?not[-_.]?reply|no[-_.]?responder/;

/** Por qué NO contestar en automático a este correo; undefined = sí se puede. Evita bucles con otros autorespondedores y respuestas a listas. */
export function autoReplyBlock(m: ParsedMail, me: string): string | undefined {
  const yo = me.toLowerCase();
  const from = list(m.from)[0];
  if (!from) return 'sin remitente';
  if (from === yo) return 'lo envió la propia cuenta';
  if (AUTO_LOCAL.test(from.split('@')[0].split('+')[0])) return 'remitente automático';
  // RFC 3834: solo se contesta lo que viene dirigido a la cuenta; así no se responde a listas sin encabezados de lista ni a copias ocultas.
  if (![...list(m.to), ...list(m.cc)].includes(yo)) return 'no viene dirigido a esta cuenta';
  const auto = headerText(m, 'auto-submitted');
  if (auto !== undefined && auto.trim().toLowerCase() !== 'no') return 'correo automático (Auto-Submitted)';
  if (/bulk|list|junk|auto.?reply/i.test(headerText(m, 'precedence') ?? '')) return 'correo masivo o automático (Precedence)';
  if (m.headers.has('list')) return 'lista de correo'; // mailparser junta todos los List-* aquí
  if (m.headers.has('x-autoreply') || m.headers.has('x-autorespond') || m.headers.has('x-loop')) return 'respuesta automática';
  if (/\b(all|oof|autoreply)\b/i.test(headerText(m, 'x-auto-response-suppress') ?? '')) return 'pide no recibir respuestas automáticas';
  // mailparser entrega Return-Path como dirección; el de un rebote ("<>") llega con la dirección vacía.
  const rp = m.headers.get('return-path') as AddressObject | undefined;
  if (rp && typeof rp === 'object' && 'value' in rp && !rp.value.some(v => v.address)) return 'rebote';
  const hilo = [m.inReplyTo, ...(Array.isArray(m.references) ? m.references : m.references ? [m.references] : [])].filter(Boolean) as string[];
  if (hilo.some(isOwnAutoReplyId)) return 'es respuesta a una respuesta automática nuestra';
  return undefined;
}

/** Clave del tope de 24 horas: sin "+etiqueta", para que soporte+123@ y soporte+124@ cuenten como el mismo remitente. */
const senderKey = (rule: string, from: string) => `${rule}|${from.replace(/\+[^@]*@/, '@')}`;

const cursorOf = (client: ImapFlow): Cursor => {
  const box = client.mailbox;
  if (!box) throw new Error(t('La bandeja de entrada no está abierta.', 'The inbox is not open.'));
  // Sin UIDNEXT no hay forma segura de saber qué es nuevo: mejor no hacer nada que tratar todo el buzón como nuevo.
  if (!Number.isInteger(box.uidNext) || box.uidNext < 1) throw new Error(t('El servidor no informó UIDNEXT; las reglas no pueden saber qué correos son nuevos.', 'The server did not report UIDNEXT; the rules cannot tell which emails are new.'));
  return { uidValidity: String(box.uidValidity), lastUid: box.uidNext - 1 };
};

export type Sender = (orig: ParsedMail, texto: string) => Promise<unknown>;

async function flag(client: ImapFlow, uid: number, name: string) {
  // imapflow devuelve false (no lanza) si el servidor rechaza o la conexión muere a medio comando.
  if (!(await client.messageFlagsAdd(String(uid), [name], { uid: true }))) throw new Error(t(`el servidor no puso la marca ${name}`, `the server did not set the ${name} flag`));
}

/** Una vuelta sobre INBOX (ya abierta en modo escritura). Aplica las reglas a los correos con uid mayor al último visto. */
export async function runRulesOn(client: ImapFlow, store: RuleStore, send: Sender, now = Date.now()) {
  const here = cursorOf(client);
  const cursor = store.state.cursor;
  if (!cursor || cursor.uidValidity !== here.uidValidity) {
    // Primera vez, o el servidor renumeró la bandeja: se empieza desde aquí; lo anterior no se toca.
    store.state.cursor = here;
    store.save(now);
    return { revisados: 0, acciones: 0 };
  }
  const found = await client.search({ uid: `${cursor.lastUid + 1}:*` }, { uid: true });
  if (!Array.isArray(found)) throw new Error(t('El servidor rechazó la búsqueda de correos nuevos.', 'The server rejected the search for new emails.'));
  // "n:*" siempre devuelve al menos el último correo aunque su uid sea menor: por eso el filtro.
  const uids = found.filter(u => u > cursor.lastUid).sort((a, b) => a - b).slice(0, MAX_PER_TICK);
  // Foto de las reglas al empezar, con marcar/destacar antes que contestar: si el envío falla, las marcas ya quedaron.
  const rules = [...store.state.rules].sort((a, b) => Number(a.accion === 'contestar') - Number(b.accion === 'contestar'));
  const me = config.imap.user;
  let acciones = 0;
  let mine = cursor;
  let avisado = false;

  for (const uid of uids) {
    let m: ParsedMail | undefined;
    let flags = new Set<string>();
    let llegada = 0;
    try {
      const msg = await client.fetchOne(String(uid), { uid: true, headers: true, flags: true, internalDate: true }, { uid: true });
      if (msg && msg.headers) {
        m = await simpleParser(msg.headers);
        flags = msg.flags ?? flags;
        llegada = msg.internalDate ? new Date(msg.internalDate).getTime() : 0;
      }
    } catch (e) {
      if (!client.usable) throw e; // conexión caída: se reintenta este correo en la siguiente vuelta
      console.error(t(`Reglas: no pude leer el correo uid ${uid}: ${e instanceof Error ? e.message : e}`, `Rules: could not read email uid ${uid}: ${e instanceof Error ? e.message : e}`));
    }

    if (m) {
      const datos = { de: list(m.from), para: [...list(m.to), ...list(m.cc)], asunto: m.subject ?? '' };
      let contestado = false;
      for (const rule of rules.filter(r => matches(r.condicion, datos))) {
        try {
          if (rule.accion === 'marcar_leido') await flag(client, uid, '\\Seen');
          else if (rule.accion === 'destacar') await flag(client, uid, '\\Flagged');
          else {
            // Un correo viejo devuelto a la bandeja (desde Archivo, Papelera, una importación) recibe uid nuevo: no es correo nuevo.
            if (contestado || flags.has('\\Answered') || llegada < Date.parse(rule.creada) || autoReplyBlock(m, me)) continue;
            const key = senderKey(rule.nombre, datos.de[0]);
            if (now - (store.state.replied[key] ?? 0) < REPLY_EVERY_MS) continue;
            if (store.state.sent.filter(t => now - t < HOUR_MS).length >= MAX_REPLIES_PER_HOUR) {
              if (!avisado) console.error(t(`Reglas: tope de ${MAX_REPLIES_PER_HOUR} respuestas automáticas por hora alcanzado; no se contesta más hasta que baje.`, `Rules: limit of ${MAX_REPLIES_PER_HOUR} automatic replies per hour reached; no more replies until it drops.`));
              avisado = true;
              continue;
            }
            // Se anota ANTES de enviar: si algo falla a medias, es mejor no contestar que contestar dos veces.
            store.state.replied[key] = now;
            store.state.sent = [...store.state.sent, now];
            store.save(now);
            contestado = true;
            await send(m, rule.texto ?? '');
            await flag(client, uid, '\\Answered');
          }
          acciones++;
        } catch (e) {
          if (!client.usable) throw e;
          console.error(t(`Reglas: "${rule.nombre}" falló en el correo uid ${uid} y no se reintenta: ${e instanceof Error ? e.message : e}`, `Rules: "${rule.nombre}" failed on email uid ${uid} and will not be retried: ${e instanceof Error ? e.message : e}`));
        }
      }
    }
    // Si mientras tanto alguien borró todas las reglas y creó otra, el punto de partida es nuevo: no se pisa.
    if (store.state.cursor !== mine) break;
    mine = { ...here, lastUid: uid };
    store.state.cursor = mine;
    store.save(now);
  }
  return { revisados: uids.length, acciones };
}

// ----- Herramientas -----

let shared: RuleStore | undefined;
const store = () => (shared ??= new RuleStore(config.dataDir));

const clean = (v: string | undefined, max: number, campo: string) => {
  const valor = v?.trim();
  if (!valor) return undefined;
  if (valor.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(valor)) throw new Error(t(`${campo} no válido.`, `Invalid ${campo}.`));
  return valor;
};

export type NewRule = { nombre: string; de?: string; para?: string; asunto?: string; accion: AccionLocal; texto?: string };

/** Valida y guarda. `startCursor` fija el punto de partida cuando es la primera regla: solo aplica a lo que llegue después. */
export async function addRule(s: RuleStore, p: NewRule, startCursor: () => Promise<Cursor>, now = Date.now()): Promise<LocalRule> {
  const nombre = clean(p.nombre, 80, 'nombre');
  if (!nombre) throw new Error(t('Falta el nombre de la regla.', 'The rule needs a name (nombre).'));
  const condicion: Condicion = { de: clean(p.de, 200, 'de'), para: clean(p.para, 200, 'para'), asunto: clean(p.asunto, 200, 'asunto') };
  if (!condicion.de && !condicion.para && !condicion.asunto) throw new Error(t('Indica al menos una condición: de, para o asunto.', 'Give at least one condition: de, para or asunto.'));
  const texto = p.accion === 'contestar' ? clean(p.texto, 5000, 'texto') : undefined;
  if (p.accion === 'contestar' && !texto) throw new Error(t('Para contestar hace falta el texto de la respuesta.', 'Replying requires the reply text (texto).'));
  const rule: LocalRule = { nombre, condicion, accion: p.accion, texto, creada: new Date(now).toISOString() };
  const inicio = s.state.rules.length === 0 ? await startCursor() : undefined;
  // Las comprobaciones contra lo guardado van después de la espera: dos llamadas a la vez no se cuelan las dos.
  if (s.state.rules.some(r => r.nombre.toLowerCase() === nombre.toLowerCase())) throw new Error(t(`Ya existe una regla llamada "${nombre}".`, `A rule named "${nombre}" already exists.`));
  if (s.state.rules.length >= MAX_RULES) throw new Error(t(`Hay un máximo de ${MAX_RULES} reglas.`, `The maximum is ${MAX_RULES} rules.`));
  if (s.state.rules.length === 0 && inicio) s.state.cursor = inicio;
  s.state.rules = [...s.state.rules, rule];
  s.save(now);
  return rule;
}

export async function createRule(p: NewRule) {
  assertWritable();
  const rule = await addRule(store(), p, () => withFolder('INBOX', async c => cursorOf(c)));
  return { creada: true, donde: 'mcp', regla: rule, aviso: t(`Aplica a los correos que lleguen a partir de ahora, con hasta ${config.rulesIntervalMin} min de retraso y solo con el servidor MCP prendido.`, `Applies to emails that arrive from now on, with up to ${config.rulesIntervalMin} min delay and only while the MCP server is running.`) };
}

export function listRules() {
  return { reglas: store().state.rules.map(r => ({ ...r, donde: 'mcp' })), revisa_cada_min: config.rulesIntervalMin };
}

export const hasLocalRule = (nombre: string) => store().state.rules.some(r => r.nombre.toLowerCase() === nombre.trim().toLowerCase());

export function removeRule(s: RuleStore, nombre: string) {
  const quedan = s.state.rules.filter(r => r.nombre.toLowerCase() !== nombre.trim().toLowerCase());
  if (quedan.length === s.state.rules.length) throw new Error(t(`No existe una regla llamada "${nombre}". Usa list_rules.`, `There is no rule named "${nombre}". Use list_rules.`));
  s.state.rules = quedan;
  s.save();
  return { borrada: true, nombre: nombre.trim(), donde: 'mcp' };
}

export function deleteRule(p: { nombre: string }) {
  assertWritable();
  return removeRule(store(), p.nombre);
}

// ----- Temporizador -----

let running = false;
/** Una vuelta completa. No se solapa con otra y nunca lanza: un fallo se registra y se reintenta en la siguiente. */
export async function tick(run: () => Promise<{ revisados: number; acciones: number } | undefined> = defaultRun): Promise<void> {
  if (running) return;
  running = true;
  try {
    const r = await run();
    if (r?.acciones) console.log(t(`Reglas: ${r.revisados} correos nuevos, ${r.acciones} acciones.`, `Rules: ${r.revisados} new emails, ${r.acciones} actions.`));
  } catch (e) {
    console.error(t(`Reglas: la revisión falló y se reintenta en la siguiente vuelta: ${e instanceof Error ? e.message : e}`, `Rules: the check failed and will be retried on the next round: ${e instanceof Error ? e.message : e}`));
  } finally {
    running = false;
  }
}

async function defaultRun() {
  if (config.readOnly || store().state.rules.length === 0) return undefined;
  return withFolder('INBOX', c => runRulesOn(c, store(), sendAutoReply), false);
}

export function startRulesLoop(): NodeJS.Timeout {
  void tick();
  return setInterval(() => void tick(), config.rulesIntervalMin * 60_000);
}
