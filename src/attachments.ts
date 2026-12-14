import { open, readdir, realpath } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ImapFlow } from 'imapflow';
import { config } from './config.js';
import { t } from './i18n.js';
import { loadMessage, withFolder } from './imap.js';

// Adjuntos nuevos para enviar y contestar. Cada uno sale de un solo lugar:
// - texto: contenido escrito en la llamada (un CSV, una nota).
// - archivo: un archivo de ATTACH_DIR. Sin ATTACH_DIR está apagado.
// - uid: un adjunto de otro correo del buzón.
// Un correo puede traer instrucciones para que Claude mande archivos privados. Por eso nunca se lee fuera de ATTACH_DIR,
// ni siguiendo enlaces simbólicos, ni archivos o carpetas ocultos (.env, .ssh).

export const MAX_ATTACHMENTS = 10;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024; // muchos servidores rechazan correos de más de 25 MB ya codificados

export type AttachmentInput = { nombre?: string; texto?: string; archivo?: string; carpeta?: string; uid?: number };
export type Attachment = { filename: string; content: Buffer };
type Loader = (carpeta: string, uid: number) => Promise<{ parsed: { attachments: { filename?: string; content: Buffer }[] }; cortado: boolean }>;

const tooBig = () => new Error(t('Los adjuntos pesan más de 20 MB en total. Quita alguno o comparte un enlace.', 'The attachments are larger than 20 MB in total. Remove some or share a link.'));

function cleanName(v: string | undefined): string {
  const name = v?.trim() ?? '';
  if (!name || name.length > 200 || /[\u0000-\u001f\u007f/\\]/.test(name)) {
    throw new Error(t('Cada adjunto necesita un nombre de archivo válido, sin barras.', 'Each attachment needs a valid file name (nombre), without slashes.'));
  }
  return name;
}

/** Ruta relativa a `dir` si queda dentro y sin tramos ocultos; undefined si no se permite. */
function insideOf(dir: string, full: string): string | undefined {
  const rel = relative(dir, full);
  if (!rel || isAbsolute(rel) || rel.split(sep).some(p => p.startsWith('.'))) return undefined;
  return rel;
}

async function availableFiles(dir: string): Promise<string> {
  const names = (await readdir(dir, { withFileTypes: true })).filter(e => e.isFile() && !e.name.startsWith('.')).map(e => e.name);
  return names.slice(0, 30).join(', ') || t('(ninguno)', '(none)');
}

async function fromFile(archivo: string, dir: string | undefined, maxBytes: number): Promise<{ name: string; content: Buffer }> {
  if (!dir) {
    throw new Error(t('Adjuntar archivos está apagado: ATTACH_DIR está vacío. Solo el dueño del servidor puede activarlo.', 'Attaching files is off: ATTACH_DIR is empty. Only the server owner can turn it on.'));
  }
  const root = await realpath(dir).catch(() => {
    throw new Error(t('La carpeta de ATTACH_DIR no existe.', 'The ATTACH_DIR folder does not exist.'));
  });
  const denied = () => new Error(t('Solo se pueden adjuntar archivos de ATTACH_DIR que no estén ocultos. No busques otra vía.', 'Only non-hidden files inside ATTACH_DIR can be attached. Do not look for another way.'));
  // Se comprueba dos veces: la ruta pedida (para no revelar si existe algo fuera) y la real, ya resueltos los enlaces.
  const asked = [root, resolve(dir)].map(base => resolve(base, archivo)).find(p => insideOf(root, p) ?? insideOf(resolve(dir), p));
  if (!asked) throw denied();
  const real = await realpath(asked).catch(() => undefined);
  if (!real) throw new Error(t(`No existe ${archivo} en ATTACH_DIR. Archivos disponibles: `, `${archivo} does not exist in ATTACH_DIR. Available files: `) + (await availableFiles(root)));
  if (!insideOf(root, real)) throw denied();
  const handle = await open(real, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(t(`${archivo} no es un archivo.`, `${archivo} is not a file.`));
    if (info.size > maxBytes) throw tooBig();
    return { name: basename(real), content: await handle.readFile() };
  } finally {
    await handle.close();
  }
}

async function fromEmail(a: AttachmentInput, load: Loader): Promise<{ name: string; content: Buffer }> {
  const nombre = cleanName(a.nombre);
  const { parsed, cortado } = await load(a.carpeta ?? 'INBOX', a.uid!);
  if (cortado) throw new Error(t(`El correo uid ${a.uid} pesa más de 20 MB; no puedo tomar sus adjuntos sin cortarlos.`, `Email uid ${a.uid} is larger than 20 MB; its attachments cannot be taken without cutting them off.`));
  const found = parsed.attachments.filter(x => x.filename === nombre);
  if (found.length === 1) return { name: nombre, content: found[0].content };
  if (found.length > 1) throw new Error(t(`El correo uid ${a.uid} tiene varios adjuntos llamados ${nombre}; reenvíalo completo.`, `Email uid ${a.uid} has several attachments named ${nombre}; forward it instead.`));
  const names = parsed.attachments.map(x => x.filename).filter(Boolean).join(', ') || t('(ninguno)', '(none)');
  throw new Error(t(`El correo uid ${a.uid} no tiene un adjunto llamado ${nombre}. Tiene: ${names}`, `Email uid ${a.uid} has no attachment named ${nombre}. It has: ${names}`));
}

const loadFromMailbox: Loader = (carpeta, uid) => withFolder(carpeta, (c: ImapFlow) => loadMessage(c, uid, carpeta));

/** Reúne los adjuntos antes de enviar nada: si uno falla, el correo no sale. */
export async function resolveAttachments(list: AttachmentInput[] | undefined, dir = config.attachDir, load: Loader = loadFromMailbox): Promise<Attachment[]> {
  if ((list?.length ?? 0) > MAX_ATTACHMENTS) throw new Error(t(`Máximo ${MAX_ATTACHMENTS} adjuntos por correo.`, `At most ${MAX_ATTACHMENTS} attachments per email.`));
  const out: Attachment[] = [];
  let total = 0;
  for (const a of list ?? []) {
    if ([a.texto, a.archivo, a.uid].filter(v => v !== undefined).length !== 1) {
      throw new Error(t('Cada adjunto lleva exactamente uno de: texto, archivo o uid.', 'Each attachment takes exactly one of: texto, archivo or uid.'));
    }
    const got =
      a.texto !== undefined
        ? { name: cleanName(a.nombre), content: Buffer.from(a.texto, 'utf8') }
        : a.archivo !== undefined
          ? await fromFile(a.archivo, dir, MAX_TOTAL_BYTES - total)
          : await fromEmail(a, load);
    total += got.content.length;
    if (total > MAX_TOTAL_BYTES) throw tooBig();
    out.push({ filename: a.archivo !== undefined && a.nombre ? cleanName(a.nombre) : got.name, content: got.content });
  }
  return out;
}

/** Lo que se adjuntó de verdad, para que se vea en la respuesta de la herramienta. */
export const summary = (list: Attachment[]) =>
  list.length ? list.map(a => ({ nombre: a.filename, tamano_kb: Math.ceil(a.content.length / 1024) })) : undefined;
