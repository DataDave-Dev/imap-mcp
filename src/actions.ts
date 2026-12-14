import { randomBytes } from 'node:crypto';
import type { ImapFlow, ListResponse } from 'imapflow';
import type { AddressObject, ParsedMail } from 'mailparser';
import nodemailer from 'nodemailer';
import MailComposer, { type MailComposerOptions } from 'nodemailer/lib/mail-composer';
import { config } from './config.js';
import { t } from './i18n.js';
import { escapeHtml } from './auth.js';
import { withClient, withFolder, loadMessage } from './imap.js';
import { resolveAttachments, summary, type AttachmentInput } from './attachments.js';

// Acciones que cambian algo: enviar, contestar, reenviar, mover, marcar y borrar.
// - "Borrar" manda a la Papelera; borrar para siempre solo se permite desde la Papelera y pidiéndolo explícitamente.
// - Todo lo enviado se guarda en Enviados (SAVE_SENT=true), igual que haría Outlook con IMAP.

const SENT_NAMES = ['sent', 'inbox.sent', 'sent items', 'sent messages', 'enviados', 'inbox.enviados', 'elementos enviados'];
const TRASH_NAMES = ['trash', 'inbox.trash', 'deleted items', 'deleted messages', 'papelera', 'inbox.papelera', 'elementos eliminados'];

export function assertWritable() {
  if (config.readOnly) throw new Error(t('El servidor está en modo solo lectura (READ_ONLY=true).', 'The server is in read-only mode (READ_ONLY=true).'));
}

export const findTrash = (client: ImapFlow) => findSpecial(client, '\\Trash', config.trashFolder, TRASH_NAMES);

async function findSpecial(client: ImapFlow, use: '\\Sent' | '\\Trash', override: string | undefined, names: string[]) {
  if (override) return override;
  const boxes = await client.list();
  const bySpecial = boxes.find(b => b.specialUse === use);
  if (bySpecial) return bySpecial.path;
  const byName = names.map(n => boxes.find(b => b.path.toLowerCase() === n)).find(Boolean);
  return byName?.path;
}

const fromAddress = () => (config.fromName ? { name: config.fromName, address: config.imap.user } : config.imap.user);
const domain = () => config.imap.user.split('@')[1] ?? 'localhost';

let transporter: ReturnType<typeof nodemailer.createTransport> | undefined;
function smtp() {
  transporter ??= nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    requireTLS: !config.smtp.secure, // sin TLS directo, STARTTLS es obligatorio: la contraseña nunca va en claro
    auth: { user: config.smtp.user, pass: config.smtp.pass },
    tls: { rejectUnauthorized: config.smtp.rejectUnauthorized }
  });
  return transporter;
}

export function emails(list?: string[]): string[] {
  const out = (list ?? []).map(s => s.trim()).filter(Boolean);
  for (const e of out) {
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e.replace(/^.*<([^>]+)>\s*$/, '$1'))) throw new Error(t(`Dirección no válida: ${e}`, `Invalid address: ${e}`));
  }
  return out;
}

/** Construye el correo una sola vez: lo mismo que se envía es lo que se guarda en Enviados. */
async function sendAndSave(opts: MailComposerOptions, idPrefix = '') {
  const messageId = `<${idPrefix}${Date.now().toString(36)}.${randomBytes(6).toString('hex')}@${domain()}>`;
  const mail = { ...opts, from: fromAddress(), messageId, date: new Date() };
  const raw: Buffer = await new MailComposer(mail).compile().build();
  const toList = ([] as string[]).concat((opts.to as string[]) ?? [], (opts.cc as string[]) ?? [], (opts.bcc as string[]) ?? []);
  if (toList.length === 0) throw new Error(t('Falta al menos un destinatario.', 'At least one recipient is required.'));

  const info = await smtp().sendMail({ envelope: { from: config.imap.user, to: toList }, raw });

  let guardado: string | undefined;
  if (config.saveSent) {
    try {
      guardado = await withClient(async client => {
        const sent = await findSpecial(client, '\\Sent', config.sentFolder, SENT_NAMES);
        if (!sent) return t('no encontré la carpeta Enviados (ponla en SENT_FOLDER)', 'could not find the Sent folder (set it in SENT_FOLDER)');
        await client.append(sent, raw, ['\\Seen']);
        return sent;
      });
    } catch (e) {
      console.warn(t('No se pudo guardar copia en Enviados:', 'Could not save a copy in Sent:'), e);
      guardado = t(`no se pudo guardar copia: ${e instanceof Error ? e.message : e}`, `could not save a copy: ${e instanceof Error ? e.message : e}`);
    }
  }
  return { enviado: true, message_id: messageId, aceptados: info.accepted, rechazados: info.rejected, copia_en: guardado };
}

