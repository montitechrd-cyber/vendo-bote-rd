require('dotenv').config();
// Credenciales de AZUL limpias antes de usarlas; el registro muestra solo longitudes, nunca valores.
console.log('AZUL credenciales →', require('./utils/azul-env').normalizeAzulEnv(process.env));
const express = require('express');
const compression = require('compression');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const { init, getDB } = require('./database');
const { sameSiteOnly, noStoreApi, describeError } = require('./middleware/api-guards');

const app = express();
const PORT = process.env.PORT || 3000;
// Railway sin NODE_ENV=production: se fuerza el modo producción ANTES de leer isDev, para que no fallen abiertas
// las protecciones (URL de AZUL fija, https, cookie Secure, CORS restringido).
if (process.env.RAILWAY_ENVIRONMENT && process.env.NODE_ENV !== 'production') {
  console.warn('AVISO: RAILWAY_ENVIRONMENT está definido y NODE_ENV no es "production"; se fuerza NODE_ENV=production.');
  process.env.NODE_ENV = 'production';
}
const isDev = process.env.NODE_ENV !== 'production';

// Necesario detrás de cualquier proxy real (Render, Railway, Nginx, Cloudflare...):
// sin esto, Express ve la IP del proxy en TODAS las solicitudes y el rate limiting
// termina tratando a todos los usuarios como uno solo (o bloqueándolos a todos juntos).
if (!isDev) app.set('trust proxy', 1);

// Security headers
app.use(helmet({
  contentSecurityPolicy: false, // gestionado por cada página
  crossOriginEmbedderPolicy: false,
  frameguard: false, // el embebido lo controla frame-ancestors (abajo)
  // El inicio de sesión con Google abre una ventana emergente que responde por postMessage:
  // con COOP "same-origin" (valor por defecto) esa ventana queda aislada y se congela.
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
// Content-Security-Policy: solo se cargan scripts del propio sitio y de Google (inicio de sesión), así que
// un script inyectado desde otro dominio no se ejecuta. Los scripts/estilos en línea siguen permitidos porque
// las páginas los usan. Además solo NEURALAB (portafolio) y el propio sitio pueden embeber esta web en un iframe.
// Solo desarrollo: el simulador local de AZUL (AZUL_PAYMENT_URL) debe poder recibir el formulario. Con
// NODE_ENV=production esta variable se ignora, igual que en routes/azul.js.
let devSimulatorOrigin = '';
if (isDev && process.env.AZUL_PAYMENT_URL) {
  try {
    const u = new URL(process.env.AZUL_PAYMENT_URL);
    if (['localhost', '127.0.0.1'].includes(u.hostname)) devSimulatorOrigin = u.origin;
  } catch {}
}
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://accounts.google.com",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "connect-src 'self' https://accounts.google.com",
  "frame-src https://accounts.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  // El formulario de pago con tarjeta se envía a la Página de Pago de AZUL (el servidor no ve datos de tarjeta)
  `form-action 'self' https://pagos.azul.com.do https://contpagos.azul.com.do${process.env.AZUL_ENV !== 'prod' ? ' https://pruebas.azul.com.do' : ''}${devSimulatorOrigin ? ' ' + devSimulatorOrigin : ''}`,
  "frame-ancestors 'self' https://neuralabrd.com https://www.neuralabrd.com http://localhost:* http://127.0.0.1:*",
].join('; ');
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  next();
});

// Comprime HTML/CSS/JS/JSON (deja pasar mp4/jpeg tal cual: ya vienen comprimidos
// y intentar recomprimirlos solo gasta CPU sin ganar tamaño).
app.use(compression());

// CORS: en producción solo el dominio propio
const allowedOrigins = isDev
  ? true
  : [process.env.SITE_URL || 'https://vendoboterd.com'];
app.use(cors({ origin: allowedOrigins, credentials: true }));

