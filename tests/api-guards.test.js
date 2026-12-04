const test = require('node:test');
const assert = require('node:assert');
const { sameSiteOnly, noStoreApi, describeError } = require('../middleware/api-guards');

function run(mw, req) {
  const res = { code: 200, body: null, headers: {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set(k, v) { this.headers[k] = v; } };
  let nexted = false;
  mw({ method: 'POST', headers: {}, path: '/', ...req }, res, () => { nexted = true; });
  return { res, nexted };
}

test('sameSiteOnly: GET siempre pasa; POST sin cabeceras de navegador pasa', () => {
  const mw = sameSiteOnly(['https://vendoboterd.com']);
  assert.ok(run(mw, { method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } }).nexted);
  assert.ok(run(mw, { headers: { host: 'vendoboterd.com' } }).nexted);
});

test('sameSiteOnly: POST cross-site o con Origin ajeno o "null" se rechaza con 403', () => {
  const mw = sameSiteOnly(['https://vendoboterd.com']);
  for (const headers of [
    { host: 'vendoboterd.com', 'sec-fetch-site': 'cross-site' },
    { host: 'vendoboterd.com', origin: 'https://malo.example' },
    { host: 'vendoboterd.com', origin: 'null' },
    { host: 'vendoboterd.com', origin: 'basura' },
  ]) {
    const r = run(mw, { headers });
    assert.strictEqual(r.nexted, false, JSON.stringify(headers));
    assert.strictEqual(r.res.code, 403);
  }
});

test('sameSiteOnly: POST same-origin o con Origin de SITE_URL pasa', () => {
  const mw = sameSiteOnly(['https://www.vendoboterd.com']);
  assert.ok(run(mw, { headers: { host: 'vendoboterd.com', origin: 'https://vendoboterd.com', 'sec-fetch-site': 'same-origin' } }).nexted);
  assert.ok(run(mw, { headers: { host: 'internal:3000', origin: 'https://www.vendoboterd.com' } }).nexted);
});

test('noStoreApi: no-store en datos privados, no en el catálogo público', () => {
  assert.strictEqual(run(noStoreApi, { method: 'GET', path: '/auth/me' }).res.headers['Cache-Control'], 'private, no-store');
  assert.strictEqual(run(noStoreApi, { method: 'GET', path: '/bookings/5/receipt' }).res.headers['Cache-Control'], 'private, no-store');
  assert.strictEqual(run(noStoreApi, { method: 'GET', path: '/boats/admin/all' }).res.headers['Cache-Control'], 'private, no-store');
  assert.strictEqual(run(noStoreApi, { method: 'GET', path: '/boats/12/availability' }).res.headers['Cache-Control'], undefined);
  assert.strictEqual(run(noStoreApi, { method: 'GET', path: '/rates/usd-dop' }).res.headers['Cache-Control'], undefined);
});

test('describeError nunca incluye el cuerpo recibido (contraseñas)', () => {
  const err = new SyntaxError('Unexpected token } in JSON');
  err.type = 'entity.parse.failed';
  err.body = '{"email":"a@b.c","password":"SuperSecreta123"';
  const line = describeError(err, { method: 'POST', path: '/api/auth/login' });
  assert.ok(!line.includes('SuperSecreta123'));
  assert.ok(!line.includes('password'));
  assert.match(line, /POST \/api\/auth\/login/);
  assert.match(line, /entity\.parse\.failed/);
});
