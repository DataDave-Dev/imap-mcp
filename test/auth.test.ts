import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Response } from 'express';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { config } from '../src/config.ts';
import { LocalOAuthProvider, redirectAllowed, escapeHtml } from '../src/auth.ts';

const STATE = join(config.dataDir, 'state.json');
const REDIRECT = 'https://claude.ai/cb';
const OK = { password: config.adminPassword, action: 'allow' };

/** `res` de mentira: anota lo que el proveedor contestó. */
function fakeRes() {
  const out = { status: 0, body: '', location: '' };
  const res = {
    status: (c: number) => ((out.status = c), res),
    type: () => res,
    send: (b: string) => ((out.body = b), res),
    redirect: (c: number, url: string) => ((out.status = c), (out.location = url), res)
  };
  return { out, res: res as unknown as Response };
}

async function register(provider: LocalOAuthProvider): Promise<OAuthClientInformationFull> {
  return provider.clientsStore.registerClient!({ redirect_uris: [REDIRECT], client_name: 'prueba' });
}

/** Registra un cliente y abre la página de autorización; devuelve el request_id del formulario. */
async function startAuth(provider: LocalOAuthProvider) {
  const client = await register(provider);
  const { out, res } = fakeRes();
  await provider.authorize(client, { redirectUri: REDIRECT, codeChallenge: 'reto', state: 's1', scopes: [] }, res);
  assert.equal(out.status, 200);
  assert.match(out.body, /<b>prueba<\/b> pide permiso/);
  const request_id = /name="request_id" value="([^"]+)"/.exec(out.body)![1];
  return { client, request_id };
}

function consent(provider: LocalOAuthProvider, body: Record<string, unknown>, ip = '9.9.9.9') {
  const { out, res } = fakeRes();
  provider.handleConsent(body, ip, res);
  return out;
}

test('REG: redirectAllowed solo acepta https de hosts permitidos y http local', () => {
  assert.equal(redirectAllowed('https://claude.ai/cb'), true);
  assert.equal(redirectAllowed('http://claude.ai/cb'), false);
  assert.equal(redirectAllowed('https://malo.example/cb'), false);
  assert.equal(redirectAllowed('http://localhost:1234/cb'), true);
  assert.equal(redirectAllowed('no es url'), false);
});

test('REG: escapeHtml no deja ninguno de los cinco caracteres peligrosos', () => {
  assert.equal(escapeHtml('<a href="x">&\''), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
});

test('REG: registrar un cliente con redirect_uri ajena se rechaza', () => {
  const provider = new LocalOAuthProvider();
  assert.throws(() => provider.clientsStore.registerClient!({ redirect_uris: ['https://malo.example/cb'] }), /redirect_uri no permitida/);
});

test('REG: flujo completo: autorizar, canjear el código una sola vez, verificar, renovar y revocar', async () => {
  const provider = new LocalOAuthProvider();
  const { client, request_id } = await startAuth(provider);
  const out = consent(provider, { request_id, ...OK });
  assert.equal(out.status, 302);
  const back = new URL(out.location);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get('state'), 's1');
  const code = back.searchParams.get('code')!;
  assert.ok(code);

  assert.equal(await provider.challengeForAuthorizationCode(client, code), 'reto');
  await assert.rejects(provider.exchangeAuthorizationCode(client, code, undefined, 'https://claude.ai/otro'), /redirect_uri no coincide/);

  const second = consent(provider, { request_id: (await startAuth(provider)).request_id, ...OK });
  assert.equal(second.status, 302, 'cada solicitud es independiente');

  const { client: c2, request_id: r2 } = await startAuth(provider);
  const code2 = new URL(consent(provider, { request_id: r2, ...OK }).location).searchParams.get('code')!;
  const tokens = await provider.exchangeAuthorizationCode(c2, code2, undefined, REDIRECT);
  assert.equal(tokens.token_type, 'bearer');
  await assert.rejects(provider.exchangeAuthorizationCode(c2, code2), { name: 'InvalidGrantError' });
  assert.equal((await provider.verifyAccessToken(tokens.access_token)).clientId, c2.client_id);

  const renewed = await provider.exchangeRefreshToken(c2, tokens.refresh_token!);
  assert.notEqual(renewed.access_token, tokens.access_token);
  await assert.rejects(provider.exchangeRefreshToken(c2, tokens.refresh_token!), { name: 'InvalidGrantError' });

  await provider.revokeToken(c2, { token: renewed.access_token });
  await assert.rejects(provider.verifyAccessToken(renewed.access_token), { name: 'InvalidTokenError' });
  assert.ok(!readFileSync(STATE, 'utf8').includes(renewed.refresh_token!), 'en disco solo van hashes de tokens');
});

