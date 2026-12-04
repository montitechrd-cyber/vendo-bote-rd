process.env.SESSION_SECRET = 'secreto-de-prueba-largo-para-sesiones-0123456789';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const azulRoutes = require('../routes/azul');
const email = require('../utils/email');

const row = (extra = {}) => ({
  booking_ref: 'VB-1234', user_id: 7, order_number: '123456789012', amount_dop_cents: '1180000', itbis_dop_cents: '180000',
  usd_total: 200, usd_dop_rate: 50, authorization_code: 'OK1234', rrn: '999', azul_datetime: '20261204101500', completed_at: null, is_test: false,
  dcc_currency: null, dcc_amount: null, dcc_rate: null, dcc_markup: null, ...extra,
});
const dbWith = (r) => ({ queryOne: async (sql, p) => { assert.match(sql, /status = 'approved'/); return r; } });

test('loadApprovedReceipt: montos en RD$, autorización, RRN y orden; sin DCC', async () => {
  const { receipt, user_id } = await azulRoutes.loadApprovedReceipt(dbWith(row()), 'VB-1234');
  assert.equal(user_id, 7);
  assert.equal(receipt.base_dop, 10000); assert.equal(receipt.itbis_dop, 1800); assert.equal(receipt.total_dop, 11800);
  assert.equal(receipt.usd_total, 200); assert.equal(receipt.usd_dop_rate, 50);
  assert.equal(receipt.authorization_code, 'OK1234'); assert.equal(receipt.rrn, '999'); assert.equal(receipt.order_number, '123456789012');
  assert.equal(receipt.dcc, null);
});

test('loadApprovedReceipt: DCC con tasa /10000, margen y monto /100', async () => {
  const { receipt } = await azulRoutes.loadApprovedReceipt(dbWith(row({ dcc_currency: 'USD', dcc_amount: '20000', dcc_rate: '185', dcc_markup: '500' })), 'VB-1234');
  assert.deepEqual(receipt.dcc, { currency: 'USD', amount: 200, rate: 0.0185, markup_percent: 5 });
});

test('loadApprovedReceipt: nunca devuelve datos de tarjeta ni el user_id dentro del comprobante', async () => {
  const { receipt } = await azulRoutes.loadApprovedReceipt(dbWith(row({ card_number: '4111111111111111', cvv: '123' })), 'VB-1234');
  const txt = JSON.stringify(receipt);
  assert.ok(!/card|cvv|4111|user_id/i.test(txt));
});

test('loadApprovedReceipt: ref inválida o sin pago aprobado -> null (sin consultar con ref inválida)', async () => {
  let calls = 0;
  const db = { queryOne: async () => { calls++; return undefined; } };
  for (const ref of ['', 'VB-', 'vb-1', 'VB-1; DROP', 'VB-12a', null, undefined, 5]) assert.equal(await azulRoutes.loadApprovedReceipt(db, ref), null);
  assert.equal(calls, 0);
  assert.equal(await azulRoutes.loadApprovedReceipt(db, 'VB-99'), null);
  assert.equal(calls, 1);
});

test('AltMerchantName: VENDO BOTE RD, ≤25 caracteres y sin comillas', () => {
  const n = azulRoutes.ALT_MERCHANT_NAME;
  assert.equal(n, 'VENDO BOTE RD');
  assert.ok(n.length <= 25 && !/["\']/.test(n));
});

test('startPayment envía AltMerchantName en el formulario', async () => {
  const env = { AZUL_MERCHANT_ID: '1', AZUL_AUTH_KEY: 'k', AZUL_ENV: 'prod', NODE_ENV: 'test' };
  const boat = { id: 1, location: 'Boca Chica', capacity: 6, price_per_day: 750, pricing_scheme: null, available: true };
  const db = {
    queryOne: async (sql) => {
      if (sql.includes('FROM boats')) return boat;
      if (sql.includes('COUNT')) return { n: 0 };
      return undefined;
    },
    run: async () => ({ lastInsertRowid: 1, rowCount: 1 }),
    query: async () => [],
  };
  const r = await azulRoutes.startPayment({ db, env, baseUrl: 'http://x', getRate: async () => ({ rate: 60 }), now: new Date('2030-01-01T12:00:00Z') },
    { id: 1, email_verified: true, email: 'a@b.c', name: 'A' }, { accept_terms: true, boat_id: 1, start_date: '2030-06-03', schedule: '9am-3pm' });
  assert.equal(r.status, 200);
  assert.equal(r.body.fields.AltMerchantName, 'VENDO BOTE RD');
});

test('texto de llegada: 15 minutos, igual que la política de entrega', () => {
  assert.equal(email.ARRIVE_MINUTES, 15);
  assert.match(fs.readFileSync(require.resolve('../public/entrega.html'), 'utf8'), /15 minutos antes/);
  assert.ok(!/30 min/.test(fs.readFileSync(require.resolve('../utils/email.js'), 'utf8')));
});
