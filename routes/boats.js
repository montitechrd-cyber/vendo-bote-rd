const express = require('express');
const { getDB } = require('../database');
const { adminRequired } = require('../middleware/auth');
const { audit } = require('../utils/audit');

const { SLOT_HOLDING_PAYMENT_STATUSES, HOLD_MINUTES } = require('../utils/card-holds');

const router = express.Router();

function parseBoat(boat) {
  if (!boat) return null;
  return {
    ...boat,
    images:   JSON.parse(boat.images   || '[]'),
    features: JSON.parse(boat.features || '[]'),
    amenities:JSON.parse(boat.amenities|| '[]'),
    rules:    JSON.parse(boat.rules    || '[]'),
    available: Boolean(boat.available),
    featured:  Boolean(boat.featured),
    pricing_scheme: boat.pricing_scheme ? JSON.parse(boat.pricing_scheme) : null,
  };
}

router.get('/', async (req, res) => {
  try {
    const db = getDB();
    const { location, capacity, min_price, max_price, search } = req.query;
    let sql = 'SELECT * FROM boats WHERE available = true';
    const params = [];
    let i = 1;

    if (location)   { sql += ` AND location = $${i++}`;                                        params.push(location); }
    if (capacity)   { sql += ` AND capacity >= $${i++}`;                                       params.push(parseInt(capacity)); }
    if (min_price)  { sql += ` AND price_per_day >= $${i++}`;                                  params.push(parseFloat(min_price)); }
    if (max_price)  { sql += ` AND price_per_day <= $${i++}`;                                  params.push(parseFloat(max_price)); }
    if (search)     { sql += ` AND (name ILIKE $${i} OR description ILIKE $${i} OR brand ILIKE $${i})`; params.push(`%${search}%`); i++; }

    sql += ' ORDER BY featured DESC, created_at DESC';
    const boats = await db.query(sql, params);
    res.json(boats.map(parseBoat));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error al obtener embarcaciones' });
  }
});