const addrs = (v?: AddressObject | AddressObject[]) =>
  (v ? (Array.isArray(v) ? v : [v]) : []).flatMap(a => a.value).filter(x => x.address).map(x => x.address!.toLowerCase());
const addrText = (v?: AddressObject | AddressObject[]) => (v ? (Array.isArray(v) ? v.map(x => x.text).join(', ') : v.text) : '');

const fmtDate = (d?: Date) => (d ? d.toLocaleString(t('es-MX', 'en-US'), { timeZoneName: 'short' }) : ''); // zona de la máquina (variable TZ)
const CORTADO = t('El original pesa más de 20 MB; el texto citado puede estar incompleto.', 'The original is larger than 20 MB; the quoted text may be incomplete.');

function quote(orig: ParsedMail): string {
  const when = fmtDate(orig.date);
  const body = (orig.text ?? '').trim().split('\n').map(l => `> ${l}`).join('\n');
  return t(`\n\nEl ${when}, ${addrText(orig.from)} escribió:\n${body}`, `\n\nOn ${when}, ${addrText(orig.from)} wrote:\n${body}`);
}

export type SendParams = { para: string[]; cc?: string[]; cco?: string[]; asunto: string; cuerpo: string; html?: string; adjuntos?: AttachmentInput[] };

export async function sendEmail(p: SendParams) {
  assertWritable();
  const recipients = { to: emails(p.para), cc: emails(p.cc), bcc: emails(p.cco) };
  const attachments = await resolveAttachments(p.adjuntos);
  const result = await sendAndSave({ ...recipients, subject: p.asunto, text: p.cuerpo, html: p.html, attachments });
  return { ...result, adjuntos: summary(attachments) };
}

export const replySubject = (s?: string) => (/^(re|aw):/i.test(s ?? '') ? s! : `Re: ${s ?? ''}`);

/** A quién va una respuesta. Si el original lo envió la propia cuenta, va a sus destinatarios (como Outlook). */
export function replyRecipients(orig: ParsedMail, me: string, all?: boolean) {
  const mine = addrs(orig.from).includes(me);
  const to = mine ? addrs(orig.to).filter(a => a !== me) : addrs(orig.replyTo).length ? addrs(orig.replyTo) : addrs(orig.from);
  const cc = all ? [...(mine ? [] : addrs(orig.to)), ...addrs(orig.cc)].filter(a => a !== me && !to.includes(a)) : [];
  return { to, cc: [...new Set(cc)] };
}

// Las respuestas automáticas llevan un Message-ID reconocible: si alguien (otro autorespondedor) contesta a una, se detecta y no se le responde.
const AUTO_ID_PREFIX = 'auto.';
export const isOwnAutoReplyId = (id: string) => id.trim().toLowerCase().startsWith(`<${AUTO_ID_PREFIX}`) && id.trim().toLowerCase().endsWith(`@${domain().toLowerCase()}>`);

const refsOf = (orig: ParsedMail) =>
  [...(Array.isArray(orig.references) ? orig.references : orig.references ? [orig.references] : []), orig.messageId].filter(Boolean) as string[];

/** Respuesta automática de una regla: va solo al remitente, sin citar, y marcada como automática para que otros autorespondedores no la contesten. */
export function autoReplyMail(orig: ParsedMail, texto: string): MailComposerOptions {
  return {
    to: addrs(orig.from).slice(0, 1),
    subject: replySubject(orig.subject),
    text: texto,
    inReplyTo: orig.messageId,
    references: refsOf(orig),
    headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All', Precedence: 'auto_reply' }
  };
}

export async function sendAutoReply(orig: ParsedMail, texto: string) {
  assertWritable();
  return sendAndSave(autoReplyMail(orig, texto), AUTO_ID_PREFIX);
}

