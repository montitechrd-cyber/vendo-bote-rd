require('dotenv').config();
const { Pool } = require('pg');

// DB_READONLY=1: conectarse a una base real solo para mirar (el servidor no migra ni siembra, y Postgres rechaza cualquier escritura).
// DB_SSL=1: fuerza SSL (necesario con la URL pública de Railway desde el computador local).
const READONLY = process.env.DB_READONLY === '1';
// SSL a Postgres. Por defecto (producción o DB_SSL=1) cifra sin validar el certificado, como siempre.
// DB_SSL_CA (PEM del certificado de la CA; si va en una sola línea, con "\n" literales) => valida contra esa CA.
// DB_SSL_REJECT_UNAUTHORIZED=1 => valida contra las CA del sistema.
function sslConfig() {
  const ca = process.env.DB_SSL_CA && process.env.DB_SSL_CA.replace(/\\n/g, '\n');
  if (ca) return { ca, rejectUnauthorized: true };
  if (process.env.DB_SSL_REJECT_UNAUTHORIZED === '1') return { rejectUnauthorized: true };
  return (process.env.NODE_ENV === 'production' || process.env.DB_SSL === '1') ? { rejectUnauthorized: false } : false;
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: sslConfig(),
  ...(READONLY ? { options: '-c default_transaction_read_only=on' } : {}),
});

const db = {
  async query(sql, params = []) {
    const r = await pool.query(sql, params);
    return r.rows;
  },
  async queryOne(sql, params = []) {
    const r = await pool.query(sql, params);
    return r.rows[0];
  },
  async run(sql, params = []) {
    const r = await pool.query(sql, params);
    return { lastInsertRowid: r.rows[0]?.id ?? null, rowCount: r.rowCount };
  },
};

// Transacción con un cliente DEDICADO del pool y un candado de aviso por usuario (pg_advisory_xact_lock).
// Sirve para que "contar y luego insertar" sea atómico por usuario (tope de reservas pendientes): dos peticiones
// del mismo usuario se serializan y la segunda ya ve la inserción de la primera. El candado se suelta solo al
// terminar la transacción. fn recibe { query, queryOne, run } con la misma forma que db y solo debe usar ese objeto
// (no db/pool: el candado vive en este cliente). Si fn lanza, se hace ROLLBACK y se propaga el error.
const USER_LOCK_NS = 7101;
async function withUserLock(userId, fn) {
  const client = await pool.connect();
  const tx = {
    async query(sql, params = []) { return (await client.query(sql, params)).rows; },
    async queryOne(sql, params = []) { return (await client.query(sql, params)).rows[0]; },
    async run(sql, params = []) {
      const r = await client.query(sql, params);
      return { lastInsertRowid: r.rows[0]?.id ?? null, rowCount: r.rowCount };
    },
  };
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [USER_LOCK_NS, Number(userId)]);
    const out = await fn(tx);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  } finally {
    client.release();
  }
}
db.withUserLock = withUserLock;

