// Validación única de fechas 'YYYY-MM-DD'. Rechaza las que no existen ('2026-02-30', '2026-04-31'):
// new Date() las "corrige" al mes siguiente y las dejaría pasar, con precios y turnos desplazados.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

module.exports = { isRealDate, DATE_RE };