export async function replyEmail(p: {
  carpeta: string;
  uid: number;
  cuerpo: string;
  responder_a_todos?: boolean;
  cc_extra?: string[];
  citar_original?: boolean;
  adjuntos?: AttachmentInput[];
}) {
  assertWritable();
  const attachments = await resolveAttachments(p.adjuntos);
  const { parsed: orig, cortado } = await withFolder(p.carpeta, c => loadMessage(c, p.uid, p.carpeta));
  const recipients = replyRecipients(orig, config.imap.user.toLowerCase(), p.responder_a_todos);
  const to = recipients.to;
  const cc = [...new Set([...recipients.cc, ...emails(p.cc_extra)])];
  const refs = [...(Array.isArray(orig.references) ? orig.references : orig.references ? [orig.references] : []), orig.messageId].filter(
    Boolean
  ) as string[];
  const result = await sendAndSave({
    to,
    cc,
    subject: replySubject(orig.subject),
    text: p.cuerpo + (p.citar_original === false ? '' : quote(orig)),
    inReplyTo: orig.messageId,
    references: refs,
    attachments
  });
  // Marca el original como contestado, como hace Outlook.
  await withFolder(p.carpeta, c => c.messageFlagsAdd(String(p.uid), ['\\Answered'], { uid: true }), false).catch(e =>
    console.warn(t('No se pudo marcar como contestado:', 'Could not mark as answered:'), e instanceof Error ? e.message : e)
  );
  return { ...result, para: to, cc, adjuntos: summary(attachments), aviso: cortado ? CORTADO : undefined };
}

export async function forwardEmail(p: { carpeta: string; uid: number; para: string[]; cc?: string[]; comentario?: string; incluir_adjuntos?: boolean }) {
  assertWritable();
  const { parsed: orig, cortado } = await withFolder(p.carpeta, c => loadMessage(c, p.uid, p.carpeta));
  if (cortado && p.incluir_adjuntos !== false) {
    throw new Error(t('El correo pesa más de 20 MB; no puedo reenviarlo con adjuntos sin cortarlos. Reenvíalo desde Outlook o usa incluir_adjuntos: false.', 'The email is larger than 20 MB; it cannot be forwarded with attachments without cutting them off. Forward it from your mail client or use incluir_adjuntos: false.'));
  }
  const header = [
    t('---------- Mensaje reenviado ----------', '---------- Forwarded message ----------'),
    t(`De: ${addrText(orig.from)}`, `From: ${addrText(orig.from)}`),
    t(`Fecha: ${fmtDate(orig.date)}`, `Date: ${fmtDate(orig.date)}`),
    t(`Asunto: ${orig.subject ?? ''}`, `Subject: ${orig.subject ?? ''}`),
    t(`Para: ${addrText(orig.to)}`, `To: ${addrText(orig.to)}`),
    orig.cc ? `CC: ${addrText(orig.cc)}` : ''
  ]
    .filter(Boolean)
    .join('\n');
  const subject = /^(fwd?|rv):/i.test(orig.subject ?? '') ? orig.subject! : `Fwd: ${orig.subject ?? ''}`;
  const attachments =
    p.incluir_adjuntos === false
      ? []
      : orig.attachments.map(a => ({ filename: a.filename, content: a.content, contentType: a.contentType, cid: a.cid }));
  const br = (t: string) => escapeHtml(t).replace(/\n/g, '<br>');
  const result = await sendAndSave({
    to: emails(p.para),
    cc: emails(p.cc),
    subject,
    text: `${p.comentario ?? ''}\n\n${header}\n\n${orig.text ?? ''}`.trimStart(),
    html: orig.html ? `<p>${br(p.comentario ?? '')}</p><p>${br(header)}</p>${orig.html}` : undefined,
    attachments
  });
  return { ...result, aviso: cortado ? CORTADO : undefined };
}

/** Pregunta al servidor cuáles de los uid pedidos existen: los conteos que se reportan salen de aquí, no de lo pedido. */
export async function existingUids(client: ImapFlow, uids: number[], carpeta: string): Promise<number[]> {
  const found = await client.search({ uid: uids.join(',') }, { uid: true });
  if (!Array.isArray(found)) throw new Error(t('El servidor rechazó la consulta de uid.', 'The server rejected the uid query.'));
  if (found.length === 0) throw new Error(t(`Ninguno de esos uid existe en ${carpeta}. Vuelve a buscar: los uid cambian al mover un correo.`, `None of those uids exist in ${carpeta}. Search again: uids change when an email is moved.`));
  return found;
}
export const missing = (asked: number[], found: number[]) => {
  const m = asked.filter(u => !found.includes(u));
  return m.length ? m : undefined;
};