async function createTables() {
  // Primero las tablas base (en una base vacía los ALTER de abajo necesitan que ya existan)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      phone TEXT,
      role TEXT DEFAULT 'user',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS boats (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      description TEXT,
      short_description TEXT,
      location TEXT NOT NULL,
      capacity INTEGER NOT NULL,
      length_ft INTEGER,
      year INTEGER,
      brand TEXT,
      price_per_day REAL NOT NULL,
      images TEXT DEFAULT '[]',
      features TEXT DEFAULT '[]',
      amenities TEXT DEFAULT '[]',
      rules TEXT DEFAULT '[]',
      available BOOLEAN DEFAULT TRUE,
      featured BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id SERIAL PRIMARY KEY,
      booking_ref TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id),
      boat_id INTEGER NOT NULL REFERENCES boats(id),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      days INTEGER NOT NULL,
      guests INTEGER DEFAULT 1,
      total_price REAL NOT NULL,
      additionals TEXT DEFAULT '[]',
      additionals_price REAL DEFAULT 0,
      status TEXT DEFAULT 'pending',
      payment_status TEXT DEFAULT 'pending',
      special_requests TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      booking_id INTEGER NOT NULL REFERENCES bookings(id),
      amount REAL NOT NULL,
      bank_name TEXT,
      account_holder TEXT,
      reference_number TEXT,
      receipt_filename TEXT,
      status TEXT DEFAULT 'pending',
      verified_by INTEGER,
      verified_at TIMESTAMPTZ,
      rejection_reason TEXT,
      submitted_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id SERIAL PRIMARY KEY,
      booking_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      boat_id INTEGER NOT NULL,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  // Migraciones sobre tablas existentes
  await pool.query(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS schedule TEXT DEFAULT 'full-day'`).catch(() => {});
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS clerk_id TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`).catch(() => {});
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_clerk_id_idx ON users(clerk_id) WHERE clerk_id IS NOT NULL`).catch(() => {});
  // For-sale columns (added post-launch)
  await pool.query(`ALTER TABLE boats ADD COLUMN IF NOT EXISTS for_sale BOOLEAN DEFAULT FALSE`).catch(() => {});
  await pool.query(`ALTER TABLE boats ADD COLUMN IF NOT EXISTS sale_price REAL`).catch(() => {});
  await pool.query(`ALTER TABLE boats ADD COLUMN IF NOT EXISTS sale_description TEXT`).catch(() => {});
  // Esquema de precio por paquete de horas (renta fuera de Boca Chica: 3h/4h, hora extra, cargo por persona extra, extras de comida)
  await pool.query(`ALTER TABLE boats ADD COLUMN IF NOT EXISTS pricing_scheme TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE boats ADD COLUMN IF NOT EXISTS featured_rank INTEGER`).catch(() => {});
  await pool.query(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS booking_meta TEXT`).catch(() => {});
  // Perfil: cédula (número) y archivos del usuario (foto de perfil y documento) guardados en la base de datos,
  // en tabla aparte para no cargarlos en cada petición autenticada.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS id_number TEXT`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS user_files (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    avatar_data BYTEA, avatar_mime TEXT, avatar_updated_at TIMESTAMPTZ,
    id_data BYTEA, id_mime TEXT
  )`).catch(() => {});
  // Comprobantes de pago guardados en la base de datos (el disco del servidor se borra en cada despliegue)
  await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_data BYTEA`).catch(() => {});
  await pool.query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_mime TEXT`).catch(() => {});
  // Evita doble reserva del mismo turno a nivel de base de datos (la validación en la ruta
  // es check-then-insert y por sí sola no cierra la carrera entre dos solicitudes simultáneas).
  // Un turno solo queda ocupado (y aparece en el calendario) cuando la reserva ya tiene comprobante enviado o pago verificado.
  await pool.query(`DROP INDEX IF EXISTS bookings_slot_unique_idx`).catch(() => {});
  // Pago con tarjeta (AZUL): 'card_pending' también retiene el turno mientras se paga
  await pool.query(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS payment_method TEXT DEFAULT 'transfer'`).catch(() => {});
  // Cambio de fecha de la reserva: cuántas veces se movió y cuál era la fecha original
  await pool.query(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reschedule_count INTEGER DEFAULT 0`).catch(() => {});
  await pool.query(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS original_start_date TEXT`).catch(() => {});
  await pool.query(`DROP INDEX IF EXISTS bookings_slot_active_idx`).catch(() => {});
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS bookings_slot_active_idx ON bookings(boat_id, start_date, schedule) WHERE status IN ('confirmed','pending') AND payment_status IN ('card_pending','submitted','verified')`).catch(() => {});
  await pool.query(`
    CREATE TABLE IF NOT EXISTS card_payments (
      id SERIAL PRIMARY KEY,
      booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
      order_number TEXT UNIQUE NOT NULL,
      amount_dop_cents BIGINT NOT NULL,
      itbis_dop_cents BIGINT NOT NULL,
      usd_total REAL NOT NULL,
      usd_dop_rate REAL NOT NULL,
      status TEXT DEFAULT 'created',
      iso_code TEXT,
      response_message TEXT,
      authorization_code TEXT,
      rrn TEXT,
      azul_datetime TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    )`).catch(() => {});
  // Cobros hechos contra el ambiente de pruebas de AZUL (certificación): no mueven dinero real
  await pool.query(`ALTER TABLE card_payments ADD COLUMN IF NOT EXISTS is_test BOOLEAN DEFAULT FALSE`).catch(() => {});
  // Conversión de moneda DCC (solo si el tarjetahabiente la aceptó); se muestra en el recibo
  for (const col of ['dcc_currency', 'dcc_amount', 'dcc_rate', 'dcc_markup']) {
    await pool.query(`ALTER TABLE card_payments ADD COLUMN IF NOT EXISTS ${col} TEXT`).catch(() => {});
  }
  await pool.query(`CREATE INDEX IF NOT EXISTS card_payments_booking_idx ON card_payments(booking_id)`).catch(() => {});
  await pool.query(`ALTER TABLE card_payments ADD COLUMN IF NOT EXISTS dup_notified BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
  // Expiración de retenciones: índice parcial para que el UPDATE periódico no recorra toda la tabla
  await pool.query(`CREATE INDEX IF NOT EXISTS bookings_card_pending_created_idx ON bookings(created_at) WHERE payment_status = 'card_pending'`).catch(() => {});
  // Una sola retención con tarjeta activa por usuario (evita bloquear decenas de turnos con peticiones en paralelo)
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS bookings_user_card_pending_idx ON bookings(user_id) WHERE status = 'pending' AND payment_status = 'card_pending'`).catch(() => {});
  // El registro del cobro no se borra en cascada con la reserva (trazabilidad): ON DELETE RESTRICT.
  // Idempotente: solo recrea la constraint si la existente no es ya RESTRICT (confdeltype 'r').
  await pool.query(`
    DO $$
    DECLARE c RECORD;
    BEGIN
      IF to_regclass('card_payments') IS NULL THEN RETURN; END IF;
      FOR c IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'card_payments'::regclass AND contype = 'f' AND confrelid = 'bookings'::regclass AND confdeltype <> 'r'
      LOOP
        EXECUTE format('ALTER TABLE card_payments DROP CONSTRAINT %I', c.conname);
        EXECUTE 'ALTER TABLE card_payments ADD CONSTRAINT card_payments_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE RESTRICT';
      END LOOP;
    END $$`).catch((e) => console.error('Migración card_payments RESTRICT:', e.message));
  // Datos de perfil que la plataforma pide aparte de Clerk (nombre/apellido reales,
  // teléfono, foto de cédula/pasaporte opcional) — ver routes/auth.js complete-profile.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name TEXT`).catch(() => {});
  // Restablecer / crear contraseña por correo (se guarda solo el hash del token)
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_token_hash TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_expires TIMESTAMPTZ`).catch(() => {});
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS id_document_filename TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_completed BOOLEAN DEFAULT FALSE`).catch(() => {});
  // Verificación del correo (evita que alguien registre el correo de otra persona y se quede con su cuenta)
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT FALSE`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verify_hash TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verify_expires TIMESTAMPTZ`);
  // Sesiones cerradas con "Cerrar sesión" (la cookie robada deja de servir aunque no haya expirado)
  await pool.query(`CREATE TABLE IF NOT EXISTS revoked_sessions (token_hash TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL)`);
  // 2FA TOTP de administradores: el secreto va CIFRADO (AES-256-GCM); totp_last_step impide reutilizar un código
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN DEFAULT FALSE`).catch(() => {});
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step INTEGER`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS totp_recovery_codes (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`).catch(() => {});
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_totp_recovery_user ON totp_recovery_codes (user_id, code_hash)`).catch(() => {});
  // Registro de auditoría de acciones administrativas (sin contraseñas, secretos, códigos ni tarjetas)
  await pool.query(`CREATE TABLE IF NOT EXISTS audit_log (
    id SERIAL PRIMARY KEY,
    at TIMESTAMPTZ DEFAULT NOW(),
    user_id INTEGER,
    action TEXT NOT NULL,
    entity TEXT,
    entity_id TEXT,
    ip TEXT,
    detail TEXT
  )`).catch(() => {});
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log (at DESC)`).catch(() => {});
}

let SNAPSHOT_IMPORTED = false;
async function importSnapshot() {
  const file = require('path').join(__dirname, 'scripts', 'boats-snapshot.json');
  let data;
  try { data = JSON.parse(require('fs').readFileSync(file, 'utf8')); } catch { return false; }
  if (!data.boats || !data.boats.length) return false;
  const j = (v) => JSON.stringify(v == null ? [] : v);
  for (const b of data.boats) {
    await pool.query(
      `INSERT INTO boats (name,slug,description,short_description,location,capacity,length_ft,year,brand,price_per_day,images,features,amenities,rules,available,featured,for_sale,sale_price,sale_description,pricing_scheme)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) ON CONFLICT (slug) DO NOTHING`,
      [b.name, b.slug, b.description, b.short_description, b.location, b.capacity, b.length_ft, b.year, b.brand, b.price_per_day,
       j(b.images), j(b.features), j(b.amenities), j(b.rules), !!b.available, !!b.featured, !!b.for_sale, b.sale_price, b.sale_description,
       b.pricing_scheme ? JSON.stringify(b.pricing_scheme) : null]
    );
    await pool.query('UPDATE boats SET featured_rank = $1 WHERE slug = $2', [b.featured_rank ?? null, b.slug]);
  }
  SNAPSHOT_IMPORTED = true; // el catálogo ya viene con todos los ajustes: las migraciones de datos no se vuelven a aplicar encima
  console.log('  Catálogo local cargado:', data.boats.length, 'embarcaciones (copia de producción del', data.generado + ')');
  return true;
}

async function seedData() {
  // La autenticación es propia (ver middleware/auth.js y routes/auth.js). El administrador
  // es el usuario cuyo correo coincide con ADMIN_EMAIL: se marca aquí en cada arranque y
  // crea su contraseña con "Olvidé mi contraseña" (nunca se siembra una contraseña local).
  const adminEmail = (process.env.ADMIN_EMAIL || 'montitechrd@gmail.com').toLowerCase();
  await pool.query("UPDATE users SET role = 'admin' WHERE lower(email) = $1", [adminEmail]);

  const count = await db.queryOne('SELECT COUNT(*) as c FROM boats');
  if (parseInt(count.c) > 0) return;

  // Desarrollo local: base vacía -> se carga el catálogo real (copia del catálogo público de vendoboterd.com,
  // scripts/boats-snapshot.json) para que el local se vea y funcione igual que producción.
  if (process.env.NODE_ENV !== 'production' && await importSnapshot()) return;

  await db.run(
    `INSERT INTO boats (name,slug,description,short_description,location,capacity,length_ft,year,brand,price_per_day,images,features,amenities,rules,available,featured)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      'Lancha Gober', 'lancha-gober',
      'La renta incluye 6 horas a bordo de la Lancha Gober: salida desde Boca Chica, un recorrido completo por la playa y anclaje para que disfrutes nadando en las tranquilas aguas de Boca Chica con toda tu familia o grupo. Una experiencia completa en el mar dominicano.',
      'Lancha premium para disfrutar la playa de Boca Chica, anclados en sus aguas tranquilas en familia o grupo.',
      'Boca Chica', 15, 32, 2022, 'Gober Marine', 850,
      JSON.stringify(['/assets/img/GOBER/GOBER (6).jpeg','/assets/img/GOBER/GOBER (1).jpeg','/assets/img/GOBER/GOBER (2).jpeg','/assets/img/GOBER/GOBER (3).jpeg','/assets/img/GOBER/GOBER (4).jpeg','/assets/img/GOBER/GOBER (5).jpeg','/assets/img/GOBER/GOBER (7).jpeg','/assets/img/GOBER/GOBER (8).jpeg','/assets/img/GOBER/GOBER (9).jpeg']),
      JSON.stringify(['Motor potente','Cubierta abierta','Toldo de sol','Nevera a bordo','Sistema de sonido','GPS marino','Equipo de seguridad']),
      JSON.stringify(['Refrigerio','Hielo','Cervezas','Agua','1 hora de Jet Ski']),
      JSON.stringify(['Máximo 15 personas','No fumar a bordo','Chalecos obligatorios para menores','Respetar horarios de salida']),
      true, true,
    ]
  );

  await db.run(
    `INSERT INTO boats (name,slug,description,short_description,location,capacity,length_ft,year,brand,price_per_day,images,features,amenities,rules,available,featured)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      'Sea Ray Sundancer', 'sea-ray-sundancer',
      'Experimenta el lujo en el mar a bordo de la Sea Ray Sundancer. Esta embarcación de alto rendimiento combina elegancia y potencia para ofrecerte una experiencia náutica premium anclada en las playas de Boca Chica.',
      'Lancha de lujo con cabina, perfecta para disfrutar anclados en las playas de Boca Chica.',
      'Boca Chica', 8, 31, 2021, 'Sea Ray', 1200,
      JSON.stringify(['/assets/img/SEARAY/SEARAY (1).png','/assets/img/SEARAY/SEARAY (2).png','/assets/img/SEARAY/SEARAY (3).png','/assets/img/SEARAY/SEARAY (4).png','/assets/img/SEARAY/SEARAY (5).png']),
      JSON.stringify(['Motor de alto rendimiento','Cabina con climatización','Cubierta de sol','Nevera a bordo','Sistema de sonido premium','GPS marino','Equipo de seguridad completo','Zona de baño a popa']),
      JSON.stringify(['Refrigerio','Hielo','Bebidas','Agua','Toallas a bordo']),
      JSON.stringify(['Máximo 8 personas','No fumar a bordo','Chalecos obligatorios para menores','Respetar horarios de salida','No mascotas']),
      true, true,
    ]
  );
}

// Migraciones de datos de una sola vez: cada una se aplica exactamente una vez contra
// la base real (Railway/Supabase), sin importar cuántas veces reinicie el servidor,
// para no pisar cambios de precio/ubicación que el admin haga después a mano.
async function runDataMigrationOnce(name, fn) {
  await pool.query(`CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW())`);
  const already = await pool.query('SELECT 1 FROM migrations WHERE name = $1', [name]);
  if (already.rowCount) return;
  if (SNAPSHOT_IMPORTED) { await pool.query('INSERT INTO migrations (name) VALUES ($1)', [name]); return; }
  await fn();
  await pool.query('INSERT INTO migrations (name) VALUES ($1)', [name]);
  console.log('Migración de datos aplicada:', name);
}

// Boca Chica pasa de cotizar por extras a la carta (jet ski, parrillada, decoración,
// buffet) a un precio fijo todo incluido: 1h de Jet Ski, parrillada, agua, hielo,
// gasolina, tripulación y cocinero. Precios: Lupita $750, Elite $900, resto $1500.
// Elite y Lupita quedan marcadas como Boca Chica (la ubicación estaba desactualizada).
async function migrateBocaChicaPricing() {
  const STANDARD_INCLUSIONS = ['1 hora de Jet Ski', 'Parrillada', 'Agua', 'Hielo', 'Gasolina', 'Tripulación', 'Cocinero'];

  await pool.query(`UPDATE boats SET location = 'Boca Chica' WHERE slug IN ('elite','lupita')`);
  await pool.query(`UPDATE boats SET price_per_day = 750 WHERE slug = 'lupita'`);
  await pool.query(`UPDATE boats SET price_per_day = 900 WHERE slug = 'elite'`);
  await pool.query(`UPDATE boats SET price_per_day = 1500 WHERE location = 'Boca Chica' AND slug NOT IN ('elite','lupita')`);
  await pool.query(`UPDATE boats SET description = REPLACE(description, '$700 usd', '$750 usd') WHERE slug = 'lupita'`);

  const { rows: bocaChicaBoats } = await pool.query(`SELECT id, amenities FROM boats WHERE location = 'Boca Chica'`);
  for (const boat of bocaChicaBoats) {
    const current = JSON.parse(boat.amenities || '[]');
    const merged = [...current];
    STANDARD_INCLUSIONS.forEach(item => { if (!merged.includes(item)) merged.push(item); });
    await pool.query('UPDATE boats SET amenities = $1 WHERE id = $2', [JSON.stringify(merged), boat.id]);
  }
}

// Pone como primera foto (portada) del catálogo la que el dueño eligió para
// Perla Negra y Yate 3. Busca por nombre porque estos botes se cargaron desde
// el panel de administración y no existen en ningún script de siembra.
async function migrateBoatCoverPhotos() {
  const covers = [
    { nameLike: '%Perla Negra%', coverPath: '/assets/img/RENTAS/perla negra/foto-4.jpeg' },
    { nameLike: '%Yate 3%', coverPath: '/assets/img/RENTAS/yate 3/portada.jpg' },
  ];

  for (const { nameLike, coverPath } of covers) {
    const { rows } = await pool.query('SELECT id, images FROM boats WHERE name ILIKE $1', [nameLike]);
    for (const boat of rows) {
      const current = JSON.parse(boat.images || '[]');
      const reordered = [coverPath, ...current.filter(img => img !== coverPath)];
      await pool.query('UPDATE boats SET images = $1 WHERE id = $2', [JSON.stringify(reordered), boat.id]);
    }
  }
}

// La foto de portada de Perla Negra se renombró (foto-4.jpeg -> portada perla negra.jpeg)
// y la ruta vieja quedó rota en la base. Reemplaza la ruta rota y la deja como portada.
async function migratePerlaNegraCoverRename() {
  const oldPath = '/assets/img/RENTAS/perla negra/foto-4.jpeg';
  const newPath = '/assets/img/RENTAS/perla negra/portada perla negra.jpeg';
  const { rows } = await pool.query("SELECT id, images FROM boats WHERE name ILIKE '%Perla Negra%'");
  for (const boat of rows) {
    const current = JSON.parse(boat.images || '[]');
    const reordered = [newPath, ...current.filter(img => img !== oldPath && img !== newPath)];
    await pool.query('UPDATE boats SET images = $1 WHERE id = $2', [JSON.stringify(reordered), boat.id]);
  }
}

// Precios por día de la semana y combo de cumpleaños (tabla del dueño, 2026-10-12).
// Se busca por nombre porque varias de estas embarcaciones se cargaron desde el panel.
async function migrateDayBasedPricing() {
  const COMBO = ['1 hora de jetski', 'Decoración', 'Bizcocho', 'Parrillada', 'Cocinero', 'Refresco'];
  const boats = [
    { like: '%Lupita%',         weekday: 500, weekday_birthday: 650,  weekend: 550, weekend_birthday: 750,  capacity: 15 },
    { like: '%Perla Negra%',    weekday: 700, weekday_birthday: 1100, weekend: 750, weekend_birthday: 1000, capacity: 12 },
    { like: '%Refugio Marino%', weekday: 700, weekday_birthday: 1000, weekend: 800, weekend_birthday: 1200, capacity: 25 },
    { like: '%Elite%',          weekday: 800, weekday_birthday: 1000, weekend: 900, weekend_birthday: 1200, capacity: 20 },
  ];
  for (const b of boats) {
    const scheme = {
      type: 'day_based',
      prices: { weekday: b.weekday, weekday_birthday: b.weekday_birthday, weekend: b.weekend, weekend_birthday: b.weekend_birthday },
      birthday_combo: COMBO,
    };
    await pool.query(
      "UPDATE boats SET pricing_scheme = $1, price_per_day = $2, capacity = $3, location = 'Boca Chica' WHERE name ILIKE $4",
      [JSON.stringify(scheme), b.weekday, b.capacity, b.like]
    );
  }
}

// Los textos de Lupita, Elite, Perla Negra y Refugio Marino tenían capacidad y precios viejos
// (o la plantilla "PENDIENTE"). Se reescriben acordes a la tabla de precios por día.
async function migrateDayBasedCopy() {
  const boats = [
    { like: '%Lupita%', type: 'lancha', name: 'Lupita', capacity: 15 },
    { like: '%Perla Negra%', type: 'yate', name: 'Perla Negra', capacity: 12 },
    { like: '%Refugio Marino%', type: 'bote', name: 'Refugio Marino', capacity: 25 },
    { like: '%Elite%', type: 'yate', name: 'Elite', capacity: 20 },
  ];
  const amenities = ['1 hora de Jet Ski', 'Parrillada', 'Agua', 'Hielo', 'Gasolina', 'Tripulación', 'Cocinero'];
  for (const b of boats) {
    const short = `${b.type[0].toUpperCase()}${b.type.slice(1)} ${b.name} en Boca Chica para hasta ${b.capacity} personas.`;
    const desc = `Renta del ${b.type} ${b.name} en Boca Chica, con capacidad para ${b.capacity} personas. Incluye 1 hora de Jet Ski, parrillada, agua, hielo, gasolina, tripulación y cocinero. El precio varía según el día de la semana, y puedes agregar el combo de cumpleaños (1 hora de jetski, decoración, bizcocho, parrillada, agua, hielo y refresco).`;
    const rules = [`Máximo ${b.capacity} personas`];
    await pool.query(
      'UPDATE boats SET short_description = $1, description = $2, rules = $3, amenities = $4 WHERE name ILIKE $5',
      [short, desc, JSON.stringify(rules), JSON.stringify(amenities), b.like]
    );
  }
}

// Servicio normal (sin combo) NO incluye la hora de jetski; el combo de cumpleaños sí.
// Se guarda en el esquema lo que incluye el servicio normal y se ajustan descripción y amenidades.
async function migrateDayBasedIncluded() {
  const included = ['Agua', 'Hielo', 'Gasolina', 'Tripulación'];
  const { rows } = await pool.query("SELECT id, pricing_scheme FROM boats WHERE pricing_scheme LIKE '%day_based%'");
  for (const boat of rows) {
    const scheme = JSON.parse(boat.pricing_scheme);
    scheme.included = included;
    const { rows: [b] } = await pool.query('SELECT name, capacity FROM boats WHERE id = $1', [boat.id]);
    const desc = `Renta de ${b.name} en Boca Chica, con capacidad para ${b.capacity} personas. El servicio normal incluye parrillada, agua, hielo, gasolina, tripulación y cocinero. El precio varía según el día de la semana. Con el combo de cumpleaños se agrega 1 hora de jetski, decoración, bizcocho y refresco.`;
    await pool.query('UPDATE boats SET pricing_scheme = $1, amenities = $2, description = $3 WHERE id = $4',
      [JSON.stringify(scheme), JSON.stringify(included), desc, boat.id]);
  }
}

// "Yate 1" (La Romana) pasa a llamarse Azimut Nona. Las fotos conservan su ruta.
async function migrateRenameYate1() {
  await pool.query(
    `UPDATE boats SET name = 'Azimut Nona', slug = 'azimut-nona',
       short_description = 'Yate Azimut Nona para paseos privados en La Romana.'
     WHERE slug = 'yate-1-la-romana'`
  );
}

// "Yate 3" pasa a llamarse Andrea del Mar. Las fotos conservan su ruta.
async function migrateRenameYate3() {
  await pool.query("UPDATE boats SET name = 'Andrea del Mar', slug = 'andrea-del-mar' WHERE slug = 'yate-3'");
}

// Azimut Nona: precio $5,000 por día (antes figuraba $2,500 como Yate 1).
async function migrateAzimutNonaPrice() {
  await pool.query(
    `UPDATE boats SET price_per_day = 5000,
       description = $1, rules = $2
     WHERE slug = 'azimut-nona'`,
    [
      'Renta del yate Azimut Nona con salida desde La Romana. Precio: $5,000 usd por día. Capacidad estimada en 15 personas — pendiente confirmar el detalle exacto de inclusiones.',
      JSON.stringify(['Precio: $5,000 usd por día', 'Capacidad estimada: 15 personas (pendiente de confirmar)']),
    ]
  );
}

// Quita de las galerías las rutas locales a archivos que ya no existen (ej. fotos borradas
// al reemplazarlas), para que no salgan fotos rotas.
async function migrateRemoveBrokenImagePaths() {
  const fsx = require('fs');
  const pathx = require('path');
  const { rows } = await pool.query('SELECT id, name, images FROM boats');
  for (const boat of rows) {
    const current = JSON.parse(boat.images || '[]');
    const kept = current.filter(p => !String(p).startsWith('/assets/') || fsx.existsSync(pathx.join(__dirname, 'public', p)));
    if (kept.length !== current.length) {
      console.log('  [imágenes] ' + boat.name + ': se quitaron ' + (current.length - kept.length) + ' ruta(s) rota(s)');
      await pool.query('UPDATE boats SET images = $1 WHERE id = $2', [JSON.stringify(kept), boat.id]);
    }
  }
}

// Todas las embarcaciones de Boca Chica quedan destacadas (se muestran en la home).
async function migrateFeatureBocaChica() {
  await pool.query("UPDATE boats SET featured = true WHERE location = 'Boca Chica' AND for_sale = false");
}

// Perla Negra: el dueño corrigió la tabla (combo cumpleaños L-V $1,000 y S-D $1,100).
async function migratePerlaNegraPrices() {
  const { rows } = await pool.query("SELECT id, pricing_scheme FROM boats WHERE name ILIKE '%Perla Negra%' AND pricing_scheme LIKE '%day_based%'");
  for (const b of rows) {
    const scheme = JSON.parse(b.pricing_scheme);
    scheme.prices = { weekday: 700, weekday_birthday: 1000, weekend: 750, weekend_birthday: 1100 };
    await pool.query('UPDATE boats SET pricing_scheme = $1, price_per_day = 700 WHERE id = $2', [JSON.stringify(scheme), b.id]);
  }
}

// Perla Negra: la foto número 4 de la galería pasa al segundo lugar.
async function migratePerlaNegraPhotoOrder() {
  const { rows } = await pool.query("SELECT id, images FROM boats WHERE name ILIKE '%Perla Negra%'");
  for (const boat of rows) {
    const imgs = JSON.parse(boat.images || '[]');
    if (imgs.length < 4) continue;
    const [fourth] = imgs.splice(3, 1);
    imgs.splice(1, 0, fourth);
    await pool.query('UPDATE boats SET images = $1 WHERE id = $2', [JSON.stringify(imgs), boat.id]);
  }
}

// Andrea del Mar: combo de cumpleaños (+$300 sobre el precio normal de $1,500; igual todos los días).
async function migrateAndreaDelMarCombo() {
  const included = ['Agua', 'Hielo', 'Gasolina', 'Tripulación'];
  const scheme = {
    type: 'day_based',
    prices: { weekday: 1500, weekday_birthday: 1800, weekend: 1500, weekend_birthday: 1800 },
    birthday_combo: ['1 hora de jetski', 'Decoración', 'Bizcocho', 'Parrillada', 'Cocinero', 'Refresco'],
    included,
  };
  const { rows } = await pool.query("SELECT id, capacity FROM boats WHERE slug = 'andrea-del-mar'");
  for (const b of rows) {
    const desc = `Renta de Andrea del Mar en Boca Chica, con capacidad para ${b.capacity} personas. El servicio normal incluye parrillada, agua, hielo, gasolina, tripulación y cocinero. Con el combo de cumpleaños se agrega 1 hora de jetski, decoración, bizcocho y refresco.`;
    await pool.query(
      "UPDATE boats SET pricing_scheme = $1, price_per_day = 1500, amenities = $2, description = $3, short_description = $4, rules = $5 WHERE id = $6",
      [JSON.stringify(scheme), JSON.stringify(included), desc, 'Yate Andrea del Mar en Boca Chica para hasta ' + b.capacity + ' personas.', JSON.stringify(['Máximo ' + b.capacity + ' personas']), b.id]
    );
  }
}

// Catamarán con Tobogán: datos confirmados por el dueño (precio único $1,350, 20 personas, 3 horas, hora extra $180).
async function migrateCatamaranTobogan() {
  const { rows } = await pool.query("SELECT id, pricing_scheme FROM boats WHERE name ILIKE '%Tobog%'");
  for (const b of rows) {
    const scheme = b.pricing_scheme ? JSON.parse(b.pricing_scheme) : {};
    scheme.type = 'hourly';
    scheme.packages = [{ hours: 3, price: 1350 }];
    scheme.extra_hour_price = 180;
    scheme.time_slots = ['8:30 am – 11:30 am', '11:30 am – 2:30 pm', '2:30 pm – 5:30 pm'];
    scheme.meal_addons = [
      { key: 'almuerzo', name: 'Almuerzo dominicano (buffet)', price: 15, per_person: true },
      { key: 'hamburguesas', name: 'Hamburguesas', price: 15, per_person: true },
      { key: 'hamburguesas_pollo', name: 'Hamburguesas y pollo', price: 20, per_person: true },
      { key: 'langostas', name: 'Langostas', price: 35, per_person: true },
    ];
    const amenities = [
      'Catamarán y combustible',
      'Transporte privado de ida y vuelta desde tu hotel o villa',
      'Equipo de snorkel',
      'Paddle board',
      'Open bar: ron, cerveza Presidente, mamajuana, mojito, ponche de frutas, refrescos, agua y hielo',
      'Snacks: sándwiches, frutas tropicales y nachos con salsa',
    ];
    const description = 'Catamarán privado con tobogán para hasta 20 personas. Recorrido de 3 horas con zona de snorkel, bancos de arena (piscinas naturales) y visita al delfinario para ver a los delfines desde afuera. Incluye catamarán y combustible, transporte privado de ida y vuelta desde tu hotel o villa, equipo de snorkel, paddle board, open bar y snacks. Puedes traer tus propias bebidas y comida si lo deseas, o añadir almuerzo y horas extra.';
    await pool.query(
      'UPDATE boats SET pricing_scheme = $1, price_per_day = 1350, capacity = 20, amenities = $2, description = $3, short_description = $4, rules = $5 WHERE id = $6',
      [JSON.stringify(scheme), JSON.stringify(amenities), description,
       'Catamarán privado con tobogán, open bar y snacks. 3 horas, hasta 20 personas.',
       JSON.stringify(['Duración: 3 horas', 'Máximo 20 personas', 'Puedes traer tus propias bebidas y comida si lo deseas']), b.id]
    );
  }
}

// Datos confirmados por el dueño para embarcaciones fuera de Boca Chica (2026-10-13).
async function migrateOutsideBocaChicaDetails() {
  // Catamarán con Tobogán: $1,350 por 3 horas, 20 personas, hora extra $180.
  const cats = await pool.query("SELECT id, pricing_scheme FROM boats WHERE name ILIKE '%Tobog%'");
  for (const b of cats.rows) {
    const scheme = b.pricing_scheme ? JSON.parse(b.pricing_scheme) : {};
    scheme.type = 'hourly';
    scheme.packages = [{ hours: 3, price: 1350 }];
    scheme.extra_hour_price = 180;
    scheme.time_slots = ['8:30 am – 11:30 am', '11:30 am – 2:30 pm', '2:30 pm – 5:30 pm'];
    scheme.meal_addons = [
      { key: 'almuerzo', name: 'Almuerzo dominicano (buffet)', price: 15, per_person: true },
      { key: 'hamburguesas', name: 'Hamburguesas', price: 15, per_person: true },
      { key: 'hamburguesas_pollo', name: 'Hamburguesas y pollo', price: 20, per_person: true },
      { key: 'langostas', name: 'Langostas', price: 35, per_person: true },
    ];
    const amenities = [
      'Catamarán y combustible',
      'Transporte privado de ida y vuelta desde tu hotel o villa',
      'Equipo de snorkel',
      'Paddle board',
      'Open bar: ron, cerveza Presidente, mamajuana, mojito, ponche de frutas, refrescos, agua y hielo',
      'Snacks: sándwiches, frutas tropicales y nachos con salsa',
    ];
    const description = 'Catamarán privado con tobogán para hasta 20 personas. Recorrido de 3 horas con zona de snorkel, bancos de arena (piscinas naturales) y visita al delfinario para ver a los delfines desde afuera. Incluye catamarán y combustible, transporte privado de ida y vuelta desde tu hotel o villa, equipo de snorkel, paddle board, open bar y snacks. Puedes traer tus propias bebidas y comida si lo deseas, o añadir almuerzo y horas extra.';
    await pool.query(
      'UPDATE boats SET pricing_scheme = $1, price_per_day = 1350, capacity = 20, amenities = $2, description = $3, short_description = $4, rules = $5 WHERE id = $6',
      [JSON.stringify(scheme), JSON.stringify(amenities), description,
       'Catamarán privado con tobogán, open bar y snacks. 3 horas, hasta 20 personas.',
       JSON.stringify(['Duración: 3 horas', 'Máximo 20 personas', 'Puedes traer tus propias bebidas y comida si lo deseas']), b.id]
    );
  }

  // Princess 50: 3h $1,250 / 4h $1,450 hasta 10 personas; +$80 por persona extra (máx. 20); hora extra $265.
  const prin = await pool.query("SELECT id, pricing_scheme FROM boats WHERE name ILIKE '%Princess 50%'");
  for (const b of prin.rows) {
    const scheme = b.pricing_scheme ? JSON.parse(b.pricing_scheme) : {};
    scheme.type = 'hourly';
    scheme.packages = [{ hours: 3, price: 1250 }, { hours: 4, price: 1450 }];
    scheme.extra_hour_price = 265;
    scheme.overage_threshold = 10;
    scheme.overage_price_per_person = 80;
    scheme.max_capacity = 20;
    const amenities = [
      'Yate y gasolina',
      'Capitán y marino',
      'Transporte privado de ida y vuelta desde tu hotel o villa',
      'Equipos de snorkel',
      'Nachos con salsa',
      'Frutas tropicales',
      'Open bar: cerveza, hielo, agua, refrescos, mamajuana, ron y jugos',
    ];
    const description = 'Yate Princess 50 en Punta Cana. El precio incluye hasta 10 personas (cada persona extra +$80, capacidad máxima 20). Incluye yate y gasolina, capitán y marino, transporte privado de ida y vuelta desde tu hotel o villa, equipos de snorkel, nachos con salsa, frutas tropicales y open bar. Visita las piscinas naturales de Punta Cana y la zona de snorkel. Puedes traer tu propia bebida al yate.';
    await pool.query(
      'UPDATE boats SET pricing_scheme = $1, price_per_day = 1250, amenities = $2, description = $3, short_description = $4, rules = $5 WHERE id = $6',
      [JSON.stringify(scheme), JSON.stringify(amenities), description,
       'Yate Princess 50 con open bar, snorkel y transporte privado. Desde 3 horas, hasta 20 personas.',
       JSON.stringify(['Precio para hasta 10 personas; cada persona extra +$80', 'Capacidad máxima: 20 personas', 'Puedes traer tu propia bebida al yate']), b.id]
    );
  }
}

// Catamarán 36 (salida desde Cap Cana): $1,950 por 4 horas, 18 personas.
// El combo de cumpleaños incluye también la parrillada y el cocinero.
async function migrateBirthdayComboCook() {
  const COMBO = ['1 hora de jetski', 'Decoración', 'Bizcocho', 'Parrillada', 'Cocinero', 'Refresco'];
  const { rows } = await pool.query("SELECT id, pricing_scheme FROM boats WHERE pricing_scheme LIKE '%birthday_combo%'");
  for (const b of rows) {
    const scheme = JSON.parse(b.pricing_scheme);
    scheme.birthday_combo = COMBO;
    await pool.query('UPDATE boats SET pricing_scheme = $1 WHERE id = $2', [JSON.stringify(scheme), b.id]);
  }
}
// Limpieza única pedida por la dueña: todas las reservas hechas hasta esa hora eran pruebas.
// La parrillada y el cocinero van únicamente con el combo de cumpleaños (no en el servicio normal).
async function migrateCookOnlyInCombo() {
  const INCLUDED = ['Agua', 'Hielo', 'Gasolina', 'Tripulación'];
  const COMBO_TXT = '1 hora de jetski, decoración, bizcocho, parrillada, cocinero y refresco';
  const fix = (t) => t == null ? t : t
    .replace(/incluye parrillada, agua, hielo, gasolina, tripulación y cocinero/g, 'incluye agua, hielo, gasolina y tripulación')
    .replace(/se agrega [^.]*./, 'se agrega ' + COMBO_TXT + '.');
  const { rows } = await pool.query("SELECT id, pricing_scheme, description, short_description FROM boats WHERE pricing_scheme LIKE '%day_based%'");
  for (const b of rows) {
    const scheme = JSON.parse(b.pricing_scheme);
    scheme.included = INCLUDED;
    await pool.query('UPDATE boats SET pricing_scheme = $1, amenities = $2, description = $3, short_description = $4 WHERE id = $5',
      [JSON.stringify(scheme), JSON.stringify(INCLUDED), fix(b.description), fix(b.short_description), b.id]);
  }
}
// Agua y hielo van en el servicio normal, no son un extra del combo de cumpleaños.
async function migrateComboWithoutWaterIce() {
  const COMBO = ['1 hora de jetski', 'Decoración', 'Bizcocho', 'Parrillada', 'Cocinero', 'Refresco'];
  const { rows } = await pool.query("SELECT id, pricing_scheme FROM boats WHERE pricing_scheme LIKE '%birthday_combo%'");
  for (const b of rows) {
    const scheme = JSON.parse(b.pricing_scheme);
    scheme.birthday_combo = COMBO;
    await pool.query('UPDATE boats SET pricing_scheme = $1 WHERE id = $2', [JSON.stringify(scheme), b.id]);
  }
}
// Descripciones listas para clientes: sin notas internas ni datos "pendientes de confirmar".
async function migrateLaunchDescriptions() {
  const rows = [
    ['la-santa', 'La Santa es un yate privado con salida desde La Romana, ideal para pasar un día en el mar con tu grupo. Tiene capacidad para hasta 12 personas y es perfecto para celebraciones, paseos en familia o encuentros con amigos. Precio desde $1,600 USD. Escríbenos para coordinar tu fecha y conocer los detalles de tu salida.', 'Yate privado La Santa para hasta 12 personas, con salida desde La Romana.'],
    ['yate-2-la-romana', 'Yate privado con salida desde La Romana, pensado para disfrutar el mar con comodidad y privacidad. Tiene capacidad para hasta 15 personas, ideal para celebraciones y paseos en grupo. Precio desde $2,500 USD. Escríbenos para coordinar tu fecha y conocer los detalles de tu salida.', 'Yate privado para hasta 15 personas, con salida desde La Romana.'],
    ['azimut-nona', 'El Azimut Nona es un yate de lujo con salida desde La Romana, para quienes buscan una experiencia exclusiva en el mar. Tiene capacidad para hasta 15 personas y es ideal para celebraciones especiales y paseos privados. Precio: $5,000 USD por día. Escríbenos para coordinar tu fecha y conocer los detalles de tu salida.', 'Yate de lujo Azimut Nona para hasta 15 personas, con salida desde La Romana.'],
    ['nicole', 'Nicole es una lancha privada con salida desde La Romana, perfecta para un paseo cómodo y relajado con tu familia o amigos. Tiene capacidad para hasta 12 personas. Precio: $1,800 USD. Escríbenos para coordinar tu fecha y conocer los detalles de tu salida.', 'Lancha privada Nicole para hasta 12 personas, con salida desde La Romana.'],
  ];
  for (const [slug, description, short] of rows) {
    await pool.query('UPDATE boats SET description = $1, short_description = $2 WHERE slug = $3', [description, short, slug]);
  }
  // Embarcaciones en venta: se quitan las frases internas ("sujeto a confirmación") y queda "precio a consultar"
  const sale = await pool.query('SELECT id, description, sale_description FROM boats WHERE for_sale = true');
  for (const b of sale.rows) {
    const d = (b.description || '')
      .replace(' Especificaciones referenciales; precio y detalles exactos sujetos a confirmación. Contáctanos por WhatsApp para más información.', ' Precio a consultar: escríbenos por WhatsApp para recibir más información, fotos adicionales y agendar una visita.')
      .replace('aproximadamente 50 pies', '50 pies');
    const sd = (b.sale_description || '')
      .replace('Precio y especificaciones exactas sujetas a confirmación — consultar por WhatsApp.', 'Precio a consultar. Escríbenos por WhatsApp para más información y agendar una visita.');
    await pool.query('UPDATE boats SET description = $1, sale_description = $2 WHERE id = $3', [d, sd, b.id]);
  }
}
// Elimina las embarcaciones desactivadas pedidas por la dueña. Solo actúa si son exactamente 2 (por seguridad)
// y sin reservas activas; si no, no borra nada y deja el aviso en el registro.
// Segunda pasada: en producción había 10 desactivadas porque las de venta también figuran como no disponibles;
// se eliminan solo las EN RENTA desactivadas, y únicamente si son exactamente 2.
// Andrea del Mar con precios por día y combo único; los domingos el combo no incluye jetski; La Romana: horario estándar 10:30 AM – 5:30 PM.
async function migrateAndreaAndRomana() {
  const andrea = await pool.query("SELECT id, pricing_scheme, description FROM boats WHERE slug = 'andrea-del-mar'");
  for (const b of andrea.rows) {
    const scheme = JSON.parse(b.pricing_scheme);
    scheme.prices = { weekday: 900, weekday_birthday: 1500, weekend: 1000, weekend_birthday: 1500 };
    const desc = 'Renta de Andrea del Mar en Boca Chica, con capacidad para 30 personas. El servicio normal incluye agua, hielo, gasolina y tripulación. El precio varía según el día de la semana. Con el combo de cumpleaños se agrega 1 hora de jetski, decoración, bizcocho, parrillada, cocinero y refresco.';
    await pool.query('UPDATE boats SET pricing_scheme = $1, price_per_day = 900, description = $2 WHERE id = $3', [JSON.stringify(scheme), desc, b.id]);
  }
  // Los domingos el combo no incluye la hora de jetski (en ninguna embarcación)
  const dayBased = await pool.query("SELECT id, description FROM boats WHERE pricing_scheme LIKE '%day_based%'");
  for (const b of dayBased.rows) {
    const d = (b.description || '');
    if (d.includes('Los domingos el combo')) continue;
    const nd = d.replace('cocinero y refresco.', 'cocinero y refresco. Los domingos el combo no incluye el jetski.');
    await pool.query('UPDATE boats SET description = $1 WHERE id = $2', [nd, b.id]);
  }
  // La Romana: un solo horario estándar, de 10:30 AM a 5:30 PM (7 horas)
  const romana = await pool.query("SELECT id, price_per_day FROM boats WHERE location = 'La Romana' AND COALESCE(for_sale, false) = false");
  for (const b of romana.rows) {
    const scheme = { type: 'hourly', packages: [{ hours: 7, price: Number(b.price_per_day) }], time_slots: ['10:30 AM – 5:30 PM'] };
    await pool.query('UPDATE boats SET pricing_scheme = $1 WHERE id = $2', [JSON.stringify(scheme), b.id]);
  }
}
// Coral de Hielo (Boca Chica, 30 personas): el servicio normal ya incluye 1 hora de jetski ($800);
// combo completo con decoración, bizcocho y BBQ en vivo ($1,000 entre semana, $1,200 fin de semana).
async function addCoralDeHielo() {
  const exists = await pool.query("SELECT 1 FROM boats WHERE slug = 'coral-de-hielo'");
  if (exists.rowCount) return;
  const dir = '/assets/img/RENTAS/CORAL DE HIELO/';
  const images = ['portada.jpg', 'portada.mp4', 'foto-1.jpeg', 'foto-2.jpeg', 'foto-3.jpeg', 'foto-4.jpeg', 'foto-5.jpeg', 'foto-6.jpeg', 'foto-7.jpeg', 'foto-8.jpeg'].map(f => dir + f);
  const included = ['1 hora de jetski', 'Agua', 'Hielo', 'Gasolina', 'Tripulación'];
  const scheme = {
    type: 'day_based',
    prices: { weekday: 800, weekday_birthday: 1000, weekend: 800, weekend_birthday: 1200 },
    birthday_combo: ['Decoración', 'Bizcocho', 'BBQ en vivo'],
    included,
  };
  const description = 'Renta de Coral de Hielo en Boca Chica, con capacidad para 30 personas. Yate con salón interior, camarotes y baños. El servicio normal incluye 1 hora de jetski, agua, hielo, gasolina y tripulación. Con el combo completo se agrega decoración, bizcocho y BBQ en vivo; el precio del combo varía según el día de la semana. También puedes rentarlo con BBQ en vivo y 1 hora de jetski por $1,000 USD: escríbenos por WhatsApp para coordinarlo.';
  await pool.query(
    `INSERT INTO boats (name, slug, description, short_description, location, capacity, price_per_day, images, features, amenities, rules, available, featured, pricing_scheme)
     VALUES ($1,$2,$3,$4,'Boca Chica',30,800,$5,'[]',$6,$7,true,true,$8)`,
    ['Coral de Hielo', 'coral-de-hielo', description, 'Yate Coral de Hielo en Boca Chica para hasta 30 personas.',
     JSON.stringify(images), JSON.stringify(included), JSON.stringify(['Máximo 30 personas']), JSON.stringify(scheme)]
  );
}
// Take it Easy (La Romana, 30 personas): $3,595, 10:00 AM a 5:00 PM, incluye entrada a Casa de Campo; parrillada opcional +$100.
async function addTakeItEasy() {
  const exists = await pool.query("SELECT 1 FROM boats WHERE slug = 'take-it-easy'");
  if (exists.rowCount) return;
  const b = {"name": "Take it Easy", "slug": "take-it-easy", "description": "Take it Easy es un yate privado con salida desde La Romana, para hasta 30 personas. La renta cubre de 10:00 AM a 5:00 PM e incluye la entrada a Casa de Campo. Si quieres parrillada, tiene un costo extra de $100 USD y debes llevar tu propia carne. Precio: $3,595 USD. Escríbenos por WhatsApp para coordinar tu fecha.", "short_description": "Yate Take it Easy para hasta 30 personas, con salida desde La Romana e ingreso a Casa de Campo incluido.", "location": "La Romana", "capacity": 30, "length_ft": null, "year": null, "brand": null, "price_per_day": 3595, "images": ["/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/portada.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/video.mp4", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-1.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-2.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-3.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-4.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-5.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-6.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-7.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-8.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-9.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-10.jpeg", "/assets/img/RENTAS/TAKE IT EASY - LA ROMANA/foto-11.jpeg"], "features": [], "amenities": ["Entrada a Casa de Campo"], "rules": ["Horario: 10:00 AM a 5:00 PM", "Máximo 30 personas", "Parrillada opcional: $100 USD extra; el cliente debe llevar su carne"], "available": true, "featured": false, "for_sale": false, "sale_price": null, "sale_description": null, "pricing_scheme": {"type": "hourly", "packages": [{"hours": 7, "price": 3595}], "time_slots": ["10:00 AM – 5:00 PM"]}};
  await pool.query(
    `INSERT INTO boats (name, slug, description, short_description, location, capacity, price_per_day, images, features, amenities, rules, available, featured, pricing_scheme)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'[]',$9,$10,true,false,$11)`,
    [b.name, b.slug, b.description, b.short_description, b.location, b.capacity, b.price_per_day,
     JSON.stringify(b.images), JSON.stringify(b.amenities), JSON.stringify(b.rules), JSON.stringify(b.pricing_scheme)]
  );
}
// No Worries (La Romana, 22 personas): $3,000, mismas condiciones que Take it Easy.
async function addNoWorries() {
  const exists = await pool.query("SELECT 1 FROM boats WHERE slug = 'no-worries'");
  if (exists.rowCount) return;
  const b = {"name": "No Worries", "slug": "no-worries", "description": "No Worries es un yate privado con salida desde La Romana, para hasta 22 personas. La renta cubre de 10:00 AM a 5:00 PM e incluye la entrada a Casa de Campo. Si quieres parrillada, tiene un costo extra de $100 USD y debes llevar tu propia carne. Precio: $3,000 USD. Escríbenos por WhatsApp para coordinar tu fecha.", "short_description": "Yate No Worries para hasta 22 personas, con salida desde La Romana e ingreso a Casa de Campo incluido.", "location": "La Romana", "capacity": 22, "length_ft": null, "year": null, "brand": null, "price_per_day": 3000, "images": ["/assets/img/RENTAS/NO WORRIES - LA ROMANA/portada.jpg", "/assets/img/RENTAS/NO WORRIES - LA ROMANA/foto-1.jpg", "/assets/img/RENTAS/NO WORRIES - LA ROMANA/foto-2.jpg", "/assets/img/RENTAS/NO WORRIES - LA ROMANA/foto-3.jpg", "/assets/img/RENTAS/NO WORRIES - LA ROMANA/foto-4.jpg", "/assets/img/RENTAS/NO WORRIES - LA ROMANA/foto-5.jpg", "/assets/img/RENTAS/NO WORRIES - LA ROMANA/foto-6.jpg"], "features": [], "amenities": ["Entrada a Casa de Campo"], "rules": ["Horario: 10:00 AM a 5:00 PM", "Máximo 22 personas", "Parrillada opcional: $100 USD extra; el cliente debe llevar su carne"], "available": true, "featured": false, "for_sale": false, "sale_price": null, "sale_description": null, "pricing_scheme": {"type": "hourly", "packages": [{"hours": 7, "price": 3000}], "time_slots": ["10:00 AM – 5:00 PM"]}};
  await pool.query(
    `INSERT INTO boats (name, slug, description, short_description, location, capacity, price_per_day, images, features, amenities, rules, available, featured, pricing_scheme)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'[]',$9,$10,true,false,$11)`,
    [b.name, b.slug, b.description, b.short_description, b.location, b.capacity, b.price_per_day,
     JSON.stringify(b.images), JSON.stringify(b.amenities), JSON.stringify(b.rules), JSON.stringify(b.pricing_scheme)]
  );
}
// Destacados de la home (pedido del dueño, 2026-12-10): salen Refugio Marino y Lupita; entran Take it Easy y No Worries.
// La home los ordena por precio de mayor a menor, así que Take it Easy ($3,595) queda primero y No Worries ($3,000) segundo.
async function migrateFeaturedDec2026() {
  await pool.query("UPDATE boats SET featured = false WHERE slug IN ('refugio-marino','lupita')");
  await pool.query("UPDATE boats SET featured = true WHERE slug IN ('take-it-easy','no-worries')");
}
// Orden de los destacados de la home (pedido del dueño, 2026-12-10): columna featured_rank, menor = primero.
// Azimut Nona pasa a ser destacada. Las que no tienen posición van al final, por precio.
async function migrateFeaturedOrder() {
  const rank = {"take-it-easy": 1, "no-worries": 2, "perla-negra": 3, "la-santa": 4, "elite": 5, "azimut-nona": 6, "andrea-del-mar": 7, "coral-de-hielo": 8};
  await pool.query("UPDATE boats SET featured = true WHERE slug = 'azimut-nona'");
  await pool.query('UPDATE boats SET featured_rank = NULL');
  for (const [slug, n] of Object.entries(rank)) await pool.query('UPDATE boats SET featured_rank = $1 WHERE slug = $2', [n, slug]);
}
// Pollo & Trini (Boca Chica, 25 personas), tabla del dueño 2026-12-11: turnos 10am–4pm y 4pm–10pm.
// L–V $650, con combo de cumpleaños $1,000; sáb/dom (cualquier turno) $750, con combo $1,200.
// Siempre incluye 1 hora de jetski (con o sin combo), menos los domingos: ese día ninguna embarcación incluye jetski.
async function addPolloYTrini() {
  const exists = await pool.query("SELECT 1 FROM boats WHERE slug = 'pollo-y-trini'");
  if (exists.rowCount) return;
  const b = {"name": "Pollo & Trini", "slug": "pollo-y-trini", "description": "Renta de Pollo & Trini en Boca Chica, con capacidad para 25 personas. Yate con flybridge y salón interior. Horarios: de 10:00 AM a 4:00 PM o de 4:00 PM a 10:00 PM. El servicio normal incluye 1 hora de jetski, agua, hielo, gasolina y tripulación. El precio varía según el día de la semana. Con el combo de cumpleaños se agrega decoración, bizcocho, parrillada, cocinero y refresco. Los domingos no se incluye el jetski.", "short_description": "Yate Pollo & Trini en Boca Chica para hasta 25 personas.", "location": "Boca Chica", "capacity": 25, "length_ft": null, "year": null, "brand": null, "price_per_day": 650, "images": ["/assets/img/RENTAS/POLLO Y TRINI/video.mp4", "/assets/img/RENTAS/POLLO Y TRINI/portada.jpg", "/assets/img/RENTAS/POLLO Y TRINI/foto-1.jpg", "/assets/img/RENTAS/POLLO Y TRINI/foto-2.jpg", "/assets/img/RENTAS/POLLO Y TRINI/foto-3.jpg"], "features": [], "amenities": ["1 hora de jetski", "Agua", "Hielo", "Gasolina", "Tripulación"], "rules": ["Máximo 25 personas", "Horarios: 10:00 AM – 4:00 PM o 4:00 PM – 10:00 PM"], "available": true, "featured": false, "for_sale": false, "sale_price": null, "sale_description": null, "pricing_scheme": {"type": "day_based", "time_slots": ["10am-4pm", "4pm-10pm"], "weekend_all_day": true, "prices": {"weekday": 650, "weekday_birthday": 1000, "weekend": 750, "weekend_birthday": 1200}, "birthday_combo": ["Decoración", "Bizcocho", "Parrillada", "Cocinero", "Refresco"], "included": ["1 hora de jetski", "Agua", "Hielo", "Gasolina", "Tripulación"]}};
  await pool.query(
    `INSERT INTO boats (name, slug, description, short_description, location, capacity, price_per_day, images, features, amenities, rules, available, featured, pricing_scheme)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'[]',$9,$10,true,false,$11)`,
    [b.name, b.slug, b.description, b.short_description, b.location, b.capacity, b.price_per_day,
     JSON.stringify(b.images), JSON.stringify(b.amenities), JSON.stringify(b.rules), JSON.stringify(b.pricing_scheme)]
  );
}
// Los domingos ninguna embarcación incluye jetski (ni en el servicio normal ni en el combo), pedido del dueño 2026-12-11.
// Coral de Hielo es la única que lo trae en el servicio normal y su texto no lo aclaraba.
async function migrateSundayNoJetski() {
  const { rows } = await pool.query("SELECT id, description FROM boats WHERE slug = 'coral-de-hielo'");
  for (const b of rows) {
    const d = b.description || '';
    if (/domingo/i.test(d)) continue;
    await pool.query('UPDATE boats SET description = $1 WHERE id = $2', [d.trim() + ' Los domingos no se incluye el jetski.', b.id]);
  }
}
// Pollo & Trini: el video completo pasa a ser la portada (vista previa sin audio en el catálogo, con audio al abrirlo).
async function migratePolloYTriniVideo() {
  await pool.query('UPDATE boats SET images = $1 WHERE slug = $2', [JSON.stringify(["/assets/img/RENTAS/POLLO Y TRINI/video.mp4", "/assets/img/RENTAS/POLLO Y TRINI/portada.jpg", "/assets/img/RENTAS/POLLO Y TRINI/foto-1.jpg", "/assets/img/RENTAS/POLLO Y TRINI/foto-2.jpg", "/assets/img/RENTAS/POLLO Y TRINI/foto-3.jpg"]), 'pollo-y-trini']);
}
async function migrateCatamaran36() {
  const { rows } = await pool.query("SELECT id, pricing_scheme FROM boats WHERE slug = 'catamaran-36' OR name ILIKE '%Catamar_n 36%'");
  for (const b of rows) {
    const scheme = b.pricing_scheme ? JSON.parse(b.pricing_scheme) : {};
    scheme.type = 'hourly';
    scheme.packages = [{ hours: 4, price: 1950 }];
    const amenities = [
      'Catamarán y gasolina',
      'Capitán y marino',
      'Transporte privado de ida y vuelta desde tu hotel o villa',
      'Equipo de snorkel',
      'Hielo, agua y refrescos',
    ];
    const description = 'Catamarán 36 con salida desde Cap Cana, para hasta 18 personas. Recorrido de 4 horas que incluye catamarán y gasolina, capitán y marino, transporte privado de ida y vuelta desde tu hotel o villa, equipo de snorkel, hielo, agua y refrescos. Visita las piscinas naturales de Punta Cana y la zona de snorkel. Puedes traer tu propia bebida al catamarán.';
    await pool.query(
      'UPDATE boats SET pricing_scheme = $1, price_per_day = 1950, capacity = 18, amenities = $2, description = $3, short_description = $4, rules = $5 WHERE id = $6',
      [JSON.stringify(scheme), JSON.stringify(amenities), description,
       'Catamarán 36 desde Cap Cana: 4 horas, snorkel y piscinas naturales. Hasta 18 personas.',
       JSON.stringify(['Duración: 4 horas', 'Máximo 18 personas', 'Puedes traer tu propia bebida al catamarán']), b.id]
    );
  }
}

async function init() {
  if (READONLY) { console.log('  Modo solo lectura (DB_READONLY=1): sin migraciones ni datos base.'); return; }
  await createTables();
  await seedData();
  // Las cuentas que ya existían se consideran verificadas (solo las nuevas deben confirmar su correo)
  await runDataMigrationOnce('2026-11-21-email-verified-existing', async () => {
    await pool.query('UPDATE users SET email_verified = true');
  });
  await runDataMigrationOnce('2026-09-28-boca-chica-pricing', migrateBocaChicaPricing);
  await runDataMigrationOnce('2026-09-28-boat-cover-photos', migrateBoatCoverPhotos);
  await runDataMigrationOnce('2026-10-12-perla-negra-cover-rename', migratePerlaNegraCoverRename);
  await runDataMigrationOnce('2026-10-12-day-based-pricing', migrateDayBasedPricing);
  await runDataMigrationOnce('2026-10-12-day-based-copy', migrateDayBasedCopy);
  await runDataMigrationOnce('2026-10-12-day-based-included', migrateDayBasedIncluded);
  await runDataMigrationOnce('2026-10-13-rename-yate-1', migrateRenameYate1);
  await runDataMigrationOnce('2026-10-13-rename-yate-3', migrateRenameYate3);
  await runDataMigrationOnce('2026-10-13-azimut-nona-price', migrateAzimutNonaPrice);
  await runDataMigrationOnce('2026-10-13-remove-broken-image-paths', migrateRemoveBrokenImagePaths);
  await runDataMigrationOnce('2026-10-13-feature-boca-chica', migrateFeatureBocaChica);
  await runDataMigrationOnce('2026-10-13-perla-negra-prices', migratePerlaNegraPrices);
  await runDataMigrationOnce('2026-10-13-perla-negra-photo-order', migratePerlaNegraPhotoOrder);
  await runDataMigrationOnce('2026-10-13-andrea-del-mar-combo', migrateAndreaDelMarCombo);
  await runDataMigrationOnce('2026-10-13-outside-boca-chica-details', migrateOutsideBocaChicaDetails);
  await runDataMigrationOnce('2026-10-13-catamaran-36', migrateCatamaran36);
  await runDataMigrationOnce('2026-10-13-catamaran-tobogan', migrateCatamaranTobogan);
  await runDataMigrationOnce('2026-10-14-birthday-combo-cook', migrateBirthdayComboCook);
  await runDataMigrationOnce('2026-10-14-cook-only-in-combo', migrateCookOnlyInCombo);
  await runDataMigrationOnce('2026-10-14-combo-no-water-ice', migrateComboWithoutWaterIce);
  await runDataMigrationOnce('2026-10-15-launch-descriptions', migrateLaunchDescriptions);
  await runDataMigrationOnce('2026-10-16-andrea-romana', migrateAndreaAndRomana);
  await runDataMigrationOnce('2026-11-10-coral-de-hielo', addCoralDeHielo);
  await runDataMigrationOnce('2026-12-10-take-it-easy', addTakeItEasy);
  await runDataMigrationOnce('2026-12-10-no-worries', addNoWorries);
  await runDataMigrationOnce('2026-12-10-featured', migrateFeaturedDec2026);
  await runDataMigrationOnce('2026-12-10-featured-order', migrateFeaturedOrder);
  await runDataMigrationOnce('2026-12-11-pollo-y-trini', addPolloYTrini);
  await runDataMigrationOnce('2026-12-11-sunday-no-jetski', migrateSundayNoJetski);
  await runDataMigrationOnce('2026-12-12-pollo-y-trini-video', migratePolloYTriniVideo);
  console.log('  Base de datos PostgreSQL lista.');
  return db;
}

function getDB() { return db; }

module.exports = { init, getDB, pool };
