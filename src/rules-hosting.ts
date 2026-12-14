import http from 'node:http';
import https from 'node:https';
import { z } from 'zod';
import { config } from './config.js';
import { t } from './i18n.js';
import { withClient } from './imap.js';
import { emails, findTrash } from './actions.js';
import type { Condicion } from './rules-local.js';

// Reglas que aplica el hosting (cPanel): mover a carpeta, borrar (a la Papelera) y reenviar.
// Son filtros del propio servidor de correo: actúan al instante y aunque este MCP esté apagado.
// Se administran por la API del webmail con el usuario y la contraseña del buzón, iniciando sesión como lo hace el navegador
// (la autenticación básica no se acepta). Comprobado contra el hosting real el 2026-12-11:
// - POST /login/?login_only=1 devuelve {"status":1,"security_token":"/cpsess…"} y una cookie de sesión.
// - Una carpeta IMAP "INBOX.Facturas" se escribe "/.Facturas" como destino de un filtro.
// - El destino "/" entrega en la bandeja de entrada; el hosting lo guarda y lo devuelve como "/.".
// ponytail: una sesión nueva por operación; son llamadas esporádicas. Si se vuelven frecuentes, reutilizar la sesión.

const TIMEOUT_MS = 30_000; // plazo total de cada petición, no solo de inactividad
const LOGOUT_TIMEOUT_MS = 5_000;
const MAX_BODY = 1024 * 1024;
const INBOX_DEST = '/'; // "entregar en la bandeja de entrada"
const INBOX_DEST_STORED = '/.'; // así lo devuelve list_filters
const PARTS = { de: '$header_from:', para: '$header_to:', asunto: '$header_subject:' } as const;

type Res = { status: number; setCookie: string[]; body: string };

function request(url: string, method: 'GET' | 'POST', form?: [string, string][], cookie?: string, timeoutMs = TIMEOUT_MS): Promise<Res> {
  const u = new URL(url);
  const body = form && method === 'POST' ? new URLSearchParams(form).toString() : undefined;
  if (form && method === 'GET') for (const [k, v] of form) u.searchParams.append(k, v);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) Object.assign(headers, { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(body)) });
  const lib = u.protocol === 'http:' ? http : https; // http solo se admite hacia esta misma máquina (lo valida config.ts)
  return new Promise((resolve, reject) => {
    const fail = (e: Error) =>
      reject(new Error(t(`No pude conectar con el webmail del hosting (${u.host}): ${/Abort|Timeout/.test(e.name) ? 'no respondió a tiempo' : e.message}`, `Could not connect to the host webmail (${u.host}): ${/Abort|Timeout/.test(e.name) ? 'it did not respond in time' : e.message}`)));
    const req = lib.request(u, { method, headers, signal: AbortSignal.timeout(timeoutMs), rejectUnauthorized: config.imap.rejectUnauthorized }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        chunks.push(c);
        if ((size += c.length) > MAX_BODY) req.destroy(new Error(t('respuesta demasiado grande', 'response too large')));
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, setCookie: res.headers['set-cookie'] ?? [], body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end(body);
  });
}

const json = (body: string): Record<string, unknown> | undefined => {
  try {
    const v = JSON.parse(body);
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined; // p. ej. la página de inicio de sesión en HTML
  }
};

export type Call = (func: string, params: [string, string][], method?: 'GET' | 'POST') => Promise<unknown>;

