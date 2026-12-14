import { config } from './config.js';
import { t } from './i18n.js';
import { assertWritable } from './actions.js';
import { createRule, deleteRule, listRules, hasLocalRule, type AccionLocal, type Condicion } from './rules-local.js';
import { withWebmail, listHostRules, createHostRuleWith, deleteHostRuleWith, stepsFor, trashFolder, type AccionHosting } from './rules-hosting.js';

// Una sola interfaz para las reglas; el motor lo decide la acción:
// - mover, borrar, reenviar  -> filtro del hosting (al instante, siempre).
// - marcar_leido, destacar, contestar -> este servidor (cada pocos minutos, solo prendido).
// El hosting actúa antes: lo que una regla suya movió o borró ya no está en la bandeja y las del MCP no lo ven.

export const ACCIONES_HOSTING = ['mover', 'borrar', 'reenviar'] as const;
export const ACCIONES_MCP = ['marcar_leido', 'destacar', 'contestar'] as const;
export type RuleInput = {
  nombre: string;
  de?: string;
  para?: string;
  asunto?: string;
  accion: AccionLocal | (typeof ACCIONES_HOSTING)[number];
  texto?: string;
  carpeta?: string;
  reenviar_a?: string;
};

function hostingAction(p: RuleInput): AccionHosting | undefined {
  if (p.accion === 'mover') {
    if (!p.carpeta?.trim()) throw new Error(t('Para mover hace falta la carpeta destino.', 'Moving requires the destination folder (carpeta).'));
    return { accion: 'mover', carpeta: p.carpeta };
  }
  if (p.accion === 'borrar') return { accion: 'borrar' };
  if (p.accion === 'reenviar') {
    if (!p.reenviar_a?.trim()) throw new Error(t('Para reenviar hace falta reenviar_a.', 'Forwarding requires reenviar_a.'));
    return { accion: 'reenviar', a: p.reenviar_a };
  }
  return undefined;
}

export async function createAnyRule(p: RuleInput) {
  assertWritable();
  const hosting = hostingAction(p);
  if (!hosting && !config.localRules) {
    throw new Error(t('Las reglas de marcar, destacar y contestar están apagadas en este modo: necesitan el servidor siempre prendido.', 'Mark, flag and reply rules are off in this mode: they need the server to be always running.'));
  }
  if (!hosting) return createRule({ ...p, accion: p.accion as AccionLocal });
  if (config.localRules && hasLocalRule(p.nombre)) throw new Error(t(`Ya existe una regla llamada "${p.nombre.trim()}" (en el MCP). Usa otro nombre.`, `A rule named "${p.nombre.trim()}" already exists (in the MCP server). Use another name.`));
  const condicion: Condicion = { de: p.de?.trim() || undefined, para: p.para?.trim() || undefined, asunto: p.asunto?.trim() || undefined };
  const steps = await stepsFor(hosting);
  await withWebmail(call => createHostRuleWith(call, p.nombre, condicion, steps));
  return {
    creada: true,
    donde: 'hosting',
    regla: { nombre: p.nombre.trim(), condicion, ...hosting },
    aviso: t('La aplica el servidor de correo al instante a los correos que lleguen a partir de ahora, aunque este MCP esté apagado. Las condiciones "de" y "para" miran el encabezado completo (nombre y dirección).', 'The mail host applies it instantly to emails that arrive from now on, even when this MCP server is off. The "de" and "para" conditions match the full header (name and address).')
  };
}

export async function listAllRules() {
  const local = config.localRules ? listRules() : { reglas: [] }; // apagadas: ni se crea la carpeta data
  const mcp_revisa_cada_min = config.localRules ? config.rulesIntervalMin : undefined;
  try {
    const trash = await trashFolder().catch(() => undefined);
    const hosting = await withWebmail(call => listHostRules(trash, call));
    return { reglas: [...hosting, ...local.reglas], mcp_revisa_cada_min };
  } catch (e) {
    // Las del MCP se muestran igual: que el webmail esté caído no debe esconderlas.
    return { reglas: local.reglas, mcp_revisa_cada_min, aviso: t(`No pude leer las reglas del hosting: ${e instanceof Error ? e.message : e}`, `Could not read the host rules: ${e instanceof Error ? e.message : e}`) };
  }
}

export async function deleteAnyRule(p: { nombre: string; donde?: 'hosting' | 'mcp' }) {
  assertWritable();
  if (config.localRules && (p.donde === 'mcp' || (p.donde === undefined && hasLocalRule(p.nombre)))) {
    const r = deleteRule(p);
    // No se consulta el hosting para no depender del webmail al borrar una regla local; por si hubiera otra con el mismo nombre:
    return p.donde ? r : { ...r, aviso: t('Se borró la regla del MCP. Si list_rules muestra otra con el mismo nombre en el hosting, bórrala con donde: "hosting".', 'The MCP rule was deleted. If list_rules shows another one with the same name on the host, delete it with donde: "hosting".') };
  }
  await withWebmail(call => deleteHostRuleWith(call, p.nombre));
  return { borrada: true, nombre: p.nombre.trim(), donde: 'hosting' };
}