router.get('/featured', async (req, res) => {
  try {
    const db = getDB();
    const boats = await db.query("SELECT * FROM boats WHERE (featured = true OR location = 'Boca Chica') AND available = true ORDER BY (location = 'Boca Chica') DESC, price_per_day DESC LIMIT 12");
    res.json(boats.map(parseBoat));
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.get('/locations', async (req, res) => {
  try {
    const db = getDB();
    const locs = await db.query('SELECT DISTINCT location, COUNT(*) as count FROM boats WHERE available = true GROUP BY location');
    res.json(locs);
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.get('/for-sale', async (req, res) => {
  try {
    const db = getDB();
    const boats = await db.query('SELECT * FROM boats WHERE for_sale = true ORDER BY sale_price ASC');
    res.json(boats.map(b => ({ ...parseBoat(b), for_sale: true })));
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.get('/admin/all', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const boats = await db.query('SELECT * FROM boats ORDER BY created_at DESC');
    res.json(boats.map(parseBoat));
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.post('/', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const { name, slug, description, short_description, location, capacity, length_ft, year, brand, price_per_day, images, features, amenities, rules, available, featured, for_sale, sale_price, sale_description, pricing_scheme } = req.body;
    if (!name || !slug || !location || !capacity || !price_per_day) return res.status(400).json({ error: 'Campos requeridos faltantes' });

    const result = await db.run(
      `INSERT INTO boats (name,slug,description,short_description,location,capacity,length_ft,year,brand,price_per_day,images,features,amenities,rules,available,featured,for_sale,sale_price,sale_description,pricing_scheme)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
      [name, slug, description, short_description, location, capacity, length_ft || null, year || null, brand,
       price_per_day, JSON.stringify(images||[]), JSON.stringify(features||[]), JSON.stringify(amenities||[]),
       JSON.stringify(rules||[]), available ?? true, featured ?? false, !!for_sale, sale_price || null, sale_description || null,
       pricing_scheme ? (typeof pricing_scheme === 'string' ? pricing_scheme : JSON.stringify(pricing_scheme)) : null]
    );
    await audit(db, req, 'boat.create', 'boat', result.lastInsertRowid, slug);
    res.json({ id: result.lastInsertRowid });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error al crear embarcación' });
  }
});

router.put('/:id', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const { name, description, short_description, location, capacity, length_ft, year, brand, price_per_day, images, features, amenities, rules, available, featured, for_sale, sale_price, sale_description, pricing_scheme } = req.body;
    if (!name || !location || !capacity || !price_per_day) return res.status(400).json({ error: 'Campos requeridos faltantes' });
    await db.run(
      `UPDATE boats SET name=$1,description=$2,short_description=$3,location=$4,capacity=$5,length_ft=$6,year=$7,
       brand=$8,price_per_day=$9,images=$10,features=$11,amenities=$12,rules=$13,available=$14,featured=$15,
       for_sale=COALESCE($17,for_sale),sale_price=COALESCE($18,sale_price),sale_description=COALESCE($19,sale_description),pricing_scheme=COALESCE($20,pricing_scheme) WHERE id=$16`,
      [name, description, short_description, location, capacity, length_ft||null, year||null, brand, price_per_day,
       JSON.stringify(images||[]), JSON.stringify(features||[]), JSON.stringify(amenities||[]),
       JSON.stringify(rules||[]), available ?? true, featured ?? false, req.params.id,
       for_sale === undefined ? null : !!for_sale, sale_price || null, sale_description || null,
       pricing_scheme ? (typeof pricing_scheme === 'string' ? pricing_scheme : JSON.stringify(pricing_scheme)) : null]
    );
    await audit(db, req, 'boat.update', 'boat', req.params.id);
    res.json({ success: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error al actualizar embarcación' });
  }
});

router.delete('/:id', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    await db.run('UPDATE boats SET available = false WHERE id = $1', [req.params.id]);
    await audit(db, req, 'boat.deactivate', 'boat', req.params.id);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

// Eliminación completa. Si la embarcación tiene reservas activas o con historial (pendientes, confirmadas) no se elimina:
// hay que desactivarla para no perder esas reservas. Las reservas canceladas sí se borran junto con ella.
router.delete('/:id/permanent', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    if (req.body && req.body.confirmed !== true) return res.status(400).json({ error: 'Falta la confirmación' });
    const boat = await db.queryOne('SELECT id, name FROM boats WHERE id = $1', [req.params.id]);
    if (!boat) return res.status(404).json({ error: 'Embarcación no encontrada' });
    const live = await db.queryOne("SELECT COUNT(*)::int AS n FROM bookings WHERE boat_id = $1 AND status != 'cancelled'", [boat.id]);
    if (live.n > 0) return res.status(409).json({ error: 'Esta embarcación tiene ' + live.n + ' reserva(s) pendientes o confirmadas. Recházalas o cancélalas primero, o usa Desactivar para conservar el historial.' });
    // El registro de cobros con tarjeta con dinero de por medio no se borra (trazabilidad): usa Desactivar.
    const evidence = await db.queryOne("SELECT COUNT(*)::int AS n FROM card_payments WHERE booking_id IN (SELECT id FROM bookings WHERE boat_id = $1) AND status IN ('approved','needs_review','expired_unconfirmed') AND is_test IS NOT TRUE", [boat.id]);
    if (evidence.n > 0) return res.status(409).json({ error: 'Esta embarcación tiene pagos con tarjeta que deben conservarse como registro. Usa Desactivar para conservar el historial.' });
    await db.run('DELETE FROM card_payments WHERE booking_id IN (SELECT id FROM bookings WHERE boat_id = $1)', [boat.id]);
    await db.run('DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE boat_id = $1)', [boat.id]);
    await db.run('DELETE FROM reviews WHERE boat_id = $1', [boat.id]);
    await db.run('DELETE FROM bookings WHERE boat_id = $1', [boat.id]);
    await db.run('DELETE FROM boats WHERE id = $1', [boat.id]);
    await audit(db, req, 'boat.delete', 'boat', boat.id, boat.name);
    res.json({ success: true, message: 'Embarcación eliminada' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo eliminar la embarcación' });
  }
});

router.get('/:slug', async (req, res) => {
  try {
    const db = getDB();
    const boat = await db.queryOne('SELECT * FROM boats WHERE slug = $1', [req.params.slug]);
    if (!boat) return res.status(404).json({ error: 'Embarcación no encontrada' });

    res.json(parseBoat(boat));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

// ?year=2026&month=3 -> { from: '2026-03-01', to: '2026-04-01' }; null si no son un año y un mes válidos
function monthRange(year, month) {
  const y = /^\d{4}$/.test(String(year)) ? Number(year) : NaN;
  const m = /^\d{1,2}$/.test(String(month)) ? Number(month) : NaN;
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12)) return null;
  const pad = (n) => String(n).padStart(2, '0');
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  return { from: `${y}-${pad(m)}-01`, to: `${ny}-${pad(nm)}-01` };
}

router.get('/:id/availability', async (req, res) => {
  try {
    const db = getDB();
    // Sin escritura en el GET público (B5): la expiración la hace un job; aquí las card_pending vencidas no cuentan.
    const idNum = parseInt(req.params.id);
    const boat = !isNaN(idNum)
      ? await db.queryOne('SELECT id FROM boats WHERE id = $1', [idNum])
      : await db.queryOne('SELECT id FROM boats WHERE slug = $1', [req.params.id]);
    if (!boat) return res.status(404).json({ error: 'No encontrado' });

    const { year, month } = req.query;
    let sql = `SELECT start_date, schedule FROM bookings WHERE boat_id = $1 AND status IN ('confirmed','pending') AND payment_status = ANY($2) AND (payment_status <> 'card_pending' OR created_at > NOW() - INTERVAL '${HOLD_MINUTES} minutes')`;
    const params = [boat.id, SLOT_HOLDING_PAYMENT_STATUSES];

    const range = monthRange(year, month);
    if (range) {
      // Rango de texto (start_date es TEXT 'YYYY-MM-DD'): un dato malo en la tabla ya no puede romper el calendario con un cast a date
      sql += ` AND start_date >= $3 AND start_date < $4`;
      params.push(range.from, range.to);
    }
    sql += ' ORDER BY start_date ASC';

    const bookings = await db.query(sql, params);
    res.json(bookings);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

module.exports = router;
module.exports.monthRange = monthRange;
