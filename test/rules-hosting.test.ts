import './env.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { config } from '../src/config.ts';
import { withWebmail, toFilterParams, fromFilter, folderToDest, destToFolder, safeValue, forwardTarget, existingFolder, listHostRules, createHostRuleWith, deleteHostRuleWith } from '../src/rules-hosting.ts';
import { createAnyRule, deleteAnyRule, listAllRules } from '../src/rules.ts';

const ME = 'yo@example.test';

test('folderToDest y destToFolder traducen la carpeta como lo comprobado en el hosting real', () => {
  assert.equal(folderToDest('INBOX.pruebamcp', 'INBOX.', '.'), '/.pruebamcp');
  assert.equal(folderToDest('INBOX.Clientes.Acme', 'INBOX.', '.'), '/.Clientes.Acme');
  assert.equal(destToFolder('/.Clientes.Acme'), 'INBOX.Clientes.Acme');
  assert.equal(destToFolder('/dev/null'), undefined);
  assert.equal(destToFolder('/'), undefined);
  assert.throws(() => folderToDest('INBOX', 'INBOX.', '.'), /no sirve como destino/);
  assert.throws(() => folderToDest('Otra', 'INBOX.', '.'), /no sirve como destino/);
  assert.throws(() => folderToDest('Correo/Pagos', '', '/'), /todavía no soportan/);
  // Nada que salga del buzón, ni nombres que en disco se llaman distinto (acentos, &), ni espacios en los bordes.
  for (const mala of ['INBOX.a$b', 'INBOX.../../x', 'INBOX./etc', 'INBOX.a/../../../b', 'INBOX..', 'INBOX.a..b', 'INBOX. x', 'INBOX.x ', 'INBOX.Facturación', 'INBOX.A&B', 'INBOX.a"b'])
    assert.throws(() => folderToDest(mala, 'INBOX.', '.'), /no sirve como destino/, mala);
  assert.equal(folderToDest('INBOX.Clientes 2026.Acme_SA-1', 'INBOX.', '.'), '/.Clientes 2026.Acme_SA-1');
  for (const raro of ['/.Trash/../../../x', '/./etc', '/..', '/.a b ']) assert.equal(destToFolder(raro), undefined, raro);
});

test('safeValue rechaza lo que tendría significado dentro del archivo de filtro del servidor', () => {
  assert.equal(safeValue(' @proveedor.com ', 'de'), '@proveedor.com');
  for (const bad of ['', 'a"b', 'a\\b', '${run{/bin/sh}}', 'a\nb', 'x'.repeat(201)]) assert.throws(() => safeValue(bad, 'de'), /de no válido/, JSON.stringify(bad));
});

test('toFilterParams arma el filtro: condiciones con "contains" unidas por "and" y las acciones numeradas', () => {
  assert.deepEqual(toFilterParams(ME, 'Facturas', { de: '@proveedor.com', asunto: 'factura' }, [{ action: 'save', dest: '/.Facturas' }]), [
    ['account', ME],
    ['filtername', 'Facturas'],
    ['part1', '$header_from:'], ['match1', 'contains'], ['val1', '@proveedor.com'], ['opt1', 'and'],
    ['part2', '$header_subject:'], ['match2', 'contains'], ['val2', 'factura'], ['opt2', 'and'],
    ['action1', 'save'], ['dest1', '/.Facturas']
  ]);
  assert.throws(() => toFilterParams(ME, 'x', {}, [{ action: 'save', dest: '/.A' }]), /al menos una condición/);
  assert.throws(() => toFilterParams(ME, 'x', { asunto: 'a"bcd' }, [{ action: 'save', dest: '/.A' }]), /asunto no válido/);
  for (const general of ['@', '.', 'a', '@.', 'a@b']) assert.throws(() => toFilterParams(ME, 'x', { de: general }, [{ action: 'save', dest: '/.A' }]), /demasiado general/, general);
  for (const nombre of ['', 'a&b', '<x>', "o'brien", 'Facturación', 'x'.repeat(81)]) assert.throws(() => toFilterParams(ME, nombre, { de: 'abc' }, [{ action: 'save', dest: '/.A' }]), /nombre no válido/, nombre);
});

const filtro = (rules: object[], actions: object[]) => ({ filtername: 'f', enabled: 1, rules, actions });
const cond = (part: string, val: string, extra: object = {}) => ({ number: 1, part, match: 'contains', val, opt: 'and', ...extra });

