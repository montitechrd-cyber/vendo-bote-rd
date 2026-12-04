// Tasa del día USD → DOP. Se consulta a un servicio público, se guarda 1 hora en memoria y,
// si falla, se usa el último valor conocido. USD_DOP_RATE (variable de entorno) la fija a mano.
// Toda tasa debe estar dentro de [AZUL_RATE_MIN, AZUL_RATE_MAX] (por defecto 40 y 120): una tasa errónea
// (p. ej. 0.58 en vez de 58) se habría cobrado y confirmado sin alarma. Para COBRAR con tarjeta
// (opts.forCard) además: no se usa el respaldo de terceros ni una tasa de caché con más de 24 h.
const TTL_MS = 60 * 60 * 1000;
const CARD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3000;
const FAIL_BACKOFF_MS = 30 * 1000; // sin ninguna tasa en memoria: no esperar 3 s en cada visita mientras el servicio está caído
let cache = null; // { rate, date, source, at, fetchedAt }

function bounds(env = process.env) {
  return { min: Number(env.AZUL_RATE_MIN) || 40, max: Number(env.AZUL_RATE_MAX) || 120 };
}
function inRange(rate, env = process.env) {
  const { min, max } = bounds(env);
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= min && rate <= max;
}

async function defaultGetJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// Las dos fuentes se consultan EN PARALELO (cada una con timeout de 3 s): el total nunca pasa de ~3 s, no de 12.
function fetchRate(getJson) {
  const primary = getJson('https://open.er-api.com/v6/latest/USD').then((j) => {
    const rate = j && j.rates && Number(j.rates.DOP);
    if (!inRange(rate)) throw new Error('sin tasa válida');
    return { rate, date: new Date().toISOString().slice(0, 10), source: 'open.er-api.com' };
  });
  // Respaldo con versión fija (no @latest). Solo para mostrar la tasa; nunca para cobrar con tarjeta.
  const backup = getJson('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@2024-03-06/v1/currencies/usd.json').then((j) => {
    const rate = j && j.usd && Number(j.usd.dop);
    if (!inRange(rate)) throw new Error('sin tasa válida');
    return { rate, date: j.date || new Date().toISOString().slice(0, 10), source: 'currency-api' };
  });
  primary.catch(() => {}); backup.catch(() => {});
  return primary.catch(() => backup);
}

let inflight = null;
let failedAt = 0;

// Devuelve { rate, date, source, stale?, age_minutes? }; lanza si no hay ninguna tasa válida disponible.
// Si el servicio no responde se sirve la última tasa válida en memoria (stale:true, con su antigüedad); para COBRAR con
// tarjeta esa tasa solo vale hasta 24 h. opts: { forCard, getJson, now } (getJson y now solo para pruebas)
async function getUsdDopRate(opts = {}) {
  const forCard = !!opts.forCard;
  const getJson = opts.getJson || defaultGetJson;
  const now = opts.now || Date.now;
  const manualRaw = process.env.USD_DOP_RATE;
  if (manualRaw !== undefined && manualRaw !== '' && Number(manualRaw) > 0) {
    const manual = Number(manualRaw);
    if (!inRange(manual)) throw new Error('USD_DOP_RATE fuera del rango permitido');
    return { rate: manual, date: new Date().toISOString().slice(0, 10), source: 'manual' };
  }
  if (!cache || now() - cache.at > TTL_MS) {
    if (!cache && failedAt && now() - failedAt < FAIL_BACKOFF_MS) throw new Error('No se pudo obtener la tasa del día');
    try {
      if (!inflight) inflight = fetchRate(getJson).finally(() => { inflight = null; });
      cache = { ...(await inflight), at: now(), fetchedAt: now() };
      failedAt = 0;
    } catch (e) {
      if (cache) {
        cache.at = now() - TTL_MS + 60000; // reintenta en 1 min, no en cada visita
        console.warn(`TASA: el servicio no responde; se usa la última tasa válida (${Math.round((now() - cache.fetchedAt) / 60000)} min de antigüedad)`);
      } else { failedAt = now(); throw new Error('No se pudo obtener la tasa del día'); }
    }
  }
  const age = now() - cache.fetchedAt;
  if (forCard && (cache.source === 'currency-api' || age > CARD_MAX_AGE_MS)) {
    throw new Error('No hay una tasa reciente y fiable para cobrar con tarjeta');
  }
  const out = { rate: cache.rate, date: cache.date, source: cache.source };
  if (age > TTL_MS) { out.stale = true; out.age_minutes = Math.round(age / 60000); }
  return out;
}

function _resetCache() { cache = null; inflight = null; failedAt = 0; }

module.exports = { getUsdDopRate, inRange, _resetCache };