/** Sin UIDPLUS, borrar purga TODOS los correos marcados \Deleted de la carpeta; sin MOVE, mover se emula con ese borrado. */
export function assertSafeExpunge(client: ImapFlow, viaMove: boolean) {
  if (client.capabilities.has('UIDPLUS') || (viaMove && client.capabilities.has('MOVE'))) return;
  throw new Error(t('El servidor de correo no soporta UIDPLUS ni MOVE: mover o borrar aquí eliminaría también otros correos marcados para borrar. Hazlo desde Outlook.', 'The mail server supports neither UIDPLUS nor MOVE: moving or deleting here would also remove other emails marked for deletion. Do it from your mail client.'));
}

export async function moveEmail(p: { carpeta: string; uids: number[]; destino: string }) {
  assertWritable();
  return withFolder(
    p.carpeta,
    async client => {
      const found = await existingUids(client, p.uids, p.carpeta);
      assertSafeExpunge(client, true);
      const res = await client.messageMove(found.join(','), p.destino, { uid: true });
      if (!res) throw new Error(t('El servidor no movió los correos.', 'The server did not move the emails.'));
      return {
        movidos: found.length,
        no_encontrados: missing(p.uids, found),
        de: p.carpeta,
        a: p.destino,
        nuevos_uid: res.uidMap ? Object.fromEntries(res.uidMap) : undefined
      };
    },
    false
  );
}

export async function markEmail(p: { carpeta: string; uids: number[]; leido?: boolean; destacado?: boolean }) {
  assertWritable();
  if (p.leido === undefined && p.destacado === undefined) throw new Error(t('Indica leido y/o destacado.', 'Specify leido (read) and/or destacado (flagged).'));
  return withFolder(
    p.carpeta,
    async client => {
      const found = await existingUids(client, p.uids, p.carpeta);
      const range = found.join(',');
      const ok = async (done: Promise<boolean>) => {
        if (!(await done)) throw new Error(t('El servidor no marcó los correos.', 'The server did not mark the emails.'));
      };
      if (p.leido === true) await ok(client.messageFlagsAdd(range, ['\\Seen'], { uid: true }));
      if (p.leido === false) await ok(client.messageFlagsRemove(range, ['\\Seen'], { uid: true }));
      if (p.destacado === true) await ok(client.messageFlagsAdd(range, ['\\Flagged'], { uid: true }));
      if (p.destacado === false) await ok(client.messageFlagsRemove(range, ['\\Flagged'], { uid: true }));
      return { marcados: found.length, no_encontrados: missing(p.uids, found), leido: p.leido, destacado: p.destacado };
    },
    false
  );
}

export async function deleteEmail(p: { carpeta: string; uids: number[]; permanente?: boolean }) {
  assertWritable();
  return withClient(async client => {
    const trash = await findSpecial(client, '\\Trash', config.trashFolder, TRASH_NAMES);
    const inTrash = trash !== undefined && trash.toLowerCase() === p.carpeta.toLowerCase();
    const lock = await client.getMailboxLock(p.carpeta);
    try {
      if (p.permanente) {
        if (!inTrash) throw new Error(t('Solo se borra para siempre desde la Papelera. Primero bórralo sin "permanente".', 'Permanent deletion only works from the Trash. Delete it without "permanente" first.'));
        const found = await existingUids(client, p.uids, p.carpeta);
        assertSafeExpunge(client, false);
        if (!(await client.messageDelete(found.join(','), { uid: true }))) throw new Error(t('El servidor no borró los correos.', 'The server did not delete the emails.'));
        return { borrados_para_siempre: found.length, no_encontrados: missing(p.uids, found) };
      }
      if (!trash) throw new Error(t('No encontré la Papelera. Pon su nombre en TRASH_FOLDER (usa list_folders para verlo).', 'Could not find the Trash folder. Set its name in TRASH_FOLDER (use list_folders to see it).'));
      if (inTrash) return { aviso: t('Ya están en la Papelera. Para borrarlos para siempre usa permanente: true.', 'They are already in the Trash. To delete them permanently use permanente: true.') };
      const found = await existingUids(client, p.uids, p.carpeta);
      assertSafeExpunge(client, true);
      const res = await client.messageMove(found.join(','), trash, { uid: true });
      if (!res) throw new Error(t('El servidor no movió los correos a la Papelera.', 'The server did not move the emails to the Trash.'));
      return {
        enviados_a_papelera: found.length,
        no_encontrados: missing(p.uids, found),
        papelera: trash,
        nuevos_uid: res.uidMap ? Object.fromEntries(res.uidMap) : undefined
      };
    } finally {
      lock.release();
    }
  });
}