test('REG: verifyAccessToken rechaza un token desconocido', async () => {
  await assert.rejects(new LocalOAuthProvider().verifyAccessToken('basura'), { name: 'InvalidTokenError' });
});

test('REG: handleConsent: contraseña mala 401, solicitud inventada 400, cancelar regresa access_denied', async t => {
  t.mock.method(console, 'warn', () => {});
  const provider = new LocalOAuthProvider();
  const { request_id } = await startAuth(provider);
  const bad = consent(provider, { request_id, password: 'no-es', action: 'allow' });
  assert.equal(bad.status, 401);
  assert.match(bad.body, /Contraseña incorrecta/);
  assert.equal(consent(provider, { request_id: 'inventado', ...OK }).status, 400);
  const deny = consent(provider, { request_id, action: 'deny' });
  assert.equal(deny.status, 302);
  assert.equal(new URL(deny.location).searchParams.get('error'), 'access_denied');
  assert.equal(consent(provider, { request_id, ...OK }).status, 400, 'la solicitud cancelada ya no sirve');
});

test('P-05: el freno de /consent cuenta por IP: bloquea al que falla y no al dueño', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const provider = new LocalOAuthProvider();
  const { request_id } = await startAuth(provider);
  for (let i = 0; i < 10; i++) assert.equal(consent(provider, { request_id, password: 'mala' }, '1.1.1.1').status, 401);
  assert.match(String(warn.mock.calls[0].arguments[0]), /desde 1\.1\.1\.1/);
  assert.equal(consent(provider, { request_id, ...OK }, '1.1.1.1').status, 429);
  const owner = consent(provider, { request_id, ...OK }, '2.2.2.2');
  assert.equal(owner.status, 302);
  assert.ok(new URL(owner.location).searchParams.get('code'));
});

test('P-20: un cliente sin autorizar no se escribe en disco; al autorizar, sí', async t => {
  t.mock.method(console, 'warn', () => {});
  const provider = new LocalOAuthProvider();
  const { client, request_id } = await startAuth(provider);
  const onDisk = () => existsSync(STATE) && readFileSync(STATE, 'utf8').includes(client.client_id);
  assert.equal(onDisk(), false);
  assert.equal(provider.clientsStore.getClient(client.client_id), client);
  const bad = consent(provider, { request_id, password: 'mala' });
  assert.match(bad.body, /<b>prueba<\/b>/, 'la página de error conserva el nombre del cliente');
  assert.equal(onDisk(), false);
  assert.equal(consent(provider, { request_id, ...OK }).status, 302);
  assert.equal(onDisk(), true);
  assert.equal((await new LocalOAuthProvider().clientsStore.getClient(client.client_id))?.client_name, 'prueba', 'sobrevive a un reinicio');
});

test('P-20: un cliente registrado y nunca autorizado caduca a las 24 horas', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const provider = new LocalOAuthProvider();
  const viejo = await register(provider);
  t.mock.timers.tick(23 * 60 * 60 * 1000);
  await register(provider);
  assert.ok(provider.clientsStore.getClient(viejo.client_id));
  t.mock.timers.tick(2 * 60 * 60 * 1000);
  await register(provider);
  assert.equal(provider.clientsStore.getClient(viejo.client_id), undefined);
});

test('P-11: al cargar, un secreto de cliente con vencimiento queda sin vencimiento', async () => {
  const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { clients: {} };
  state.clients.viejo = { client_id: 'viejo', client_secret: 's', client_secret_expires_at: 1_000_000, redirect_uris: [REDIRECT] };
  state.clients.publico = { client_id: 'publico', redirect_uris: [REDIRECT] };
  writeFileSync(STATE, JSON.stringify(state));
  const store = new LocalOAuthProvider().clientsStore;
  assert.equal((await store.getClient('viejo'))?.client_secret_expires_at, 0);
  assert.ok(await store.getClient('publico'));
  assert.equal((await store.getClient('publico'))?.client_secret_expires_at, undefined);
});
