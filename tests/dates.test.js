const test = require('node:test');
const assert = require('node:assert');
const { isRealDate } = require('../utils/dates');
const { computeQuote } = require('../utils/booking-quote');
const resched = require('../utils/reschedule');

test('isRealDate acepta fechas reales, también 29 de febrero bisiesto', () => {
  for (const d of ['2030-06-03', '2028-02-29', '2030-12-31', '2030-01-01']) assert.strictEqual(isRealDate(d), true, d);
});

test('isRealDate rechaza fechas inexistentes y formatos raros', () => {
  for (const d of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-06-00', '2026-6-3', '2026-06-03T00:00', ' 2026-06-03', '', null, undefined, 20260603, {}, ['2026-06-03']]) {
    assert.strictEqual(isRealDate(d), false, String(d));
  }
});

test('computeQuote rechaza fechas inexistentes con 400', () => {
  const boat = { location: 'Boca Chica', capacity: 6, price_per_day: 750, pricing_scheme: null };
  const now = new Date('2030-01-01T12:00:00Z');
  const bad = computeQuote(boat, { start_date: '2030-02-30', schedule: '9am-3pm' }, now);
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.status, 400);
  assert.strictEqual(computeQuote(boat, { start_date: '2030-02-28', schedule: '9am-3pm' }, now).ok, true);
});

test('el cambio de fecha rechaza fechas inexistentes', () => {
  const booking = { status: 'confirmed', payment_status: 'verified', start_date: '2030-06-03', schedule: '9am-3pm', reschedule_count: 0 };
  const boat = { pricing_scheme: null };
  const r = resched.checkClientReschedule(booking, boat, '2030-06-31', '9am-3pm', new Date('2030-01-01T12:00:00Z'));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'bad_date');
});

test('monthRange del calendario: rango de texto y tolerancia a parámetros malos', () => {
  const { monthRange } = require('../routes/boats');
  assert.deepStrictEqual(monthRange('2026', '3'), { from: '2026-03-01', to: '2026-04-01' });
  assert.deepStrictEqual(monthRange('2026', '12'), { from: '2026-12-01', to: '2027-01-01' });
  for (const [y, m] of [['x', '3'], ['2026', '13'], ['2026', '0'], ['99999', '1'], [undefined, undefined], ["2026'; DROP", '1']]) {
    assert.strictEqual(monthRange(y, m), null, `${y}/${m}`);
  }
});