/** Abre sesión en el webmail, corre `fn` y la cierra pase lo que pase. */
export async function withWebmail<T>(fn: (call: Call) => Promise<T>): Promise<T> {
  const base = config.webmailUrl;
  const login = await request(`${base}/login/?login_only=1`, 'POST', [['user', config.imap.user], ['pass', config.imap.pass]]);
  const token = json(login.body)?.security_token;
  if (login.status !== 200 && login.status !== 401 && login.status !== 403) throw new Error(t(`El webmail del hosting contestó ${login.status} al iniciar sesión; no parece un problema de contraseña.`, `The host webmail answered ${login.status} at sign-in; it does not look like a password problem.`));
  if (typeof token !== 'string' || !/^\/cpsess\w+$/.test(token)) {
    throw new Error(t('El webmail del hosting no aceptó el usuario y la contraseña del buzón. Las reglas de mover, borrar y reenviar necesitan ese acceso.', 'The host webmail did not accept the mailbox user and password. Move, delete and forward rules need that access (cPanel hosting only).'));
  }
  const cookie = login.setCookie.map(c => c.split(';')[0]).join('; ');
  const call: Call = async (func, params, method = 'POST') => {
    const res = json((await request(`${base}${token}/execute/Email/${func}`, method, params, cookie)).body);
    if (!res) throw new Error(t(`El webmail no contestó como se esperaba a ${func}.`, `The webmail gave an unexpected answer to ${func}.`));
    if (res.status !== 1) throw new Error(t(`El hosting rechazó ${func}: ${([res.errors].flat().filter(Boolean).join('; ') || 'sin detalle').slice(0, 300)}`, `The host rejected ${func}: ${([res.errors].flat().filter(Boolean).join('; ') || 'no details').slice(0, 300)}`));
    return res.data;
  };
  try {
    return await fn(call);
  } finally {
    await request(`${base}${token}/logout/`, 'GET', undefined, cookie, LOGOUT_TIMEOUT_MS).catch(() => {}); // la sesión caduca sola si esto falla
  }
}

// ----- Traducción regla <-> filtro de cPanel -----

export type AccionHosting = { accion: 'mover'; carpeta: string } | { accion: 'borrar' } | { accion: 'reenviar'; a: string };
export type HostRule =
  | ({ nombre: string; donde: 'hosting'; condicion: Condicion; desactivada?: true } & AccionHosting)
  | { nombre: string; donde: 'hosting'; creada_fuera_del_mcp: true; detalle: unknown };