// ----- Carpetas -----
// La entrada, Enviados, Papelera y demás carpetas del sistema no se renombran ni se borran:
// el servidor y Outlook cuentan con ellas. Se reconocen por bandera de uso especial, por configuración o por nombre
// (el último tramo de la ruta, así vale para cualquier prefijo y separador: "INBOX.Sent Items", "Correo/Sent"...).
const SYSTEM_NAMES = new Set([
  ...[...SENT_NAMES, ...TRASH_NAMES].map(n => n.replace(/^inbox\./, '')),
  ...['drafts', 'borradores', 'junk', 'junk e-mail', 'spam', 'bulk mail', 'correo no deseado', 'archive', 'archivo']
]);
const MAX_FOLDER_NAME = 200;

export function folderName(v: string): string {
  const name = v.trim();
  if (!name || name.length > MAX_FOLDER_NAME || /[\u0000-\u001f\u007f]/.test(name)) throw new Error(t('Nombre de carpeta no válido.', 'Invalid folder name.'));
  return name;
}

const isInbox = (path: string) => path.toLowerCase() === 'inbox';
/** imapflow antepone el prefijo del servidor (p. ej. "INBOX.") a las rutas que no lo traen; aquí se compara igual. */
const withPrefix = (path: string, prefix: string) => (isInbox(path) || path.toLowerCase().startsWith(prefix.toLowerCase()) ? path : prefix + path);
const sameFolder = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function isSystemFolder(b: ListResponse, prefix: string): boolean {
  const configured = [config.sentFolder, config.trashFolder].some(f => f !== undefined && sameFolder(withPrefix(f, prefix), b.path));
  return isInbox(b.path) || Boolean(b.specialUse) || configured || SYSTEM_NAMES.has(b.name.toLowerCase());
}

/** Carpetas que viven dentro de `box`, a cualquier profundidad. */
const inside = (boxes: ListResponse[], box: ListResponse) => boxes.filter(b => b.path.startsWith(box.path + (box.delimiter || '.')));

export function assertFolderEditable(boxes: ListResponse[], carpeta: string, prefix = ''): ListResponse {
  const wanted = withPrefix(carpeta, prefix);
  const found = boxes.find(b => b.path === carpeta) ?? boxes.find(b => b.path === wanted) ?? (isInbox(carpeta) ? boxes.find(b => isInbox(b.path)) : undefined);
  if (!found) throw new Error(t(`No existe la carpeta ${carpeta}. Usa list_folders para ver los nombres exactos.`, `Folder ${carpeta} does not exist. Use list_folders to see the exact names.`));
  if (isSystemFolder(found, prefix)) throw new Error(t(`${found.path} es una carpeta del sistema: no se renombra ni se borra.`, `${found.path} is a system folder: it cannot be renamed or deleted.`));
  return found;
}

const prefixOf = (client: ImapFlow) => client.namespace?.prefix ?? '';

export async function createFolder(p: { carpeta: string }): Promise<{ carpeta: string; creada: boolean }> {
  assertWritable();
  const carpeta = folderName(p.carpeta);
  return withClient(async client => {
    const res = await client.mailboxCreate(carpeta);
    if (!res) throw new Error(t('El servidor no creó la carpeta.', 'The server did not create the folder.'));
    return { carpeta: res.path, creada: res.created };
  });
}

