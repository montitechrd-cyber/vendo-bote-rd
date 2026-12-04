const test = require('node:test');
const assert = require('node:assert/strict');
const rates = require('../utils/rates');

const okJson = (dop) => async (url) => {
  if (url.includes('open.er-api.com')) return { rates: { DOP: dop } };
  throw new Error('respaldo caído');
};
const clean = () => { delete process.env.USD_DOP_RATE; rates._resetCache(); };

test('tasa 0.58 (fuera de rango) rechazada', async () => {
  clean();
  await assert.rejects(() => rates.getUsdDopRate({ forCard: true, getJson: okJson(0.58) }));
  clean();
});

test('tasa 58 aceptada', async () => {
  clean();
  const r = await rates.getUsdDopRate({ forCard: true, getJson: okJson(58) });
  assert.equal(r.rate, 58);
  assert.equal(r.source, 'open.er-api.com');
  clean();
});

test('límites configurables por entorno', async () => {
  clean();
  process.env.AZUL_RATE_MAX = '70';
  try {
    await assert.rejects(() => rates.getUsdDopRate({ getJson: okJson(90) }));
    assert.equal(rates.inRange(60), true);
    assert.equal(rates.inRange(71), false);
  } finally { delete process.env.AZUL_RATE_MAX; clean(); }
});

test('caché de más de 24 h rechazada para tarjeta, aceptada para mostrar', async () => {
  clean();
  let t = 1_000_000;
  const now = () => t;
  await rates.getUsdDopRate({ forCard: true, getJson: okJson(58), now }); // llena la caché
  t += 25 * 60 * 60 * 1000;
  const caido = async () => { throw new Error('sin red'); };
  await assert.rejects(() => rates.getUsdDopRate({ forCard: true, getJson: caido, now }));
  const r = await rates.getUsdDopRate({ getJson: caido, now }); // la ruta pública sigue sirviendo la última conocida
  assert.equal(r.rate, 58);
  clean();
});

test('el respaldo de terceros no sirve para cobrar con tarjeta', async () => {
  clean();
  const soloRespaldo = async (url) => {
    if (url.includes('open.er-api.com')) throw new Error('caído');
    assert.ok(!url.includes('@latest'), 'el respaldo debe tener versión fija');
    return { date: '2024-03-06', usd: { dop: 58.9 } };
  };
  await assert.rejects(() => rates.getUsdDopRate({ forCard: true, getJson: soloRespaldo }));
  clean();
  const r = await rates.getUsdDopRate({ getJson: soloRespaldo });
  assert.equal(r.source, 'currency-api');
  clean();
});

test('USD_DOP_RATE manual fuera de rango se rechaza; dentro se acepta', async () => {
  clean();
  process.env.USD_DOP_RATE = '0.58';
  await assert.rejects(() => rates.getUsdDopRate({ forCard: true }));
  process.env.USD_DOP_RATE = '58.5';
  assert.equal((await rates.getUsdDopRate({ forCard: true })).rate, 58.5);
  clean();
});

test('las dos fuentes se consultan en paralelo y la primera válida gana', async () => {
  clean();
  const urls = [];
  const lento = async (url) => { urls.push(url); await new Promise((r) => setTimeout(r, 30)); return url.includes('open.er-api.com') ? { rates: { DOP: 59 } } : { date: 'x', usd: { dop: 58 } }; };
  const t0 = Date.now();
  const r = await rates.getUsdDopRate({ getJson: lento });
  assert.equal(urls.length, 2);
  assert.equal(r.rate, 59);
  assert.ok(Date.now() - t0 < 80, 'en paralelo, no una tras otra');
  clean();
});

test('tasa vencida con el servicio caído: se sirve la última con aviso de antigüedad; tarjeta solo hasta 24 h', async () => {
  clean();
  let t = 1_000_000;
  const now = () => t;
  await rates.getUsdDopRate({ getJson: okJson(58), now });
  const caido = async () => { throw new Error('sin red'); };
  t += 2 * 60 * 60 * 1000;
  const r = await rates.getUsdDopRate({ getJson: caido, now });
  assert.equal(r.rate, 58); assert.equal(r.stale, true); assert.equal(r.age_minutes, 120);
  assert.equal((await rates.getUsdDopRate({ forCard: true, getJson: caido, now })).rate, 58); // < 24 h
  t += 23 * 60 * 60 * 1000;
  await assert.rejects(() => rates.getUsdDopRate({ forCard: true, getJson: caido, now }));
  clean();
});

test('sin tasa en memoria y servicio caído: el segundo intento falla rápido (sin esperar otra vez)', async () => {
  clean();
  let llamadas = 0;
  const caido = async () => { llamadas++; throw new Error('sin red'); };
  await assert.rejects(() => rates.getUsdDopRate({ getJson: caido }));
  const n = llamadas;
  await assert.rejects(() => rates.getUsdDopRate({ getJson: caido }));
  assert.equal(llamadas, n);
  clean();
});