/** Los valores acaban dentro de un archivo de filtro de Exim, donde $ \ y " tienen significado: no se admiten. */
export function safeValue(v: string, campo: string): string {
  const valor = v.trim();
  if (!valor || valor.length > 200 || /[\u0000-\u001f\u007f"\\$]/.test(valor)) throw new Error(t(`${campo} no válido para una regla del hosting (no puede llevar comillas, \\ ni $).`, `${campo} is not valid for a host rule (it cannot contain quotes, \\ or $).`));
  return valor;
}

// En disco las carpetas se llaman distinto si llevan acentos o "&" (UTF-7 de IMAP), y "/" o ".." saldrían del buzón:
// hasta comprobar qué espera el hosting en esos casos, solo se aceptan tramos de letras ASCII, números, espacio, - y _.
const FOLDER_OK = /^[A-Za-z0-9_-]([A-Za-z0-9 _-]*[A-Za-z0-9_-])?(\.[A-Za-z0-9_-]([A-Za-z0-9 _-]*[A-Za-z0-9_-])?)*$/;

/** "INBOX.Clientes.Acme" -> "/.Clientes.Acme". Solo para la forma de carpetas comprobada: prefijo "INBOX." y separador ".". */
export function folderToDest(path: string, prefix: string, delimiter: string): string {
  if (prefix !== 'INBOX.' || delimiter !== '.') throw new Error(t('Este hosting organiza las carpetas de una forma que las reglas de mover todavía no soportan.', 'This host organizes folders in a way that move rules do not support yet.'));
  if (!path.startsWith(prefix) || !FOLDER_OK.test(path.slice(prefix.length))) {
    throw new Error(t(`${path} no sirve como destino de una regla: el nombre solo puede llevar letras sin acento, números, espacios, guiones y guion bajo. Renombra la carpeta o usa otra.`, `${path} cannot be a rule destination: the name may only contain unaccented letters, numbers, spaces, hyphens and underscores. Rename the folder or use another one.`));
  }
  return `/.${path.slice(prefix.length)}`;
}
export const destToFolder = (dest: string) => (dest.startsWith('/.') && FOLDER_OK.test(dest.slice(2)) ? `INBOX.${dest.slice(2)}` : undefined);

/** Una condición como "@" o "a" atraparía casi todo el correo: en reglas que mueven, borran o reenvían solas, se pide algo específico. */
function condValue(v: string, campo: string): string {
  const valor = safeValue(v, campo);
  if ((valor.match(/[\p{L}\p{N}]/gu) ?? []).length < 3) throw new Error(t(`${campo} es demasiado general para una regla del hosting: pon al menos 3 letras o números.`, `${campo} is too general for a host rule: use at least 3 letters or numbers.`));
  return valor;
}
/** Nombre de filtro conservador: lo que el hosting devuelve igual que se le mandó, para poder encontrarlo y borrarlo después. */
export function ruleName(v: string): string {
  const valor = v.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/.test(valor)) throw new Error(t('nombre no válido para una regla del hosting: solo letras sin acento, números, espacios, puntos y guiones.', 'nombre is not valid for a host rule: only unaccented letters, numbers, spaces, dots and hyphens.'));
  return valor;
}

export type Step = { action: 'save' | 'deliver'; dest: string };

export function toFilterParams(account: string, nombre: string, c: Condicion, steps: Step[]): [string, string][] {
  const conds = (Object.keys(PARTS) as (keyof typeof PARTS)[]).filter(k => c[k] !== undefined).map(k => [PARTS[k], condValue(c[k]!, k)] as const);
  if (conds.length === 0) throw new Error(t('Indica al menos una condición: de, para o asunto.', 'Give at least one condition: de, para or asunto.'));
  return [
    ['account', account],
    ['filtername', ruleName(nombre)],
    ...conds.flatMap(([part, val], i): [string, string][] => [[`part${i + 1}`, part], [`match${i + 1}`, 'contains'], [`val${i + 1}`, val], [`opt${i + 1}`, 'and']]),
    ...steps.flatMap((s, i): [string, string][] => [[`action${i + 1}`, s.action], [`dest${i + 1}`, s.dest]])
  ];
}

const filterSchema = z.object({
  filtername: z.string(),
  enabled: z.unknown().optional(),
  rules: z.array(z.object({ part: z.string(), match: z.string(), val: z.string(), opt: z.string().nullish() })),
  actions: z.array(z.object({ action: z.string(), dest: z.unknown() }))
});

/** Lee un filtro del hosting. Si no tiene la forma que crea este MCP, se lista tal cual, sin interpretarlo. */
export function fromFilter(raw: unknown, trash: string | undefined): HostRule {
  const f = filterSchema.safeParse(raw);
  const nombre = f.success ? f.data.filtername : String((raw as { filtername?: unknown })?.filtername ?? t('(sin nombre)', '(no name)'));
  const fuera: HostRule = { nombre, donde: 'hosting', creada_fuera_del_mcp: true, detalle: raw };
  if (!f.success) return fuera;
  const { rules, actions } = f.data;
  const condicion: Condicion = {};
  for (const r of rules) {
    const campo = (Object.keys(PARTS) as (keyof typeof PARTS)[]).find(k => PARTS[k] === r.part);
    if (!campo || r.match !== 'contains' || condicion[campo] !== undefined || (rules.length > 1 && r.opt !== 'and')) return fuera;
    condicion[campo] = r.val;
  }
  const apagada = f.data.enabled !== undefined && !Number(f.data.enabled) ? { desactivada: true as const } : {};
  const base = { nombre, donde: 'hosting' as const, condicion, ...apagada };
  const [a, b] = actions;
  if (rules.length && actions.length === 1 && a.action === 'save' && typeof a.dest === 'string') {
    const carpeta = destToFolder(a.dest);
    if (carpeta) return carpeta === trash ? { ...base, accion: 'borrar' } : { ...base, accion: 'mover', carpeta };
  }
  if (rules.length && actions.length === 2 && a.action === 'deliver' && typeof a.dest === 'string' && b.action === 'save' && (b.dest === INBOX_DEST || b.dest === INBOX_DEST_STORED)) {
    return { ...base, accion: 'reenviar', a: a.dest };
  }
  return fuera;
}

/** Una regla de reenviar copia en silencio todo correo futuro: solo se permite hacia destinos que el dueño puso en FORWARD_RULE_ALLOW. */
export function forwardTarget(a: string): string {
  const addr = emails([a])[0]?.toLowerCase();
  if (!addr || !/^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(addr)) throw new Error(t('Para reenviar indica una sola dirección de correo, sin nombre ni caracteres especiales.', 'To forward, give a single email address, without a name or special characters.'));
  if (config.forwardRuleAllow.length === 0) throw new Error(t('Las reglas de reenviar están apagadas: FORWARD_RULE_ALLOW está vacío en .env. Solo el dueño del servidor puede activarlas.', 'Forwarding rules are off: FORWARD_RULE_ALLOW is empty in .env. Only the server owner can turn them on.'));
  const dominio = addr.split('@')[1];
  if (!config.forwardRuleAllow.some(p => (p.includes('@') ? p === addr : p === dominio))) {
    throw new Error(t(`No se permite reenviar a ${addr}: no está en FORWARD_RULE_ALLOW. Solo el dueño del servidor puede agregarlo en .env.`, `Forwarding to ${addr} is not allowed: it is not in FORWARD_RULE_ALLOW. Only the server owner can add it in .env.`));
  }
  return addr;
}

// ----- Operaciones -----

const filtersOf = async (call: Call): Promise<unknown[]> => {
  const data = await call('list_filters', [['account', config.imap.user]], 'GET');
  return Array.isArray(data) ? data : [];
};
const nameOf = (f: unknown) => String((f as { filtername?: unknown })?.filtername ?? '');

export async function listHostRules(trash: string | undefined, call: Call): Promise<HostRule[]> {
  return (await filtersOf(call)).map(f => fromFilter(f, trash));
}

export async function createHostRuleWith(call: Call, nombre: string, c: Condicion, steps: Step[]): Promise<void> {
  const params = toFilterParams(config.imap.user, nombre, c, steps);
  // store_filter con un nombre que ya existe lo sobrescribe: se comprueba antes.
  // ponytail: comprobar y guardar no es atómico; dos altas simultáneas con el mismo nombre dejarían solo la segunda (ambas validadas).
  if ((await filtersOf(call)).some(f => nameOf(f).toLowerCase() === nombre.trim().toLowerCase())) throw new Error(t(`Ya existe en el hosting una regla llamada "${nombre.trim()}".`, `A rule named "${nombre.trim()}" already exists on the host.`));
  await call('store_filter', params);
}

export async function deleteHostRuleWith(call: Call, nombre: string): Promise<void> {
  const real = (await filtersOf(call)).map(nameOf).find(n => n.toLowerCase() === nombre.trim().toLowerCase());
  if (!real) throw new Error(t(`No existe en el hosting una regla llamada "${nombre.trim()}". Usa list_rules.`, `There is no rule named "${nombre.trim()}" on the host. Use list_rules.`));
  await call('delete_filter', [['account', config.imap.user], ['filtername', real]]);
}

/** La carpeta destino debe existir tal cual (con o sin el prefijo del servidor); no se recorta ni se adivina. */
export function existingFolder(paths: string[], carpeta: string, prefix: string): string {
  const found = paths.find(p => p === carpeta) ?? paths.find(p => p === prefix + carpeta);
  if (!found) throw new Error(t(`No existe la carpeta ${carpeta}. Créala primero con create_folder o usa list_folders para ver los nombres exactos.`, `Folder ${carpeta} does not exist. Create it first with create_folder or use list_folders to see the exact names.`));
  return found;
}

/** Resuelve por IMAP lo que la regla necesita del buzón (carpeta destino, Papelera) y devuelve los pasos del filtro. */
export async function stepsFor(a: AccionHosting): Promise<Step[]> {
  if (a.accion === 'reenviar') return [{ action: 'deliver', dest: forwardTarget(a.a) }, { action: 'save', dest: INBOX_DEST }];
  return withClient(async client => {
    const prefix = client.namespace?.prefix ?? '';
    const delimiter = client.namespace?.delimiter ?? '.';
    let destino: string | undefined;
    if (a.accion === 'borrar') {
      destino = await findTrash(client);
      if (!destino) throw new Error(t('No encontré la Papelera. Pon su nombre en TRASH_FOLDER (usa list_folders para verlo).', 'Could not find the Trash folder. Set its name in TRASH_FOLDER (use list_folders to see it).'));
    } else {
      destino = existingFolder((await client.list()).map(b => b.path), a.carpeta, prefix);
    }
    const full = destino.startsWith(prefix) ? destino : prefix + destino;
    return [{ action: 'save', dest: folderToDest(full, prefix, delimiter) }];
  });
}

export const trashFolder = () => withClient(findTrash);
