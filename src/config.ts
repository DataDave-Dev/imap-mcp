import 'dotenv/config';
import { z } from 'zod';

const TRUE = ['1', 'true', 'si', 'sí', 'yes', 'on'];
const FALSE = ['0', 'false', 'no', 'off'];
// Un valor desconocido detiene el arranque: tomarlo como false apagaría un control (READ_ONLY, verificación TLS) sin avisar.
export const bool = z
  .string()
  .optional()
  .transform(v => v?.trim().toLowerCase() || undefined)
  .pipe(z.enum([...TRUE, ...FALSE], 'Usa true o false').optional())
  .transform(v => (v === undefined ? undefined : TRUE.includes(v)));

const schema = z.object({
  // Correo
  IMAP_HOST: z.string().min(1, 'Falta IMAP_HOST'),
  IMAP_PORT: z.coerce.number().int().positive().default(993),
  IMAP_SECURE: bool, // true = TLS directo (993). false = STARTTLS (143)
  IMAP_USER: z.string().min(1, 'Falta IMAP_USER'),
  IMAP_PASS: z.string().min(1, 'Falta IMAP_PASS'),
  IMAP_TLS_REJECT_UNAUTHORIZED: bool, // pon false solo si el hosting usa un certificado vencido o propio

  // Envío (SMTP). Si no los pones, se usan los datos de IMAP.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_SECURE: bool, // true = TLS directo (465). false = STARTTLS (587)
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  FROM_NAME: z.string().optional(), // nombre que verá el destinatario, p. ej. "Soporte Mi Empresa"
  SAVE_SENT: bool, // guardar copia en Enviados (por defecto sí)
  SENT_FOLDER: z.string().optional(), // si no se encuentra sola
  TRASH_FOLDER: z.string().optional(), // si no se encuentra sola

  READ_ONLY: bool, // true = apaga enviar, contestar, reenviar, mover, marcar y borrar

  // Servidor
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('127.0.0.1'), // 0.0.0.0 solo dentro de Docker
  PUBLIC_URL: z
    .string()
    .url('PUBLIC_URL debe ser una URL, por ejemplo https://tu-maquina.tu-red.ts.net')
    .transform(v => v.replace(/\/+$/, '')),
  ADMIN_PASSWORD: z.string().min(16, 'ADMIN_PASSWORD debe tener al menos 16 caracteres (usa npm run nuevo-secreto)'),
  STATIC_TOKEN: z
    .string()
    .optional()
    .transform(v => (v ? v : undefined))
    .refine(v => v === undefined || v.length >= 32, 'STATIC_TOKEN debe tener al menos 32 caracteres'),
  DATA_DIR: z.string().default('./data'),
  ALLOWED_REDIRECT_HOSTS: z.string().default('claude.ai,claude.com,localhost,127.0.0.1'),
  MAX_RESULTS: z.coerce.number().int().positive().max(200).default(50),
  // Webmail de cPanel: por ahí se crean los filtros del hosting (reglas de mover, borrar y reenviar). Por defecto https://IMAP_HOST:2096
  WEBMAIL_URL: z
    .string()
    .optional()
    .transform(v => (v ? v.replace(/\/+$/, '') : undefined))
    .refine(v => v === undefined || /^https:\/\//i.test(v) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(v), 'WEBMAIL_URL debe empezar con https:// (la contraseña del buzón viaja por ahí)'),
  // A quién puede reenviar una regla: direcciones o dominios separados por coma. Vacío = las reglas de reenviar están apagadas.
  FORWARD_RULE_ALLOW: z.string().default(''),
  RULES_INTERVAL_MIN: z.coerce.number().int().min(1).max(1440).default(2) // cada cuántos minutos se revisa la entrada para las reglas del MCP
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Configuración incompleta en .env:');
  for (const issue of parsed.error.issues) console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  process.exit(1);
}

const env = parsed.data;

export const config = {
  imap: {
    host: env.IMAP_HOST,
    port: env.IMAP_PORT,
    secure: env.IMAP_SECURE ?? env.IMAP_PORT === 993,
    user: env.IMAP_USER,
    pass: env.IMAP_PASS,
    rejectUnauthorized: env.IMAP_TLS_REJECT_UNAUTHORIZED ?? true
  },
  smtp: {
    host: env.SMTP_HOST || env.IMAP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE ?? env.SMTP_PORT === 465,
    user: env.SMTP_USER || env.IMAP_USER,
    pass: env.SMTP_PASS || env.IMAP_PASS,
    rejectUnauthorized: env.IMAP_TLS_REJECT_UNAUTHORIZED ?? true
  },
  fromName: env.FROM_NAME,
  saveSent: env.SAVE_SENT ?? true,
  sentFolder: env.SENT_FOLDER,
  trashFolder: env.TRASH_FOLDER,
  readOnly: env.READ_ONLY ?? false,
  port: env.PORT,
  host: env.HOST,
  publicUrl: env.PUBLIC_URL,
  mcpUrl: `${env.PUBLIC_URL}/mcp`,
  adminPassword: env.ADMIN_PASSWORD,
  staticToken: env.STATIC_TOKEN,
  dataDir: env.DATA_DIR,
  allowedRedirectHosts: env.ALLOWED_REDIRECT_HOSTS.split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  maxResults: env.MAX_RESULTS,
  rulesIntervalMin: env.RULES_INTERVAL_MIN,
  webmailUrl: env.WEBMAIL_URL ?? `https://${env.IMAP_HOST}:2096`,
  forwardRuleAllow: env.FORWARD_RULE_ALLOW.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
};
