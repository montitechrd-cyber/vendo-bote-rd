const express = require('express');
const multer = require('multer');
const path = require('path');
const { getDB } = require('../database');
const { authRequired, adminRequired, denyUnlessAdmin } = require('../middleware/auth');
const { audit } = require('../utils/audit');
const email = require('../utils/email');

const router = express.Router();

const storage = multer.memoryStorage();
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf' };

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024, fields: 30, parts: 40, fieldSize: 64 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg','.jpeg','.png','.pdf','.webp'];
    cb(null, allowed.includes(path.extname(file.originalname).toLowerCase()));
  }
});

const { isSlotClosed } = require('../utils/booking-time');
const { allValid } = require('../utils/filecheck');
const { computeQuote } = require('../utils/booking-quote');
const { generateRef } = require('../utils/booking-ref');
const { isRealDate } = require('../utils/dates');
const { withUserLock } = require('../utils/user-lock');
const { SLOT_HOLDING_PAYMENT_STATUSES, expireCardHolds, WAITING_SQL, MAX_WAITING, WAITING_MSG } = require('../utils/card-holds');
const { validSchedulesFor } = require('../utils/booking-quote');
const resched = require('../utils/reschedule');

const uploadReceipt = (req, res, next) => upload.single('receipt')(req, res, err => {
  if (err) return res.status(400).json({ error: 'El comprobante es demasiado grande (máx. 10MB) o no es válido.' });
  if (req.file && !allValid(req.file, path)) return res.status(400).json({ error: 'El comprobante debe ser una imagen (JPG, PNG, WEBP) o un PDF válido.' });
  next();
});

router.post('/', authRequired, uploadReceipt, async (req, res) => {
  try {
    const db = getDB();
    await expireCardHolds(db);
    if (!req.user.email_verified) {
      return res.status(403).json({ error: 'Confirma tu correo para poder reservar. Te enviamos un enlace al registrarte; puedes pedir otro desde tu panel.', code: 'email_unverified' });
    }
    // Tope de reservas esperando verificación: evita bloquear turnos con comprobantes falsos
    const waiting = await db.queryOne(WAITING_SQL, [req.user.id]); // aviso rápido; el control definitivo es atómico, más abajo
    if (waiting.n >= MAX_WAITING) {
      return res.status(429).json({ error: WAITING_MSG });
    }
    // Llega como multipart (comprobante + datos): los valores vienen como texto
    let { boat_id, start_date, schedule, guests, package_hours, extra_hours, meal_addons, birthday_combo } = req.body;
    if (typeof meal_addons === 'string') { try { meal_addons = JSON.parse(meal_addons); } catch { meal_addons = []; } }
    birthday_combo = birthday_combo === true || birthday_combo === 'true';
    if (!req.file) return res.status(400).json({ error: 'Adjunta el comprobante de pago para completar la reserva (JPG, PNG, WEBP o PDF).' });
    let { special_requests } = req.body;
    if (!boat_id || !start_date || !schedule) return res.status(400).json({ error: 'Datos de reserva incompletos' });
    if (!/^\d+$/.test(String(boat_id))) return res.status(400).json({ error: 'Embarcación inválida' });
    if (!isRealDate(start_date)) return res.status(400).json({ error: 'Fecha inválida' });
    if (special_requests != null) {
      special_requests = String(special_requests).slice(0, 500);
    }

    const boatRow = await db.queryOne('SELECT * FROM boats WHERE id = $1 AND available = true', [boat_id]);
    if (!boatRow) return res.status(404).json({ error: 'Embarcación no disponible' });
    const quote = computeQuote(boatRow, { start_date, schedule, guests, package_hours, extra_hours, meal_addons, birthday_combo });
    if (!quote.ok) return res.status(quote.status).json({ error: quote.error });
    const { total, additionals: selectedAdditionals, additionalsPrice: additionals_price, guests: guestsNum } = quote;

    const conflict = await db.queryOne(
      `SELECT id FROM bookings WHERE boat_id = $1 AND status IN ('confirmed','pending') AND payment_status = ANY($4) AND start_date = $2 AND schedule = $3`,
      [boat_id, start_date, schedule, SLOT_HOLDING_PAYMENT_STATUSES]
    );
    if (conflict) return res.status(409).json({ error: 'Ese turno ya está reservado' });

    const booking_meta = quote.meta;
    const ext = path.extname(req.file.originalname).toLowerCase();
    const receiptMime = MIME[ext] || 'application/octet-stream';
    const requester = await db.queryOne('SELECT name FROM users WHERE id = $1', [req.user.id]);

    // Tope de 3 + INSERT de la reserva y del comprobante en UNA transacción con candado por usuario:
    // 20 peticiones en paralelo ya no pasan todas el conteo antes de que alguna inserte. Si algo falla, todo se revierte.
    let created;
    try {
      created = await withUserLock(db, req.user.id, async (tx) => {
        const waitingNow = await tx.queryOne(WAITING_SQL, [req.user.id]);
        if (waitingNow.n >= MAX_WAITING) return { limit: true };
        const ref = await generateRef(tx);
        const name = `receipt_${ref}${ext}`;
        const result = await tx.run(
          `INSERT INTO bookings (booking_ref,user_id,boat_id,start_date,end_date,days,guests,total_price,additionals,additionals_price,special_requests,schedule,booking_meta,payment_status)
           VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,'submitted') RETURNING id`,
          [ref, req.user.id, boat_id, start_date, 1, guestsNum, total,
           JSON.stringify(selectedAdditionals), additionals_price, special_requests||null, schedule, booking_meta]
        );
        await tx.run(
          'INSERT INTO payments (booking_id,amount,account_holder,receipt_filename,receipt_data,receipt_mime) VALUES ($1,$2,$3,$4,$5,$6)',
          [result.lastInsertRowid, total, requester?.name || null, name, req.file.buffer, receiptMime]
        );
        return { id: result.lastInsertRowid, name };
      });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ese turno ya está reservado' });
      throw e;
    }
    if (created.limit) return res.status(429).json({ error: WAITING_MSG });
    const result = { lastInsertRowid: created.id };
    const finalReceiptName = created.name;

    const booking = await db.queryOne(
      `SELECT b.*, bt.name as boat_name, bt.location as boat_location FROM bookings b JOIN boats bt ON b.boat_id = bt.id WHERE b.id = $1`,
      [result.lastInsertRowid]
    );
    const user = await db.queryOne('SELECT name, email, phone FROM users WHERE id = $1', [req.user.id]);
    email.sendPaymentSubmittedAdmin(booking, user, { filename: finalReceiptName, content: req.file.buffer, contentType: receiptMime }, {}).catch(console.error);
    res.json(booking);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error al crear reserva' });
  }
});

