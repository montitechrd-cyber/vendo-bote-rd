// Protecciones comunes de /api (middleware sin estado, fáciles de probar).

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// CSRF: una petición que cambia datos no puede venir de otro sitio. Los navegadores mandan Sec-Fetch-Site y Origin;
// los clientes que no los mandan (curl, scripts del servidor) no son un navegador con sesión de una víctima, así que pasan.
// Origin debe coincidir con el host al que se pidió (o con SITE_URL).
function sameSiteOnly(allowedOrigins = []) {
  const allowedHosts = new Set(allowedOrigins.map((o) => { try { return new URL(o).host; } catch { return null; } }).filter(Boolean));
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site') return res.status(403).json({ error: 'Solicitud no permitida' });
    const origin = req.headers.origin;
    if (origin && origin !== 'null') {
      let host = null;
      try { host = new URL(origin).host; } catch {}
      if (!host || (host !== req.headers.host && !allowedHosts.has(host))) return res.status(403).json({ error: 'Solicitud no permitida' });
    } else if (origin === 'null') {
      return res.status(403).json({ error: 'Solicitud no permitida' });
    }
    next();
  };
}

// Datos personales y comprobantes: nunca en la caché del navegador (equipos compartidos). Los datos públicos de
// catálogo (GET /boats… salvo /boats/admin) y la tasa pueden seguir cacheándose; la tasa fija su propia cabecera.
function noStoreApi(req, res, next) {
  const publicCatalog = req.method === 'GET' && /^\/(boats|rates)(\/|$)/.test(req.path) && !/^\/boats\/admin(\/|$)/.test(req.path);
  if (!publicCatalog) res.set('Cache-Control', 'private, no-store');
  next();
}

// Registra solo lo necesario de un error (nunca el objeto completo: el SyntaxError de body-parser lleva el cuerpo
// recibido, con contraseñas). Devuelve la línea de registro.
function describeError(err, req) {
  const e = err || {};
  const code = e.code || e.type || '-';
  const msg = String(e.message || e).slice(0, 200).replace(/[\r\n]+/g, ' ');
  return `[error] ${req.method} ${String(req.path || '').slice(0, 120)} code=${code} msg=${e.type === 'entity.parse.failed' ? 'JSON inválido' : msg}`;
}

module.exports = { sameSiteOnly, noStoreApi, describeError };
