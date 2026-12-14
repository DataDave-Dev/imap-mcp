import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Response } from 'express';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokens, OAuthTokenRevocationRequest } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidGrantError, InvalidTokenError, InvalidClientMetadataError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { config } from './config.js';
import { lang, t } from './i18n.js';

// Servidor OAuth mínimo, solo para ti:
// - Claude se registra solo (Dynamic Client Registration) y usa PKCE S256.
// - Cuando conectas el conector, se abre una página que pide ADMIN_PASSWORD. Sin esa contraseña nadie obtiene token.
// - Los tokens se guardan como hash SHA-256 en DATA_DIR/state.json, así sobreviven a un reinicio.
// - El secreto de cliente OAuth, si el cliente usa uno, queda ahí en texto (el SDK lo compara así); por sí solo no da acceso.

const ACCESS_TTL_S = 60 * 60; // 1 hora
const REFRESH_TTL_S = 30 * 24 * 60 * 60; // 30 días (se renueva con cada uso)
const CODE_TTL_MS = 5 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const UNCONFIRMED_TTL_S = 24 * 60 * 60; // cliente registrado que nadie autorizó

type StoredToken = { clientId: string; expiresAt: number; resource?: string; scopes: string[] };
type State = {
  clients: Record<string, OAuthClientInformationFull>;
  access: Record<string, StoredToken>;
  refresh: Record<string, StoredToken>;
};

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const newSecret = () => randomBytes(32).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