// Ninguna ruta JSON necesita más de unos KB (los archivos van por multer, con su propio límite)
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
// Fotos/videos/CSS/JS: cache largo en el navegador. Son cientos de MB de medios
// (varios videos pesan 40-70MB) — sin esto, cada visita los vuelve a descargar
// completos en vez de servirlos desde la caché local a partir de la segunda vista.
// Sin "immutable": las fotos se reemplazan de vez en cuando bajo el mismo nombre
// (ej. portada.jpg), así que el navegador revalida después de un día en vez de
// ignorar por una semana un archivo que en realidad cambió.
// SEO (robots.txt, sitemap.xml, metadatos por página): debe ir ANTES del static
// para que las páginas HTML salgan con su title/description/JSON-LD propios.
app.use(require('./routes/seo'));
// Fotos de embarcaciones: si el navegador acepta WebP y existe la versión .webp junto al
// original (foo.jpeg -> foo.jpeg.webp), se sirve esa; las rutas guardadas no cambian.
const IMG_ROOT = path.join(__dirname, 'public', 'assets', 'img');
// Notas internas (DESCRIPCION.txt, DATOS.txt...) que viven junto a las fotos: nunca se sirven (precios internos/antiguos).
// Se compara la ruta ya decodificada y normalizada para que %2F o // no la eludan. robots.txt y sitemap no están bajo /assets.
app.use((req, res, next) => {
  let p;
  try { p = path.posix.normalize(decodeURIComponent(req.path).replace(/\\/g, '/')); } catch { return next(); }
  if (/^\/assets\/.+\.txt$/i.test(p)) return res.status(404).end();
  next();
});
app.use('/assets/img', (req, res, next) => {
  if (req.method !== 'GET' || !/^\/(RENTAS|VENTAS)\//.test(req.path) || !/\.(jpe?g|png)$/i.test(req.path)) return next();
  res.setHeader('Vary', 'Accept');
  if (!(req.headers.accept || '').includes('image/webp')) return next();
  let rel;
  try { rel = decodeURIComponent(req.path); } catch (e) { return next(); }
  const file = path.join(IMG_ROOT, rel + '.webp');
  if (!file.startsWith(IMG_ROOT + path.sep)) return next();
  fs.access(file, fs.constants.R_OK, (err) => {
    if (err) return next();
    res.type('image/webp');
    res.setHeader('Cache-Control', 'public, max-age=2592000');
    res.sendFile(file);
  });
});
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets'), {
  maxAge: '1d',
  // imagenes, video y fuentes casi nunca cambian de nombre: cache larga; css/js se versionan con ?v=
  setHeaders(res, file) {
    if (/\.(jpe?g|png|webp|avif|gif|svg|mp4|woff2?)$/i.test(file)) res.setHeader('Cache-Control', 'public, max-age=2592000');
    // El logo de los correos lo cargan los clientes de correo desde otro origen: helmet manda CORP same-origin y los navegadores lo bloquean.
    if (/[\/]email-logo\.png$/i.test(file)) res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  }
}));
app.use(express.static(path.join(__dirname, 'public')));
// Los comprobantes de pago NO se sirven como archivos estáticos públicos (pueden
// contener datos bancarios) — se sirven autenticados vía GET /api/bookings/:id/receipt.

// Límite general para todo el API: evita abuso/spam automatizado
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes, intenta de nuevo en unos minutos' },
  // Las rutas de retorno de AZUL tienen su propio límite (con redirección en vez de JSON): un 429 aquí dejaría sin procesar un pago aprobado
  skip: (req) => /^\/payments\/azul\/(approved|declined|cancelled)\//.test(req.path),
});
app.use('/api', apiLimiter);
// Datos personales y comprobantes fuera de la caché del navegador; y nada que cambie datos puede venir de otro sitio (CSRF)
app.use('/api', noStoreApi);
app.use('/api', sameSiteOnly([process.env.SITE_URL || 'https://vendoboterd.com']));

// Límite estricto para acciones sensibles: crear reservas y subir comprobantes de pago
const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.WRITE_LIMIT) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos, espera unos minutos antes de volver a intentar' },
});
app.use('/api/bookings', (req, res, next) => (req.method === 'POST' ? writeLimiter(req, res, next) : next()));

// Pago con tarjeta (AZUL): iniciar pago, tope propio (10 por 15 min por IP); rutas de retorno, tope holgado
// (CGNAT móvil: muchos clientes comparten IP) y, si se excede, redirige a la pantalla de resultado en revisión.
const azulStartLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AZUL_START_LIMIT) || 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos, espera unos minutos antes de volver a intentar' },
});
app.use('/api/payments/azul/start', (req, res, next) => (req.method === 'POST' ? azulStartLimiter(req, res, next) : next()));
const azulReturnLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.redirect(302, '/pago-resultado.html?estado=revision'),
});
app.use(['/api/payments/azul/approved', '/api/payments/azul/declined', '/api/payments/azul/cancelled'], azulReturnLimiter);

// Login/registro/recuperación: límite estricto contra adivinación de contraseñas y spam de correos
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_LIMIT) || 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos, espera unos minutos antes de volver a intentar' },
});
app.use(['/api/auth/login', '/api/auth/register', '/api/auth/forgot', '/api/auth/reset', '/api/auth/google', '/api/auth/me/email', '/api/auth/me/password', '/api/auth/verify-email', '/api/auth/resend-verification'], authLimiter);

const { adminRequired } = require('./middleware/auth');