/** Renombrar arrastra las subcarpetas: no se permite si alguna es del sistema, ni si el destino cae dentro de una del sistema. */
export async function renameFolderOn(client: ImapFlow, carpeta: string, nuevoNombre: string): Promise<{ de: string; a: string; aviso?: string }> {
  const nuevo = folderName(nuevoNombre);
  const prefix = prefixOf(client);
  const boxes = await client.list();
  const box = assertFolderEditable(boxes, carpeta, prefix);
  const hijas = inside(boxes, box);
  const protegida = hijas.find(b => isSystemFolder(b, prefix));
  if (protegida) throw new Error(t(`${box.path} contiene ${protegida.path}, que es una carpeta del sistema: no se renombra.`, `${box.path} contains ${protegida.path}, which is a system folder: it cannot be renamed.`));

  const destino = withPrefix(nuevo, prefix);
  if (boxes.some(b => sameFolder(b.path, destino))) throw new Error(t(`Ya existe una carpeta ${destino}.`, `Folder ${destino} already exists.`));
  const dentroDe = boxes.find(
    b => !isInbox(b.path) && isSystemFolder(b, prefix) && destino.toLowerCase().startsWith((b.path + (b.delimiter || '.')).toLowerCase())
  );
  if (dentroDe) throw new Error(t(`No se mueve una carpeta dentro de ${dentroDe.path}: es del sistema y su contenido puede purgarse.`, `A folder cannot be moved inside ${dentroDe.path}: it is a system folder and its contents may be purged.`));

  const res = await client.mailboxRename(box.path, nuevo);
  if (!res) throw new Error(t('El servidor no renombró la carpeta.', 'The server did not rename the folder.'));

  // RENAME no mueve las suscripciones: sin esto Outlook y el webmail dejan de mostrar la carpeta.
  const sinSuscribir: string[] = [];
  for (const b of [box, ...hijas].filter(b => b.subscribed !== false)) {
    const nueva = res.newPath + b.path.slice(box.path.length);
    await client.mailboxUnsubscribe(b.path);
    if (!(await client.mailboxSubscribe(nueva))) sinSuscribir.push(nueva);
  }
  return {
    de: res.path,
    a: res.newPath,
    aviso: sinSuscribir.length ? t(`Renombrada, pero no se pudo suscribir ${sinSuscribir.join(', ')}: puede no verse en Outlook hasta suscribirla a mano.`, `Renamed, but could not subscribe ${sinSuscribir.join(', ')}: it may not show up in your mail client until you subscribe to it manually.`) : undefined
  };
}

export async function renameFolder(p: { carpeta: string; nuevo_nombre: string }) {
  assertWritable();
  return withClient(client => renameFolderOn(client, p.carpeta, p.nuevo_nombre));
}

export type DeleteFolderParams = { carpeta: string; confirmar?: boolean; correos_esperados?: number };
export type DeleteFolderResult =
  | { borrada: false; carpeta: string; correos: number; aviso: string }
  | { borrada: true; carpeta: string; correos_borrados: number };

/**
 * Borrar una carpeta se lleva sus correos sin pasar por la Papelera. Primero se cuenta; solo se borra con confirmar
 * y con el mismo conteo que vio el usuario (correos_esperados), así no se borra más de lo que aprobó.
 */
export async function deleteFolderOn(client: ImapFlow, p: DeleteFolderParams): Promise<DeleteFolderResult> {
  const boxes = await client.list();
  const box = assertFolderEditable(boxes, p.carpeta, prefixOf(client));
  const hijas = inside(boxes, box).map(b => b.path);
  if (hijas.length) throw new Error(t(`${box.path} tiene subcarpetas (${hijas.join(', ')}). Borra o mueve primero esas.`, `${box.path} has subfolders (${hijas.join(', ')}). Delete or move those first.`));
  const status = await client.status(box.path, { messages: true });
  if (!status || status.messages === undefined) throw new Error(t(`El servidor no dijo cuántos correos hay en ${box.path}; no se borró.`, `The server did not say how many emails are in ${box.path}; it was not deleted.`));
  const correos = status.messages;
  if (!p.confirmar) {
    return {
      borrada: false,
      carpeta: box.path,
      correos,
      aviso:
        t(`No se borró nada. ${box.path} tiene ${correos} correos que se perderían para siempre (no van a la Papelera). ` +
        `Si el usuario lo confirma, repite con confirmar: true y correos_esperados: ${correos}.`, `Nothing was deleted. ${box.path} has ${correos} emails that would be lost permanently (they do not go to the Trash). ` +
        `If the user confirms, repeat with confirmar: true and correos_esperados: ${correos}.`)
    };
  }
  if (p.correos_esperados !== correos) {
    throw new Error(t(`No se borró: ${box.path} tiene ${correos} correos y se esperaban ${p.correos_esperados ?? 'sin indicar'}. Dile al usuario el número actual y vuelve a confirmar.`, `Not deleted: ${box.path} has ${correos} emails but the expected count was ${p.correos_esperados ?? 'not given'}. Tell the user the current number and confirm again.`));
  }
  if (!(await client.mailboxDelete(box.path))) throw new Error(t('El servidor no borró la carpeta.', 'The server did not delete the folder.'));
  await client.mailboxUnsubscribe(box.path); // que no quede como carpeta fantasma en Outlook
  return { borrada: true, carpeta: box.path, correos_borrados: correos };
}

export async function deleteFolder(p: DeleteFolderParams): Promise<DeleteFolderResult> {
  assertWritable();
  return withClient(client => deleteFolderOn(client, p));
}

export async function checkSmtp(): Promise<string> {
  await smtp().verify();
  return `${config.smtp.host}:${config.smtp.port}`;
}