class Store {
  private file: string;
  state: State = { clients: {}, access: {}, refresh: {} };

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'state.json');
    if (existsSync(this.file)) {
      try {
        this.state = { ...this.state, ...JSON.parse(readFileSync(this.file, 'utf8')) };
      } catch {
        console.warn(t('No pude leer state.json; empiezo vacío (tendrás que volver a conectar el conector).', 'Could not read state.json; starting empty (you will have to reconnect the connector).'));
      }
    }
    // El secreto de cliente no vence: quita el vencimiento de 30 días a los clientes guardados por versiones anteriores.
    for (const c of Object.values(this.state.clients)) if (c.client_secret_expires_at) c.client_secret_expires_at = 0;
    this.prune();
  }

  prune() {
    const ahora = now();
    for (const bag of [this.state.access, this.state.refresh]) {
      for (const [k, v] of Object.entries(bag)) if (v.expiresAt < ahora) delete bag[k];
    }
  }

  save() {
    this.prune();
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

type Pending = { clientId: string; params: AuthorizationParams; createdAt: number };
type CodeEntry = { clientId: string; params: AuthorizationParams; createdAt: number };

export function redirectAllowed(uri: string): boolean {
  try {
    const u = new URL(uri);
    const host = u.hostname.toLowerCase();
    if (!config.allowedRedirectHosts.includes(host)) return false;
    if (host === 'localhost' || host === '127.0.0.1') return u.protocol === 'http:' || u.protocol === 'https:';
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

export class LocalOAuthProvider implements OAuthServerProvider {
  private store = new Store(config.dataDir);
  private pending = new Map<string, Pending>();
  private codes = new Map<string, CodeEntry>();
  private failed: { t: number; ip: string }[] = [];
  // Clientes registrados que nadie ha autorizado: solo en memoria, para que una petición sin autenticar no escriba en disco.
  private unconfirmed = new Map<string, OAuthClientInformationFull>();

  private client(id: string) {
    return this.store.state.clients[id] ?? this.unconfirmed.get(id);
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (id: string) => this.client(id),
      registerClient: (client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>) => {
        const bad = (client.redirect_uris ?? []).filter(u => !redirectAllowed(String(u)));
        if (bad.length > 0) {
          throw new InvalidClientMetadataError(t(`redirect_uri no permitida: ${bad.join(', ')}`, `redirect_uri not allowed: ${bad.join(', ')}`));
        }
        const full: OAuthClientInformationFull = {
          ...client,
          client_id: randomBytes(16).toString('hex'),
          client_id_issued_at: now()
        };
        this.gc();
        this.unconfirmed.set(full.client_id, full);
        console.log(t(`Cliente OAuth registrado: ${JSON.stringify(full.client_name ?? full.client_id)}`, `OAuth client registered: ${JSON.stringify(full.client_name ?? full.client_id)}`));
        return full;
      }
    };
  }

  /** Paso 1: Claude manda al navegador aquí. Mostramos la página que pide la contraseña. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.gc();
    const id = newSecret();
    this.pending.set(id, { clientId: client.client_id, params, createdAt: Date.now() });
    res.status(200).type('html').send(loginPage(id, client, params.redirectUri));
  }

  /** Paso 2: el formulario de la página llega aquí (POST /consent). */
  handleConsent(body: Record<string, unknown>, ip: string, res: Response) {
    this.gc();
    const id = String(body.request_id ?? '');
    const pending = this.pending.get(id);
    if (!pending) {
      res.status(400).type('html').send(simplePage(t('La solicitud venció', 'The request expired'), t('Vuelve a conectar el conector desde Claude.', 'Reconnect the connector from Claude.')));
      return;
    }
    const target = new URL(pending.params.redirectUri);
    if (pending.params.state !== undefined) target.searchParams.set('state', pending.params.state);

    if (body.action === 'deny') {
      this.pending.delete(id);
      target.searchParams.set('error', 'access_denied');
      res.redirect(302, target.href);
      return;
    }

    // Freno a fuerza bruta: 10 intentos fallidos en 15 minutos desde una misma IP bloquean a esa IP 15 minutos.
    const windowStart = Date.now() - 15 * 60 * 1000;
    this.failed = this.failed.filter(f => f.t > windowStart);
    if (this.failed.filter(f => f.ip === ip).length >= 10) {
      res.status(429).type('html').send(simplePage(t('Demasiados intentos', 'Too many attempts'), t('Espera 15 minutos y vuelve a intentar.', 'Wait 15 minutes and try again.')));
      return;
    }

    if (!safeEqual(String(body.password ?? ''), config.adminPassword)) {
      this.failed.push({ t: Date.now(), ip });
      console.warn(t(`Contraseña incorrecta en /consent desde ${ip}`, `Wrong password at /consent from ${ip}`));
      res.status(401).type('html').send(loginPage(id, this.client(pending.clientId), pending.params.redirectUri, t('Contraseña incorrecta.', 'Wrong password.')));
      return;
    }

    const confirmed = this.unconfirmed.get(pending.clientId);
    if (confirmed) {
      this.unconfirmed.delete(confirmed.client_id);
      this.store.state.clients[confirmed.client_id] = confirmed;
      this.store.save();
    }
    this.pending.delete(id);
    const code = newSecret();
    this.codes.set(sha(code), { clientId: pending.clientId, params: pending.params, createdAt: Date.now() });
    target.searchParams.set('code', code);
    console.log(t('Autorización concedida a un cliente OAuth.', 'Authorization granted to an OAuth client.'));
    res.redirect(302, target.href);
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const entry = this.codes.get(sha(authorizationCode));
    if (!entry || entry.clientId !== client.client_id || Date.now() - entry.createdAt > CODE_TTL_MS) {
      throw new InvalidGrantError(t('Código de autorización inválido o vencido', 'Invalid or expired authorization code'));
    }
    return entry.params.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    const key = sha(authorizationCode);
    const entry = this.codes.get(key);
    this.codes.delete(key); // un solo uso
    if (!entry || entry.clientId !== client.client_id || Date.now() - entry.createdAt > CODE_TTL_MS) {
      throw new InvalidGrantError(t('Código de autorización inválido o vencido', 'Invalid or expired authorization code'));
    }
    if (redirectUri && redirectUri !== entry.params.redirectUri) {
      throw new InvalidGrantError(t('redirect_uri no coincide', 'redirect_uri does not match'));
    }
    const res = resource?.href ?? entry.params.resource?.href;
    return this.issue(client.client_id, entry.params.scopes ?? [], res);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const key = sha(refreshToken);
    const stored = this.store.state.refresh[key];
    if (!stored || stored.clientId !== client.client_id || stored.expiresAt < now()) {
      throw new InvalidGrantError(t('Refresh token inválido o vencido', 'Invalid or expired refresh token'));
    }
    delete this.store.state.refresh[key]; // rotación: el refresh viejo ya no sirve
    return this.issue(client.client_id, scopes ?? stored.scopes, resource?.href ?? stored.resource);
  }

  private issue(clientId: string, scopes: string[], resource?: string): OAuthTokens {
    const access = newSecret();
    const refresh = newSecret();
    this.store.state.access[sha(access)] = { clientId, scopes, resource, expiresAt: now() + ACCESS_TTL_S };
    this.store.state.refresh[sha(refresh)] = { clientId, scopes, resource, expiresAt: now() + REFRESH_TTL_S };
    this.store.save();
    return {
      access_token: access,
      token_type: 'bearer',
      expires_in: ACCESS_TTL_S,
      refresh_token: refresh,
      scope: scopes.length ? scopes.join(' ') : undefined
    };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    // Llave fija opcional (STATIC_TOKEN), para probar con curl o para "Request headers" si tu cuenta lo tiene.
    if (config.staticToken && safeEqual(token, config.staticToken)) {
      return { token, clientId: 'static-token', scopes: [], expiresAt: now() + 3600 };
    }
    const stored = this.store.state.access[sha(token)];
    if (!stored || stored.expiresAt < now()) throw new InvalidTokenError(t('Token inválido o vencido', 'Invalid or expired token'));
    return {
      token,
      clientId: stored.clientId,
      scopes: stored.scopes,
      expiresAt: stored.expiresAt,
      resource: stored.resource ? new URL(stored.resource) : undefined
    };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const key = sha(request.token);
    delete this.store.state.access[key];
    delete this.store.state.refresh[key];
    this.store.save();
  }

  private gc() {
    const ahora = Date.now();
    for (const [k, v] of this.pending) if (ahora - v.createdAt > PENDING_TTL_MS) this.pending.delete(k);
    for (const [k, v] of this.codes) if (ahora - v.createdAt > CODE_TTL_MS) this.codes.delete(k);
    for (const [k, v] of this.unconfirmed) if (now() - (v.client_id_issued_at ?? 0) > UNCONFIRMED_TTL_S) this.unconfirmed.delete(k);
  }
}

function simplePage(title: string, msg: string): string {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${CSS}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(msg)}</p></main></body></html>`;
}

function loginPage(id: string, client: OAuthClientInformationFull | undefined, redirectUri: string, error?: string): string {
  const who = escapeHtml(client?.client_name ?? t('Un cliente', 'A client'));
  const host = escapeHtml(new URL(redirectUri).host);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t('Autorizar acceso al correo', 'Authorize email access')}</title><style>${CSS}</style></head><body><main>
<h1>${t('Autorizar acceso al correo', 'Authorize email access')}</h1>
<p><b>${who}</b> ${t('pide permiso para', 'is asking for permission to')} <b>${config.readOnly ? t('leer', 'read') : t('leer, enviar, contestar, mover y borrar', 'read, send, reply to, move and delete')}</b> ${t('el correo de', 'the email of')} <b>${escapeHtml(config.imap.user)}</b>.</p>
<p class="small">${t('Al aceptar, te regresa a:', 'If you accept, you will be sent back to:')} <b>${host}</b>. ${t('Si no reconoces esa dirección, cancela.', 'If you do not recognize that address, cancel.')}</p>
${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/consent">
<input type="hidden" name="request_id" value="${escapeHtml(id)}">
<label>${t('Contraseña del conector (ADMIN_PASSWORD)', 'Connector password (ADMIN_PASSWORD)')}<input type="password" name="password" autocomplete="current-password" autofocus required></label>
<div class="row"><button type="submit" name="action" value="allow">${t('Autorizar', 'Authorize')}</button>
<button type="submit" name="action" value="deny" formnovalidate class="sec">${t('Cancelar', 'Cancel')}</button></div>
</form></main></body></html>`;
}

const CSS = `body{font-family:system-ui,sans-serif;background:#f4f4f5;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;padding:28px;border-radius:12px;max-width:420px;width:90%;box-shadow:0 2px 12px #0001}
h1{font-size:20px;margin:0 0 12px}p{line-height:1.45}.small{font-size:13px;color:#555}.err{color:#b00020}
label{display:block;margin:16px 0;font-size:14px}input[type=password]{display:block;width:100%;box-sizing:border-box;padding:10px;margin-top:6px;font-size:16px;border:1px solid #ccc;border-radius:8px}
.row{display:flex;gap:8px}button{flex:1;padding:10px;font-size:15px;border:0;border-radius:8px;background:#111;color:#fff;cursor:pointer}.sec{background:#ddd;color:#111}`;