// Registro de actividad administrativa: últimos 200 eventos (solo admin con 2FA activado)
app.get('/api/admin/audit', adminRequired, async (req, res) => {
  try {
    const rows = await getDB().query(
      `SELECT a.id, a.at, a.action, a.entity, a.entity_id, a.ip, a.detail, u.email AS user_email
       FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200`);
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ error: 'Error del servidor' }); }
});

app.get('/api/admin/stats', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const [boats, bookings, pending, confirmed, revenue, recent] = await Promise.all([
      db.queryOne('SELECT COUNT(*) as c FROM boats WHERE available = true OR for_sale = true'),
      db.queryOne('SELECT COUNT(*) as c FROM bookings'),
      db.queryOne("SELECT COUNT(*) as c FROM bookings WHERE payment_status = 'submitted'"),
      db.queryOne("SELECT COUNT(*) as c FROM bookings WHERE status = 'confirmed'"),
      db.queryOne("SELECT COALESCE(SUM(total_price), 0) as s FROM bookings WHERE status = 'confirmed'"),
      db.query(`SELECT b.*, bt.name as boat_name, u.name as user_name
                FROM bookings b JOIN boats bt ON b.boat_id = bt.id JOIN users u ON b.user_id = u.id
                ORDER BY b.created_at DESC LIMIT 8`),
    ]);
    res.json({
      total_boats: parseInt(boats.c),
      total_bookings: parseInt(bookings.c),
      pending_verification: parseInt(pending.c),
      confirmed_bookings: parseInt(confirmed.c),
      total_revenue: parseFloat(revenue.s),
      recent_bookings: recent,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api/boats', require('./routes/boats'));
app.use('/api/rates', require('./routes/rates'));
app.use('/api/bookings', require('./routes/bookings'));
app.use('/api/payments/azul', require('./routes/azul'));

// Rutas desconocidas: 404 real (antes devolvía el home con 200, lo que Google
// interpreta como páginas duplicadas). Se muestra el home pero sin indexar.
app.get('*', (req, res) => {
  if (req.path.startsWith('/api')) return res.status(404).json({ error: 'Not found' });
  res.setHeader('X-Robots-Tag', 'noindex');
  res.status(404).type('html').send(fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'));
});

// Manejador de errores global: cualquier error no atrapado por una ruta (JSON
// malformado, límite de tamaño de Multer, etc.) cae aquí. Nunca se expone el
// stack trace ni el mensaje interno al cliente, solo un JSON genérico.
app.use((err, req, res, next) => {
  // Nunca console.error(err): el error de JSON malformado lleva el cuerpo recibido (contraseñas incluidas)
  console.error(describeError(err, req));
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'La solicitud es demasiado grande' });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'El archivo supera el tamaño máximo permitido (10MB)' });
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: 'Error del servidor' });
});

// Crear directorios necesarios al arrancar
fs.mkdirSync(path.join(__dirname, 'uploads', 'receipts'), { recursive: true });
fs.mkdirSync(path.join(__dirname, 'uploads', 'ids'), { recursive: true });

init().then(() => {
  // Expiración de retenciones con tarjeta cada 60 s (en lugar de escribir en cada GET público) + aviso al admin
  require('./utils/card-expiry-job').startCardExpiryJob(getDB(), require('./utils/email'), Number(process.env.CARD_EXPIRY_INTERVAL_MS) || undefined);
  if (process.env.NODE_ENV === 'production' && process.env.AZUL_ENV !== 'prod' && process.env.AZUL_ALLOW_TEST_IN_PROD === '1') {
    console.warn('AVISO: AZUL_ALLOW_TEST_IN_PROD=1 con AZUL_ENV distinto de "prod": el pago con tarjeta usa el entorno de PRUEBAS de AZUL en producción. Quítalo al terminar.');
  }
  if (process.env.NODE_ENV === 'production') {
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
      console.warn('AVISO: faltan EMAIL_USER/EMAIL_PASS en producción: no saldrán correos (verificación de cuenta, avisos de pago ni recibos)' + (process.env.AZUL_MERCHANT_ID && process.env.AZUL_AUTH_KEY ? ' y los pagos aprobados con tarjeta quedarán SIN recibo por correo.' : '.'));
    }
    if (!process.env.ADMIN_EMAIL) console.warn('AVISO: falta ADMIN_EMAIL en producción: se usa el administrador por defecto del código. Defínelo en Railway.');
  }
  app.listen(PORT, () => {
    console.log(`\n  VENDO BOTE RD - Servidor corriendo en http://localhost:${PORT}\n`);
  });
}).catch(err => {
  console.error('Error iniciando base de datos:', err);
  process.exit(1);
});