test('fromFilter reconoce mover, borrar y reenviar con copia', () => {
  const de = cond('$header_from:', '@proveedor.com');
  assert.deepEqual(fromFilter(filtro([de, cond('$header_subject:', 'factura')], [{ action: 'save', dest: '/.Facturas' }]), 'INBOX.Trash'), {
    nombre: 'f', donde: 'hosting', condicion: { de: '@proveedor.com', asunto: 'factura' }, accion: 'mover', carpeta: 'INBOX.Facturas'
  });
  assert.deepEqual(fromFilter(filtro([{ ...de, opt: 'or' }], [{ action: 'save', dest: '/.Trash' }]), 'INBOX.Trash'), {
    nombre: 'f', donde: 'hosting', condicion: { de: '@proveedor.com' }, accion: 'borrar'
  });
  // Se manda "/" y el hosting real lo devuelve como "/.": las dos formas son la bandeja de entrada.
  for (const entrada of ['/', '/.'])
    assert.deepEqual(fromFilter(filtro([de], [{ action: 'deliver', dest: 'jefe@example.test' }, { action: 'save', dest: entrada }]), 'INBOX.Trash'), {
      nombre: 'f', donde: 'hosting', condicion: { de: '@proveedor.com' }, accion: 'reenviar', a: 'jefe@example.test'
    });
});

test('fromFilter marca los filtros desactivados y distingue la Papelera por su nombre exacto', () => {
  const de = cond('$header_from:', '@proveedor.com');
  const apagado = fromFilter({ ...filtro([de], [{ action: 'save', dest: '/.Facturas' }]), enabled: 0 }, 'INBOX.Trash');
  assert.equal((apagado as { desactivada?: boolean }).desactivada, true);
  assert.equal((fromFilter(filtro([de], [{ action: 'save', dest: '/.trash' }]), 'INBOX.Trash') as { accion?: string }).accion, 'mover');
});

test('existingFolder exige que la carpeta exista tal cual, con o sin prefijo', () => {
  const paths = ['INBOX', 'INBOX.Facturas', 'INBOX.Trash'];
  assert.equal(existingFolder(paths, 'INBOX.Facturas', 'INBOX.'), 'INBOX.Facturas');
  assert.equal(existingFolder(paths, 'Facturas', 'INBOX.'), 'INBOX.Facturas');
  for (const no of ['INBOX.NoHay', ' Facturas', 'facturas']) assert.throws(() => existingFolder(paths, no, 'INBOX.'), /No existe la carpeta/, no);
});

test('fromFilter no interpreta filtros hechos a mano con otra forma: los lista tal cual', () => {
  const de = cond('$header_from:', 'a');
  const raros = [
    filtro([{ ...de, match: 'is' }], [{ action: 'save', dest: '/.A' }]),
    filtro([{ ...de, opt: 'or' }, { ...cond('$header_subject:', 'b'), opt: 'or' }], [{ action: 'save', dest: '/.A' }]),
    filtro([cond('$message_body', 'a')], [{ action: 'save', dest: '/.A' }]),
    filtro([de], [{ action: 'save', dest: '/dev/null' }]),
    filtro([de], [{ action: 'deliver', dest: 'x@y.test' }]),
    filtro([de], [{ action: 'pipe', dest: '/bin/algo' }]),
    filtro([de, cond('$header_from:', 'b')], [{ action: 'save', dest: '/.A' }]),
    filtro([de], [{ action: 'save', dest: '/.Trash/../../x' }]),
    filtro([de], [{ action: 'deliver', dest: 'x@y.test' }, { action: 'save', dest: '/.Otra' }]),
    { otra: 'cosa' }
  ];
  for (const r of raros) assert.equal((fromFilter(r, undefined) as { creada_fuera_del_mcp?: boolean }).creada_fuera_del_mcp, true, JSON.stringify(r));
});

test('forwardTarget: apagado con la lista vacía; solo deja pasar direcciones o dominios de FORWARD_RULE_ALLOW', () => {
  const antes = config.forwardRuleAllow;
  try {
    config.forwardRuleAllow = [];
    assert.throws(() => forwardTarget('jefe@example.test'), /están apagadas/);
    config.forwardRuleAllow = ['example.test', 'socio@otro.test'];
    assert.equal(forwardTarget(' Jefe@Example.test '), 'jefe@example.test');
    assert.equal(forwardTarget('socio@otro.test'), 'socio@otro.test');
    for (const no of ['otro@otro.test', 'x@sub.example.test', 'x@example.test.malo.test', 'x@noexample.test']) assert.throws(() => forwardTarget(no), /no está en FORWARD_RULE_ALLOW/, no);
    for (const mal of ['Jefe <jefe@example.test>', 'no-es-correo', 'a$b@example.test', 'evil%evil.com@example.test', 'evil.com!u@example.test', '|/bin/sh@example.test', ':include:/etc/passwd@example.test', 'evil,x@example.test']) assert.throws(() => forwardTarget(mal), /Dirección no válida|una sola dirección/, mal);
  } finally {
    config.forwardRuleAllow = antes;
  }
});