router.get('/my', authRequired, async (req, res) => {
  try {
    const db = getDB();
    const bookings = await db.query(
      `SELECT b.*, bt.name as boat_name, bt.slug as boat_slug, bt.location as boat_location,
              bt.images as boat_images, bt.price_per_day, bt.pricing_scheme as boat_pricing_scheme,
              p.status as payment_verified_status, p.receipt_filename, p.reference_number
       FROM bookings b
       JOIN boats bt ON b.boat_id = bt.id
       LEFT JOIN payments p ON p.booking_id = b.id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC`,
      [req.user.id]
    );
    res.json(bookings.map(b => {
      const { boat_pricing_scheme, ...rest } = b;
      const state = resched.clientRescheduleState(b);
      // Datos para el modal de "Cambiar fecha": la decisión final siempre la toma el servidor al enviar
      const reschedule = state === 'eligible' ? {
        state, slots: validSchedulesFor({ pricing_scheme: boat_pricing_scheme }),
        min_date: b.start_date, max_date: resched.addDays(b.start_date, resched.CLIENT_WINDOW_DAYS),
        weekend_locked: resched.priceCategory({ pricing_scheme: boat_pricing_scheme }, b.start_date, b.schedule) === 'weekday',
        weekend_all_day: !!(boat_pricing_scheme && JSON.parse(boat_pricing_scheme).weekend_all_day),
      } : { state };
      return { ...rest, boat_images: JSON.parse(b.boat_images || '[]'), reschedule };
    }));
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.get('/admin/calendar-all', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const bookings = await db.query(
      `SELECT b.*, bt.name as boat_name, u.name as user_name, u.phone as user_phone
       FROM bookings b
       JOIN boats bt ON b.boat_id = bt.id
       JOIN users u ON b.user_id = u.id
       WHERE b.status != 'cancelled' AND b.payment_status IN ('submitted','verified')
       ORDER BY b.boat_id, b.start_date ASC`
    );
    res.json(bookings);
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.get('/admin/calendar/:boatId', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const bookings = await db.query(
      `SELECT b.*, u.name as user_name, u.email as user_email, u.phone as user_phone
       FROM bookings b JOIN users u ON b.user_id = u.id
       WHERE b.boat_id = $1 AND b.status != 'cancelled' AND b.payment_status IN ('submitted','verified')
       ORDER BY b.start_date ASC`,
      [req.params.boatId]
    );
    res.json(bookings);
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.get('/', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const { status, payment_status } = req.query;
    let sql = `SELECT b.*, bt.name as boat_name, bt.location as boat_location, bt.images as boat_images,
               u.name as user_name, u.last_name as user_last_name, u.email as user_email, u.phone as user_phone,
               p.status as pay_status, p.reference_number, p.receipt_filename, p.bank_name,
               (SELECT bool_or(cp.is_test) FROM card_payments cp WHERE cp.booking_id = b.id) AS card_is_test
               FROM bookings b
               JOIN boats bt ON b.boat_id = bt.id
               JOIN users u ON b.user_id = u.id
               LEFT JOIN payments p ON p.booking_id = b.id
               WHERE 1=1`;
    const params = [];
    let i = 1;
    if (status)         { sql += ` AND b.status = $${i++}`;          params.push(status); }
    if (payment_status) { sql += ` AND b.payment_status = $${i++}`;  params.push(payment_status); }
    sql += ' ORDER BY b.created_at DESC';
    res.json(await db.query(sql, params));
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.get('/:id', authRequired, async (req, res) => {
  try {
    const db = getDB();
    const booking = await db.queryOne(
      `SELECT b.*, bt.name as boat_name, bt.slug as boat_slug, bt.location as boat_location,
              bt.images as boat_images, bt.brand, bt.length_ft, bt.capacity,
              u.name as user_name, u.email as user_email, u.phone as user_phone,
              p.status as pay_status, p.bank_name, p.account_holder, p.reference_number,
              p.receipt_filename, p.rejection_reason
       FROM bookings b
       JOIN boats bt ON b.boat_id = bt.id
       JOIN users u ON b.user_id = u.id
       LEFT JOIN payments p ON p.booking_id = b.id
       WHERE b.id = $1`,
      [req.params.id]
    );
    if (!booking) return res.status(404).json({ error: 'Reserva no encontrada' });
    if (booking.user_id !== req.user.id && denyUnlessAdmin(req, res)) return;
    res.json({ ...booking, boat_images: JSON.parse(booking.boat_images || '[]') });
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

// Comprobante de pago: puede contener datos bancarios del cliente, así que nunca se
// sirve como archivo estático público — solo el dueño de la reserva o un admin pueden verlo.
router.get('/:id/receipt', authRequired, async (req, res) => {
  try {
    const db = getDB();
    const booking = await db.queryOne('SELECT user_id FROM bookings WHERE id = $1', [req.params.id]);
    if (!booking) return res.status(404).json({ error: 'Reserva no encontrada' });
    if (booking.user_id !== req.user.id && denyUnlessAdmin(req, res)) return;

    const payment = await db.queryOne('SELECT receipt_filename, receipt_data, receipt_mime FROM payments WHERE booking_id = $1', [req.params.id]);
    if (!payment?.receipt_data) return res.status(404).json({ error: 'Sin comprobante' });

    if (booking.user_id !== req.user.id) await audit(db, req, 'receipt.view', 'booking', req.params.id);
    res.set('Content-Type', payment.receipt_mime || 'application/octet-stream');
    res.set('Content-Disposition', `inline; filename="${payment.receipt_filename}"`);
    res.send(payment.receipt_data);
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

router.post('/:id/payment', authRequired, uploadReceipt, async (req, res) => {
  try {
    const db = getDB();
    const booking = await db.queryOne('SELECT * FROM bookings WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    if (!booking) return res.status(404).json({ error: 'Reserva no encontrada' });
    if (booking.status === 'cancelled') return res.status(400).json({ error: 'Esta reserva fue cancelada o rechazada. Haz una nueva reserva.' });
    if (!['pending', 'rejected'].includes(booking.payment_status)) return res.status(400).json({ error: 'Pago ya procesado' });

    // El turno solo se ocupa al enviar el comprobante: si otra persona ya lo envió primero, este turno ya no está libre.
    const taken = await db.queryOne(
      `SELECT id FROM bookings WHERE boat_id = $1 AND start_date = $2 AND schedule = $3 AND id != $4 AND status IN ('confirmed','pending') AND payment_status IN ('submitted','verified')`,
      [booking.boat_id, booking.start_date, booking.schedule, booking.id]
    );
    if (taken) return res.status(409).json({ error: 'Ese turno acaba de ser reservado por otra persona. Elige otra fecha u horario.' });

    if (!req.file) return res.status(400).json({ error: 'Adjunta la foto o captura del comprobante de pago' });

    // El cliente ya no digita estos datos: el titular se toma de su cuenta;
    // el banco de origen y el número de referencia se verifican directo en la foto.
    const requester = await db.queryOne('SELECT name FROM users WHERE id = $1', [req.user.id]);
    const bank_name = req.body.bank_name ? String(req.body.bank_name).slice(0, 100) : null;
    const account_holder = String(req.body.account_holder || requester?.name || '').slice(0, 100) || null;
    const reference_number = req.body.reference_number || null;

    const ext = path.extname(req.file.originalname).toLowerCase();
    const receiptName = `receipt_${booking.booking_ref}${ext}`;
    const receiptMime = MIME[ext] || 'application/octet-stream';

    try {
      await db.run('UPDATE bookings SET payment_status = $1 WHERE id = $2', ['submitted', booking.id]);
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ese turno acaba de ser reservado por otra persona. Elige otra fecha u horario.' });
      throw e;
    }

    const existing = await db.queryOne('SELECT id FROM payments WHERE booking_id = $1', [booking.id]);
    if (existing) {
      await db.run(
        `UPDATE payments SET bank_name=$1, account_holder=$2, reference_number=$3, receipt_filename=$4, receipt_data=$5, receipt_mime=$6, status='pending', rejection_reason=NULL, submitted_at=NOW() WHERE booking_id=$7`,
        [bank_name, account_holder, reference_number, receiptName, req.file.buffer, receiptMime, booking.id]
      );
    } else {
      await db.run(
        'INSERT INTO payments (booking_id,amount,bank_name,account_holder,reference_number,receipt_filename,receipt_data,receipt_mime) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [booking.id, booking.total_price, bank_name, account_holder, reference_number, receiptName, req.file.buffer, receiptMime]
      );
    }

    const user = await db.queryOne('SELECT name, email, phone FROM users WHERE id = $1', [req.user.id]);
    const fullBooking = await db.queryOne(
      `SELECT b.*, bt.name as boat_name, bt.location as boat_location FROM bookings b JOIN boats bt ON b.boat_id = bt.id WHERE b.id = $1`,
      [booking.id]
    );
    email.sendPaymentSubmittedAdmin(fullBooking, user, { filename: receiptName, content: req.file.buffer, contentType: receiptMime }, { reference_number, bank_name }).catch(console.error);
    res.json({ success: true, message: 'Comprobante enviado. El host verificará tu pago en breve.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error al procesar pago' });
  }
});

router.post('/:id/cancel', authRequired, async (req, res) => {
  try {
    const db = getDB();
    const booking = await db.queryOne('SELECT * FROM bookings WHERE id = $1', [req.params.id]);
    if (!booking) return res.status(404).json({ error: 'Reserva no encontrada' });
    const byAdmin = booking.user_id !== req.user.id;
    if (byAdmin && denyUnlessAdmin(req, res)) return;
    if (booking.status === 'cancelled') return res.status(400).json({ error: 'Ya cancelada' });
    // Con comprobante enviado o pago verificado ya hay dinero de por medio: el cliente debe contactar al equipo; la admin sí puede cancelar.
    if (!byAdmin && ['submitted', 'verified'].includes(booking.payment_status)) {
      return res.status(400).json({ error: 'Ya enviaste tu comprobante de pago. Para cancelar o cambiar la reserva, contacta al equipo.' });
    }
    await db.run('UPDATE bookings SET status = $1 WHERE id = $2', ['cancelled', booking.id]);
    if (byAdmin) await audit(db, req, 'booking.cancel', 'booking', booking.id, 'ref ' + booking.booking_ref);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: 'Error del servidor' });
  }
});

// Cambio de fecha: lo comparten el cliente (POST) y el admin (PATCH). El pago y el precio no se tocan.
async function applyReschedule(req, res, { admin }) {
  const db = getDB();
  if (!/^\d+$/.test(String(req.params.id))) return res.status(404).json({ error: 'Reserva no encontrada' });
  await expireCardHolds(db);
  const booking = admin
    ? await db.queryOne('SELECT * FROM bookings WHERE id = $1', [req.params.id])
    : await db.queryOne('SELECT * FROM bookings WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
  if (!booking) return res.status(404).json({ error: 'Reserva no encontrada' });
  const boat = await db.queryOne('SELECT * FROM boats WHERE id = $1', [booking.boat_id]);
  const { start_date, schedule } = req.body || {};
  const reason = admin ? (req.body || {}).reason : null;
  if (typeof start_date !== 'string' || typeof schedule !== 'string') return res.status(400).json({ error: 'Indica la nueva fecha y el turno', code: 'bad_request' });
  const check = admin
    ? resched.checkAdminReschedule(booking, boat, start_date, schedule, reason)
    : resched.checkClientReschedule(booking, boat, start_date, schedule);
  if (!check.ok) return res.status(check.status).json({ error: check.error, code: check.code });

  const taken = await db.queryOne(
    `SELECT id FROM bookings WHERE boat_id = $1 AND start_date = $2 AND schedule = $3 AND id <> $4 AND status IN ('confirmed','pending') AND payment_status = ANY($5)`,
    [booking.boat_id, start_date, schedule, booking.id, SLOT_HOLDING_PAYMENT_STATUSES]
  );
  if (taken) return res.status(409).json({ error: 'Ese turno ya está reservado', code: 'slot_taken' });

  // UPDATE condicionado: si dos peticiones llegan a la vez, solo una cumple la condición y la otra no cambia nada
  let result;
  try {
    result = await db.run(
      `UPDATE bookings SET original_start_date = COALESCE(original_start_date, start_date), start_date = $1, end_date = $1, schedule = $2,
              reschedule_count = COALESCE(reschedule_count, 0) + 1
       WHERE id = $3 AND status = 'confirmed' AND payment_status = 'verified'
         AND start_date = $4 AND schedule = $5 AND COALESCE(reschedule_count, 0) = $6`,
      [start_date, schedule, booking.id, booking.start_date, booking.schedule, Number(booking.reschedule_count || 0)]
    );
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese turno ya está reservado', code: 'slot_taken' });
    throw e;
  }
  if (!result.rowCount) return res.status(409).json({ error: 'La reserva cambió mientras tanto. Recarga la página e inténtalo de nuevo.', code: 'conflict' });

  const before = { start_date: booking.start_date, schedule: booking.schedule };
  const updated = await db.queryOne(
    `SELECT b.*, bt.name as boat_name, bt.slug as boat_slug, bt.location as boat_location,
            bt.images as boat_images, bt.brand, bt.length_ft, bt.capacity,
            u.name as user_name, u.email as user_email, u.phone as user_phone,
            p.status as pay_status, p.bank_name, p.account_holder, p.reference_number,
            p.receipt_filename, p.rejection_reason
     FROM bookings b
     JOIN boats bt ON b.boat_id = bt.id
     JOIN users u ON b.user_id = u.id
     LEFT JOIN payments p ON p.booking_id = b.id
     WHERE b.id = $1`,
    [booking.id]
  );
  if (admin) await audit(db, req, 'booking.reschedule', 'booking', booking.id, `ref ${booking.booking_ref}; ${before.start_date} ${before.schedule} -> ${start_date} ${schedule}; motivo ${reason}`);
  const user = { name: updated.user_name, email: updated.user_email, phone: updated.user_phone };
  const info = admin ? { by: 'admin', reason } : { by: 'client' };
  email.sendRescheduleClient(updated, user, before, info).catch(console.error);
  if (!admin) email.sendRescheduleAdmin(updated, user, before, info).catch(console.error);
  res.json({ ...updated, boat_images: JSON.parse(updated.boat_images || '[]') });
}
const rescheduleHandler = (admin) => (req, res) => applyReschedule(req, res, { admin }).catch(e => {
  console.error(e);
  if (!res.headersSent) res.status(500).json({ error: 'Error al cambiar la fecha' });
});
router.post('/:id/reschedule', authRequired, rescheduleHandler(false));
router.patch('/:id/reschedule', adminRequired, rescheduleHandler(true));

router.patch('/:id/verify-payment', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const { action, rejection_reason } = req.body;
    const booking = await db.queryOne('SELECT * FROM bookings WHERE id = $1', [req.params.id]);
    if (!booking) return res.status(404).json({ error: 'Reserva no encontrada' });

    // Las reservas pagadas con tarjeta las gestiona AZUL: aprobar o rechazar a mano no aplica
    if (booking.payment_method === 'card') {
      return res.status(400).json({ error: 'Esta reserva es de pago con tarjeta: se gestiona desde AZUL, no se aprueba ni se rechaza aquí.' });
    }

    if (action === 'approve') {
      if (booking.status === 'cancelled') return res.status(400).json({ error: 'La reserva está cancelada' });
      if (booking.payment_status !== 'submitted') return res.status(400).json({ error: 'Solo se puede aprobar una reserva con comprobante enviado' });
      try {
        await db.run('UPDATE bookings SET status=$1, payment_status=$2 WHERE id=$3', ['confirmed','verified', booking.id]);
      } catch (e) {
        if (e.code === '23505') return res.status(409).json({ error: 'Otro cliente ya tiene ese turno con pago enviado o verificado' });
        throw e;
      }
      await db.run('UPDATE payments SET status=$1, verified_by=$2, verified_at=NOW() WHERE booking_id=$3', ['verified', req.user.id, booking.id]);
      const fullBooking = await db.queryOne(
        `SELECT b.*, bt.name as boat_name, bt.location as boat_location FROM bookings b JOIN boats bt ON b.boat_id = bt.id WHERE b.id = $1`,
        [booking.id]
      );
      const user = await db.queryOne('SELECT name, email, phone FROM users WHERE id = $1', [booking.user_id]);
      await audit(db, req, 'booking.verify_payment', 'booking', booking.id, 'aprobado');
      email.sendPaymentApproved(fullBooking, user).catch(console.error);
      res.json({ success: true, message: 'Pago verificado y reserva confirmada' });
    } else if (action === 'reject') {
      // Rechazar cancela la reserva y libera el turno (sale del calendario), haya enviado comprobante o no.
      await db.run('UPDATE bookings SET status=$1, payment_status=$2 WHERE id=$3', ['cancelled', 'rejected', booking.id]);
      await db.run('UPDATE payments SET status=$1, rejection_reason=$2, verified_by=$3, verified_at=NOW() WHERE booking_id=$4', ['rejected', rejection_reason||'Pago rechazado', req.user.id, booking.id]);
      const fullBooking = await db.queryOne(
        `SELECT b.*, bt.name as boat_name, bt.location as boat_location FROM bookings b JOIN boats bt ON b.boat_id = bt.id WHERE b.id = $1`,
        [booking.id]
      );
      const user = await db.queryOne('SELECT name, email, phone FROM users WHERE id = $1', [booking.user_id]);
      await audit(db, req, 'booking.verify_payment', 'booking', booking.id, 'rechazado');
      email.sendPaymentRejected(fullBooking, user, rejection_reason).catch(console.error);
      res.json({ success: true, message: 'Pago rechazado' });
    } else {
      res.status(400).json({ error: 'Acción inválida' });
    }
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

// Eliminar una reserva por completo (solo admin)
router.delete('/:id', adminRequired, async (req, res) => {
  try {
    const db = getDB();
    const booking = await db.queryOne('SELECT id FROM bookings WHERE id = $1', [req.params.id]);
    if (!booking) return res.status(404).json({ error: 'Reserva no encontrada' });
    // El registro de un cobro con tarjeta con dinero de por medio no se borra (trazabilidad / conciliación)
    const evidence = await db.queryOne("SELECT COUNT(*)::int AS n FROM card_payments WHERE booking_id = $1 AND status IN ('approved','needs_review','expired_unconfirmed') AND is_test IS NOT TRUE", [booking.id]);
    if (evidence.n > 0) return res.status(409).json({ error: 'Esta reserva tiene un pago con tarjeta que debe conservarse como registro (aprobado, por revisar o sin confirmar). No se puede eliminar.' });
    await db.run('DELETE FROM card_payments WHERE booking_id = $1', [booking.id]);
    await db.run('DELETE FROM reviews WHERE booking_id = $1', [booking.id]);
    await db.run('DELETE FROM payments WHERE booking_id = $1', [booking.id]);
    await db.run('DELETE FROM bookings WHERE id = $1', [booking.id]);
    await audit(db, req, 'booking.delete', 'booking', booking.id);
    res.json({ success: true, message: 'Reserva eliminada' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

module.exports = router;
