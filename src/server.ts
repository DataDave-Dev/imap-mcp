import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { config } from './config.js';
import { t } from './i18n.js';
import { LocalOAuthProvider } from './auth.js';
import { checkImap } from './imap.js';
import { startRulesLoop } from './rules-local.js';
import { buildMcpServer } from './tools.js';
import { checkSmtp } from './actions.js';

const provider = new LocalOAuthProvider();
const app = express();
app.disable('x-powered-by');
// Tailscale Funnel entrega las peticiones desde localhost; confiamos solo en ese proxy.
app.set('trust proxy', 'loopback');
// Todas las respuestas, incluidas las páginas de /authorize y /consent: no se pueden incrustar en un iframe ni guardar en caché.
// Sin form-action: Chrome lo aplica también a la redirección posterior al envío y bloquearía el regreso a claude.ai.
app.use((_req, res, next) => {
  res.set({
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  });
  next();
});

app.get('/', (_req, res) => {
  res.type('text').send(t('Servidor MCP de correo. La dirección del conector es /mcp.', 'Email MCP server. The connector address is /mcp.'));
});
app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.use(
  mcpAuthRouter({
    provider,
    issuerUrl: new URL(config.publicUrl),
    resourceServerUrl: new URL(config.mcpUrl),
    resourceName: t('Correo (imap-mcp)', 'Email (imap-mcp)'),
    clientRegistrationOptions: { clientSecretExpirySeconds: 0 } // el secreto de cliente no vence (por defecto, 30 días)
  })
);

app.post('/consent', express.urlencoded({ extended: false, limit: '10kb' }), (req, res) => {
  provider.handleConsent(req.body ?? {}, req.ip ?? '', res);
});

const bearer = requireBearerAuth({
  verifier: provider,
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(config.mcpUrl))
});

app.post('/mcp', bearer, express.json({ limit: '1mb' }), async (req, res) => {
  // Modo sin sesión: un servidor MCP nuevo por petición. Sencillo y sin estado que se pierda.
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error(t('Error en /mcp:', 'Error in /mcp:'), e);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: t('Error interno', 'Internal error') }, id: null });
    }
  }
});

const notAllowed: express.RequestHandler = (_req, res) => {
  res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: t('Método no permitido', 'Method not allowed') }, id: null });
};
app.get('/mcp', bearer, notAllowed);
app.delete('/mcp', bearer, notAllowed);

app.listen(config.port, config.host, async (err?: Error) => {
  if (err) {
    console.error(t(`No pude abrir ${config.host}:${config.port}: ${err.message}`, `Could not open ${config.host}:${config.port}: ${err.message}`));
    process.exit(1);
  }
  console.log(t(`Servidor MCP escuchando en http://${config.host}:${config.port}`, `MCP server listening on http://${config.host}:${config.port}`));
  console.log(t(`Dirección para el conector: ${config.mcpUrl}`, `Connector address: ${config.mcpUrl}`));
  try {
    console.log(`IMAP OK: ${await checkImap()}`);
  } catch (e) {
    console.error(t(`IMAP FALLÓ: ${e instanceof Error ? e.message : e}. Revisa IMAP_HOST, IMAP_PORT, IMAP_USER e IMAP_PASS.`, `IMAP FAILED: ${e instanceof Error ? e.message : e}. Check IMAP_HOST, IMAP_PORT, IMAP_USER and IMAP_PASS.`));
  }
  if (config.readOnly) {
    console.log(t('Modo solo lectura: enviar, mover, marcar, borrar, carpetas y reglas están apagados.', 'Read-only mode: sending, moving, marking, deleting, folders and rules are off.'));
  } else {
    console.log(t('Modo escritura: enviar, contestar, reenviar, mover, marcar y borrar están ACTIVOS (READ_ONLY=true los apaga).', 'Write mode: send, reply, forward, move, mark and delete are ACTIVE (READ_ONLY=true turns them off).'));
    try {
      console.log(`SMTP OK: ${await checkSmtp()}`);
    } catch (e) {
      console.error(t(`SMTP FALLÓ: ${e instanceof Error ? e.message : e}. Revisa SMTP_HOST, SMTP_PORT, SMTP_USER y SMTP_PASS.`, `SMTP FAILED: ${e instanceof Error ? e.message : e}. Check SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS.`));
    }
    if (config.localRules) {
      startRulesLoop();
      console.log(t(`Reglas del MCP: se revisa la bandeja de entrada cada ${config.rulesIntervalMin} min.`, `MCP rules: the inbox is checked every ${config.rulesIntervalMin} min.`));
    }
  }
});