/** Webmail de cPanel falso. `filters` es lo que hay guardado; `seen` son las peticiones recibidas. */
async function fakeWebmail(opts: { pass?: string; failStore?: boolean; filters?: object[] }, run: (seen: string[], filters: object[]) => Promise<void>) {
  const seen: string[] = [];
  const filters = opts.filters ?? [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => (body += d));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      const form = new URLSearchParams(req.method === 'POST' ? body : url.search);
      const send = (o: object, headers: http.OutgoingHttpHeaders = {}) => res.writeHead(200, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(o));
      if (url.pathname === '/login/') {
        seen.push(`login ${form.get('user')}`);
        if (form.get('pass') !== (opts.pass ?? 'SECRETO')) return void res.writeHead(401).end('{"status":0,"message":"invalid_login"}');
        return send({ status: 1, security_token: '/cpsess123' }, { 'Set-Cookie': ['webmailsession=abc; HttpOnly; path=/', 'otra=1; path=/'] });
      }
      if (!url.pathname.startsWith('/cpsess123/') || !/webmailsession=abc/.test(req.headers.cookie ?? '')) return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>Webmail Login</html>');
      const func = url.pathname.split('/').pop()!;
      seen.push(`${req.method} ${func || 'logout'} ${[...form].map(([k, v]) => `${k}=${v}`).join('&')}`);
      if (url.pathname.endsWith('/logout/')) return void res.writeHead(200).end('ok');
      if (func === 'list_filters') return send({ status: 1, data: filters, errors: null });
      if (func === 'store_filter') return opts.failStore ? send({ status: 0, data: null, errors: ['Invalid destination'] }) : send({ status: 1, data: { account: ME } });
      if (func === 'delete_filter') return send({ status: 1, data: { filtername: form.get('filtername') } });
      res.writeHead(404).end('{}');
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const antes = config.webmailUrl;
  config.webmailUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(seen, filters);
  } finally {
    config.webmailUrl = antes;
    await new Promise(r => server.close(r));
  }
}

test('withWebmail inicia sesión, usa la cookie y el token, y cierra la sesión aunque la operación falle', async () => {
  await fakeWebmail({}, async seen => {
    assert.deepEqual(await withWebmail(call => call('list_filters', [['account', ME]], 'GET')), []);
    await assert.rejects(withWebmail(async () => { throw new Error('a medias'); }), /a medias/);
    assert.deepEqual(seen, [`login ${ME}`, `GET list_filters account=${ME}`, 'GET logout ', `login ${ME}`, 'GET logout ']);
  });
});

test('withWebmail explica cuando el hosting no acepta la contraseña o no responde, sin mostrarla', async () => {
  await fakeWebmail({ pass: 'otra' }, async () => {
    const e = await withWebmail(async () => 1).catch(e => e as Error);
    assert.match(e.message, /no aceptó el usuario y la contraseña/);
    assert.ok(!e.message.includes('SECRETO'));
  });
  const antes = config.webmailUrl;
  config.webmailUrl = 'http://127.0.0.1:1';
  try {
    await assert.rejects(withWebmail(async () => 1), /No pude conectar con el webmail/);
  } finally {
    config.webmailUrl = antes;
  }
});

test('crear regla en el hosting: se niega si el nombre ya existe y muestra el motivo si el hosting la rechaza', async () => {
  const pasos = [{ action: 'save' as const, dest: '/.Facturas' }];
  await fakeWebmail({ filters: [filtro([cond('$header_from:', 'a')], [{ action: 'save', dest: '/.A' }])] }, async seen => {
    await assert.rejects(withWebmail(c => createHostRuleWith(c, ' F ', { de: 'xyz' }, pasos)), /Ya existe en el hosting una regla llamada "F"/);
    assert.ok(!seen.some(s => s.includes('store_filter')));
    await withWebmail(c => createHostRuleWith(c, 'Nueva', { de: '@proveedor.com' }, pasos));
    assert.ok(seen.includes(`POST store_filter account=${ME}&filtername=Nueva&part1=$header_from:&match1=contains&val1=@proveedor.com&opt1=and&action1=save&dest1=/.Facturas`), seen.join('\n'));
  });
  await fakeWebmail({ failStore: true }, async () => {
    await assert.rejects(withWebmail(c => createHostRuleWith(c, 'Nueva', { de: 'xyz' }, pasos)), /El hosting rechazó store_filter: Invalid destination/);
  });
});

