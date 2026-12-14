// Llena el buzón de demostración con correos inventados. Ver demo/README.md.
// Solo habla con 127.0.0.1: no puede tocar un buzón real.
import { ImapFlow } from 'imapflow';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';

const ME = 'demo@example.test';
const DAY = 24 * 60 * 60 * 1000;
const pdf = name => ({ filename: name, content: '%PDF-1.4 demo', contentType: 'application/pdf' });

// días atrás, remitente, asunto, texto, extras
const MAILS = [
  [0.1, 'Ana Torres <ana@clientes.example.test>', 'Propuesta de renovación', 'Hola:\n\n¿Podemos mover la reunión al jueves a las 10? También necesito saber si la propuesta incluye soporte los fines de semana.\n\nGracias,\nAna'],
  [0.3, 'Hosting Norte <facturas@hostingnorte.example.test>', 'Factura F-2041 del servidor', 'Adjuntamos tu factura. Total: $1,180.00. Vence en 10 días.', { attachments: [pdf('F-2041.pdf')] }],
  [0.6, 'Boletín Ofertas <boletin@ofertas.example.test>', '¡Últimas horas! 70% de descuento', 'No te lo pierdas.'],
  [1.2, 'Papelería Luna <ventas@luna.example.test>', 'Factura 8835 de tu pedido', 'Gracias por tu compra. Total: $642.50.', { attachments: [pdf('8835.pdf')] }],
  [1.5, 'Luis Vega <luis@clientes.example.test>', 'Accesos para el equipo nuevo', 'Hola, entran dos personas el lunes. ¿Me ayudas con sus cuentas?'],
  [2.1, 'Boletín Ofertas <boletin@ofertas.example.test>', 'Lo más vendido de la semana', 'Mira nuestra selección.'],
  [2.4, 'Telefonía Sur <cobranza@telsur.example.test>', 'Tu factura de telefonía', 'Total del periodo: $899.00.', { attachments: [pdf('telefonia.pdf')] }],
  [3.2, 'Marta Ruiz <marta@contable.example.test>', 'Cierre de mes', 'Cuando tengas las facturas del mes, mándamelas juntas por favor.', { seen: true }],
  [4.5, 'Luis Vega <luis@clientes.example.test>', 'Re: Impresora de recepción', 'Ya quedó, mil gracias.', { seen: true }],
  [6, 'Ana Torres <ana@clientes.example.test>', 'Minuta de la reunión', 'Te comparto la minuta. Cualquier cambio me dices.', { seen: true, attachments: [pdf('minuta.pdf')] }]
];

const client = new ImapFlow({
  host: '127.0.0.1',
  port: 3993,
  secure: true,
  auth: { user: ME, pass: 'demo' },
  tls: { rejectUnauthorized: false }, // certificado de prueba del contenedor
  logger: false
});
await client.connect();
try {
  for (const box of await client.list()) if (box.path.toUpperCase() !== 'INBOX') await client.mailboxDelete(box.path);
  const lock = await client.getMailboxLock('INBOX');
  try {
    if (client.mailbox.exists) await client.messageDelete('1:*');
  } finally {
    lock.release();
  }
  for (const folder of ['Sent', 'Trash', 'Facturas']) await client.mailboxCreate(folder);
  for (const [ago, from, subject, text, { seen, attachments } = {}] of MAILS.toReversed()) {
    const date = new Date(Date.now() - ago * DAY);
    const raw = await new MailComposer({ from, to: ME, subject, text, date, attachments }).compile().build();
    await client.append('INBOX', raw, seen ? ['\\Seen'] : [], date);
  }
  console.log(`Buzón de demostración listo: ${MAILS.length} correos.`);
} finally {
  await client.logout();
}