test('listar y borrar reglas del hosting', async () => {
  const guardado = [filtro([cond('$header_subject:', 'factura')], [{ action: 'save', dest: '/.Facturas' }])];
  await fakeWebmail({ filters: guardado }, async seen => {
    assert.deepEqual(await withWebmail(c => listHostRules('INBOX.Trash', c)), [{ nombre: 'f', donde: 'hosting', condicion: { asunto: 'factura' }, accion: 'mover', carpeta: 'INBOX.Facturas' }]);
    await assert.rejects(withWebmail(c => deleteHostRuleWith(c, 'no-hay')), /No existe en el hosting una regla llamada "no-hay"/);
    await withWebmail(c => deleteHostRuleWith(c, ' F '));
    assert.ok(seen.includes(`POST delete_filter account=${ME}&filtername=f`), seen.join('\n'));
  });
});

test('un webmail que gotea la respuesta sin terminar no cuelga la operación', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const t = setInterval(() => res.write(' '), 50);
    res.on('close', () => clearInterval(t));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const antes = config.webmailUrl;
  config.webmailUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const real = AbortSignal.timeout;
  AbortSignal.timeout = () => real.call(AbortSignal, 300); // plazo corto solo para esta prueba
  try {
    await assert.rejects(withWebmail(async () => 1), /no respondió a tiempo/);
  } finally {
    AbortSignal.timeout = real;
    config.webmailUrl = antes;
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  }
});

test('create_rule y delete_rule: READ_ONLY los bloquea, y faltantes y reenvíos no autorizados se rechazan antes de tocar el hosting', async () => {
  await fakeWebmail({}, async seen => {
    config.readOnly = true;
    try {
      await assert.rejects(createAnyRule({ nombre: 'r1', de: 'abc', accion: 'borrar' }), /solo lectura/);
      await assert.rejects(deleteAnyRule({ nombre: 'r1' }), /solo lectura/);
    } finally {
      config.readOnly = false;
    }
    await assert.rejects(createAnyRule({ nombre: 'r1', de: 'abc', accion: 'mover' }), /hace falta la carpeta destino/);
    await assert.rejects(createAnyRule({ nombre: 'r1', de: 'abc', accion: 'reenviar' }), /hace falta reenviar_a/);
    await assert.rejects(createAnyRule({ nombre: 'r1', de: 'abc', accion: 'reenviar', reenviar_a: 'fuera@ajeno.test' }), /están apagadas/);
    const antes = config.forwardRuleAllow;
    config.forwardRuleAllow = ['example.test'];
    try {
      await assert.rejects(createAnyRule({ nombre: 'r1', de: 'abc', accion: 'reenviar', reenviar_a: 'fuera@ajeno.test' }), /no está en FORWARD_RULE_ALLOW/);
      await createAnyRule({ nombre: 'r1', de: '@proveedor.com', accion: 'reenviar', reenviar_a: 'jefe@example.test' });
    } finally {
      config.forwardRuleAllow = antes;
    }
    const guardadas = seen.filter(s => s.includes('store_filter'));
    assert.equal(guardadas.length, 1, 'solo la autorizada llegó al hosting');
    assert.ok(guardadas[0].endsWith('action1=deliver&dest1=jefe@example.test&action2=save&dest2=/'), guardadas[0]);
  });
});

test('delete_rule va al hosting cuando la regla no es del MCP, y list_rules avisa si el hosting no responde', async () => {
  await fakeWebmail({ filters: [filtro([cond('$header_subject:', 'factura')], [{ action: 'save', dest: '/.Facturas' }])] }, async seen => {
    assert.deepEqual(await deleteAnyRule({ nombre: 'f' }), { borrada: true, nombre: 'f', donde: 'hosting' });
    assert.ok(seen.some(s => s.startsWith('POST delete_filter')));
    await assert.rejects(deleteAnyRule({ nombre: 'no-hay', donde: 'mcp' }), /No existe una regla llamada/);
  });
  const antes = config.webmailUrl;
  config.webmailUrl = 'http://127.0.0.1:1';
  try {
    const r = await listAllRules();
    assert.deepEqual(r.reglas, []);
    assert.match(r.aviso ?? '', /No pude leer las reglas del hosting/);
  } finally {
    config.webmailUrl = antes;
  }
});
