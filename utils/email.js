const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

const SITE_URL = (process.env.SITE_URL || 'https://vendoboterd.com').replace(/[/]+$/, '');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'montitechrd@gmail.com';
// Correo público de atención al cliente (el que ven los clientes en los recibos y en el sitio)
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || 'info@vendoboterd.com';
// Avisos de reservas y comprobantes: llegan al correo admin y a Penélope (se pueden sumar más en NOTIFY_EMAILS, separados por coma)
const ADMIN_RECIPIENTS = [...new Set([ADMIN_EMAIL, 'penelope.1021@hotmail.com', ...(process.env.NOTIFY_EMAILS || '').split(',')].map(e => e.trim()).filter(Boolean))];

// Debe coincidir con la política de entrega (public/entrega.html): llegar 15 minutos antes del turno.
const ARRIVE_MINUTES = 15;

function slotLabel(s) {
  if (s === '9am-3pm')   return '9:00 AM – 3:00 PM';
  if (s === '4pm-10pm')  return '4:00 PM – 10:00 PM';
  if (s === '10am-4pm')  return '10:00 AM – 4:00 PM';
  if (s === '5pm-11pm')  return '5:00 PM – 11:00 PM';
  if (s === 'full-day')  return 'Día completo';
  return s || '—';
}

function fmtDate(d) {
  if (!d) return '—';
  return new Date(d + 'T00:00:00').toLocaleDateString('es-DO', { weekday:'long', day:'2-digit', month:'long', year:'numeric' });
}

function fmtMoney(n) {
  return '$' + Number(n || 0).toLocaleString('es-DO') + ' USD';
}

/* ── Diseño base: tablas con estilos en línea (los clientes de correo no soportan flex) ── */
const C = { navy: '#0F3460', sky: '#0369A1', ink: '#0F2B4A', mute: '#5B84A8', line: '#E2EEF7', soft: '#F0F9FF' };
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// Convierte las filas "etiqueta / valor" de las plantillas en filas de tabla compactas
function rowsToTable(html) {
  return html.replace(/<div class="row( total)?"><span class="lbl">([\s\S]*?)<\/span><span class="val"( data-n)?>([\s\S]*?)<\/span><\/div>/g,
    (m, total, l, n, v) => `<tr><td style="padding:7px 0;border-bottom:1px solid ${C.line};font-size:13px;color:${C.mute};vertical-align:top;width:34%;">${l}</td><td style="padding:7px 0;border-bottom:1px solid ${C.line};font-size:${total ? 17 : 13}px;font-weight:${total ? 800 : n ? 500 : 600};color:${total ? C.sky : C.ink};text-align:right;vertical-align:top;">${v}</td></tr>`);
}

function box(title, rows) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.soft};border:1px solid ${C.line};border-radius:10px;margin:0 0 14px;"><tr><td style="padding:14px 16px;">
    <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${C.sky};margin-bottom:6px;">${title}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table></td></tr></table>`;
}

function wrap(title, body) {
  const html = rowsToTable(body)
    // los bloques .box de las plantillas viejas pasan a tarjetas compactas
    .replace(/<div class="box">\s*<div class="box-title">([\s\S]*?)<\/div>([\s\S]*?)<\/div>(?=\s*(?:<div class="box">|<p|<div class="cta">|$))/g, (m, t, rows) => box(t, rows))
    .replace(/<p class="greeting">([\s\S]*?)<\/p>/g, `<p style="margin:0 0 6px;font-size:16px;font-weight:700;color:${C.ink};">$1</p>`)
    .replace(/<p class="intro">([\s\S]*?)<\/p>/g, `<p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:#2D5987;">$1</p>`)
    .replace(/<div class="cta"><a class="btn" href="([^"]*)">([\s\S]*?)<\/a><\/div>/g, `<div style="text-align:center;margin:18px 0 4px;"><a href="$1" style="display:inline-block;background:${C.sky};color:#ffffff;font-size:14px;font-weight:700;padding:12px 28px;border-radius:8px;text-decoration:none;">$2</a></div>`);
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;padding:0;background:#EAF3FA;font-family:'Helvetica Neue',Arial,sans-serif;color:${C.ink};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EAF3FA;"><tr><td align="center" style="padding:20px 10px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;">
  <tr><td align="center" style="padding:18px 24px 12px;background:#ffffff;"><img src="${SITE_URL}/assets/img/email-logo.png" width="150" alt="Vendo Bote RD" style="display:block;border:0;height:auto;"/></td></tr>
  <tr><td align="center" style="background:${C.navy};color:#ffffff;padding:11px 24px;font-size:14px;font-weight:700;letter-spacing:0.04em;">${title}</td></tr>
  <tr><td style="padding:20px 24px 8px;">${html}</td></tr>
  <tr><td align="center" style="padding:14px 24px 18px;border-top:1px solid ${C.line};font-size:12px;line-height:1.5;color:${C.mute};">Correo automático de <strong>Vendo Bote RD</strong> · <a href="mailto:${CONTACT_EMAIL}" style="color:${C.sky};">${CONTACT_EMAIL}</a></td></tr>
</table></td></tr></table></body></html>`;
}

function bookingRows(b) {
  const meta = b.booking_meta ? String(b.booking_meta).split(' · ').map(esc).join('<br/>') : '';
  return `
    <div class="row"><span class="lbl">Embarcación</span><span class="val">${esc(b.boat_name) || '—'}${b.boat_location ? ' · ' + esc(b.boat_location) : ''}</span></div>
    <div class="row"><span class="lbl">Fecha</span><span class="val">${fmtDate(b.start_date)}</span></div>
    <div class="row"><span class="lbl">Horario</span><span class="val">${slotLabel(b.schedule)}</span></div>
    <div class="row"><span class="lbl">Personas</span><span class="val">${b.guests || 1}</span></div>
    ${meta ? `<div class="row"><span class="lbl">Detalle</span><span class="val" data-n>${meta}</span></div>` : ''}
    ${b.special_requests ? `<div class="row"><span class="lbl">Solicitudes</span><span class="val" data-n>${esc(b.special_requests)}</span></div>` : ''}
    <div class="row total"><span class="lbl">Total</span><span class="val">${fmtMoney(b.total_price)}</span></div>
    <div class="row"><span class="lbl">Referencia</span><span class="val">${esc(b.booking_ref)}</span></div>`;
}

function clientRows(user) {
  const tel = user.phone ? `<a href="tel:${esc(user.phone)}" style="color:${C.sky};text-decoration:none;">${esc(user.phone)}</a>` : '—';
  return `
    <div class="row"><span class="lbl">Nombre</span><span class="val">${esc(user.name)}</span></div>
    <div class="row"><span class="lbl">Teléfono</span><span class="val">${tel}</span></div>
    <div class="row"><span class="lbl">Correo</span><span class="val"><a href="mailto:${esc(user.email)}" style="color:${C.sky};text-decoration:none;">${esc(user.email)}</a></span></div>`;
}

/* ── 1. Nueva reserva con comprobante → Admin (un solo correo, con el comprobante adjunto) ── */
async function sendPaymentSubmittedAdmin(booking, user, receipt, payment = {}) {
  if (!process.env.EMAIL_USER) return;
  const payRows = `
    <div class="row"><span class="lbl">Estado</span><span class="val">Comprobante adjunto: por verificar</span></div>
    ${payment.reference_number ? `<div class="row"><span class="lbl">Referencia banco</span><span class="val">${esc(payment.reference_number)}</span></div>` : ''}
    ${payment.bank_name ? `<div class="row"><span class="lbl">Banco</span><span class="val">${esc(payment.bank_name)}</span></div>` : ''}`;
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: ADMIN_RECIPIENTS,
    subject: `🆕 Nueva reserva con comprobante: ${booking.boat_name} · ${booking.start_date} · ${booking.booking_ref}`,
    attachments: receipt ? [{ filename: receipt.filename, content: receipt.content, contentType: receipt.contentType }] : [],
    html: wrap('Nueva reserva + comprobante de pago', `
      <div class="box"><div class="box-title">Reserva</div>${bookingRows(booking)}</div>
      <div class="box"><div class="box-title">Cliente</div>${clientRows(user)}</div>
      <div class="box"><div class="box-title">Pago</div>${payRows}</div>
      <div class="cta"><a class="btn" href="${SITE_URL}/admin.html">Verificar pago en el panel</a></div>
    `),
  });
}

/* ── 3. Pago aprobado → Usuario y Admin ── */
async function sendPaymentApproved(booking, user) {
  if (!process.env.EMAIL_USER) return;

  const userHtml = wrap('¡Reserva Confirmada! 🎉', `
    <p class="greeting">¡Todo listo, ${esc(user.name)}!</p>
    <p class="intro">Tu pago fue verificado y tu reserva está <strong>oficialmente confirmada</strong>. ¡Prepárate para disfrutar el mar!</p>
    <div class="box">
      <div class="box-title">Tu Reserva Confirmada</div>
      ${bookingRows(booking)}
    </div>
    <div class="box">
      <div class="box-title">Información Importante</div>
      <div class="row"><span class="lbl">Punto de salida</span><span class="val">${booking.boat_location || 'Boca Chica'}</span></div>
      <div class="row"><span class="lbl">Horario</span><span class="val">${slotLabel(booking.schedule)}</span></div>
      <div class="row"><span class="lbl">Llega</span><span class="val">${ARRIVE_MINUTES} min antes del turno</span></div>
    </div>
    <p style="font-size:13px;color:#5B84A8;line-height:1.7;margin-top:16px;">
      Para cualquier consulta o petición especial, contáctanos al WhatsApp o responde este correo.<br/>
      <strong>¡Nos vemos en el mar! ⛵</strong>
    </p>
    <div class="cta"><a class="btn" href="${SITE_URL}/dashboard.html">Ver mi reserva</a></div>
  `);

  const adminHtml = wrap('Reserva Confirmada', `
    <p class="greeting">Reserva aprobada</p>
    <p class="intro">Has confirmado el pago de <strong>${esc(user.name)}</strong>. El cliente fue notificado.</p>
    <div class="box">
      <div class="box-title">Reserva Confirmada</div>
      ${bookingRows(booking)}
    </div>
    <div class="box">
      <div class="box-title">Cliente</div>
      <div class="row"><span class="lbl">Nombre</span><span class="val">${esc(user.name)}</span></div>
      <div class="row"><span class="lbl">Email</span><span class="val">${esc(user.email)}</span></div>
      <div class="row"><span class="lbl">Teléfono</span><span class="val">${esc(user.phone) || '—'}</span></div>
    </div>
  `);

  await Promise.all([
    transporter.sendMail({
      from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
      to: user.email,
      subject: `✅ ¡Reserva confirmada! ${booking.booking_ref} — Vendo Bote RD`,
      html: userHtml,
    }),
    transporter.sendMail({
      from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
      to: ADMIN_RECIPIENTS,
      subject: `✅ Reserva confirmada: ${booking.booking_ref}`,
      html: adminHtml,
    }),
  ]);
}

/* ── 4. Pago rechazado → Usuario ── */
async function sendPaymentRejected(booking, user, reason) {
  if (!process.env.EMAIL_USER) return;
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: user.email,
    subject: `❌ Reserva rechazada — ${booking.booking_ref}`,
    html: wrap('Reserva Rechazada', `
      <p class="greeting">Hola ${esc(user.name)},</p>
      <p class="intro">Tu reserva <strong>${booking.booking_ref}</strong> fue rechazada y cancelada. El turno quedó libre.</p>
      <div class="box">
        <div class="box-title">Motivo</div>
        <p style="font-size:14px;color:#0F2B4A;margin:0;">${esc(reason) || 'No pudimos confirmar tu reserva.'}</p>
      </div>
      <div class="box">
        <div class="box-title">Tu Reserva</div>
        ${bookingRows(booking)}
      </div>
      <p style="font-size:13px;color:#5B84A8;line-height:1.7;">
        Si aún quieres esta embarcación, puedes hacer una nueva reserva. Si tienes dudas, contáctanos.
      </p>
      <div class="cta"><a class="btn" href="${SITE_URL}/embarcaciones.html">Hacer una nueva reserva</a></div>
    `),
  });
}

/* ── Pago con tarjeta (AZUL): recibo al cliente y aviso al admin ── */
const BUSINESS_NAME = 'VENDO BOTE RD';
const BUSINESS_ADDRESS = process.env.BUSINESS_ADDRESS || 'República Dominicana';

function fmtDop(cents) {
  return 'RD$ ' + (Number(cents || 0) / 100).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// AZUL entrega la fecha como AAAAMMDDHHMMSS
function fmtAzulDate(v) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(v || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : (v ? String(v) : '—');
}

// amount_dop_cents = total cobrado (base + ITBIS); itbis_dop_cents = el impuesto.
function cardAmountRows(payment) {
  const total = Number(payment.amount_dop_cents || 0), itbis = Number(payment.itbis_dop_cents || 0);
  const base = total - itbis;
  const pct = base > 0 && itbis > 0 ? Math.round((itbis / base) * 10000) / 100 : 0;
  const pctTxt = pct.toLocaleString('es-DO', { maximumFractionDigits: 2 });
  return `
    <div class="row"><span class="lbl">Subtotal (base)</span><span class="val">${esc(fmtDop(base))}</span></div>
    <div class="row"><span class="lbl">ITBIS (${esc(pctTxt)} %)</span><span class="val">${esc(fmtDop(itbis))}</span></div>
    <div class="row total"><span class="lbl">Total cobrado</span><span class="val">${esc(fmtDop(total))}</span></div>`;
}

function cardPaymentRows(payment) {
  return `
    ${cardAmountRows(payment)}
    <div class="row"><span class="lbl">Equivalente en USD (referencia)</span><span class="val">${esc(fmtMoney(payment.usd_total))}</span></div>
    <div class="row"><span class="lbl">Código de autorización</span><span class="val">${esc(payment.authorization_code) || '—'}</span></div>
    <div class="row"><span class="lbl">RRN</span><span class="val">${esc(payment.rrn) || '—'}</span></div>
    <div class="row"><span class="lbl">Fecha del pago</span><span class="val">${esc(fmtAzulDate(payment.azul_datetime))}</span></div>
    <div class="row"><span class="lbl">Orden</span><span class="val">${esc(payment.order_number)}</span></div>`;
}

// Recibo de pago con tarjeta: documento HTML completo, seguro para correo (tablas + estilos en línea) y que cabe
// en una hoja A4 al imprimirlo o guardarlo como PDF. Nunca incluye datos de tarjeta.
function cardReceiptHtml(booking, user, payment) {
  const total = Number(payment.amount_dop_cents || 0), itbis = Number(payment.itbis_dop_cents || 0);
  const base = total - itbis;
  const pct = base > 0 && itbis > 0 ? Math.round((itbis / base) * 10000) / 100 : 0;
  const pctTxt = pct.toLocaleString('es-DO', { maximumFractionDigits: 2 });
  const rate = Number(payment.usd_dop_rate);
  const rateTxt = rate > 0 ? ` · tasa del día: RD$ ${rate.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} por US$ 1` : '';
  const F = 'font-family:Helvetica,Arial,sans-serif;';
  const label = (t) => `<div style="${F}font-size:10px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#6B8BAA;margin-bottom:4px;">${esc(t)}</div>`;
  const cell = (l, v, big) => `<td valign="top" width="50%" style="padding:0 12px 16px 0;">${label(l)}<div style="${F}font-size:${big ? 16 : 14}px;font-weight:700;color:#0F2B4A;line-height:1.35;">${esc(v)}</div></td>`;
  const pair = (a, b) => `<tr>${a}${b}</tr>`;
  const title = (t) => `<div style="${F}font-size:11px;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;color:#0369A1;padding:0 0 10px;border-bottom:2px solid #E3EDF7;margin:0 0 16px;">${esc(t)}</div>`;
  const ledger = (l, v, strong) => `<tr><td style="${F}padding:9px 0;font-size:${strong ? 15 : 14}px;font-weight:${strong ? 800 : 500};color:${strong ? '#0F2B4A' : '#3D6489'};${strong ? 'border-top:2px solid #0F2B4A;' : 'border-bottom:1px solid #EDF3F9;'}">${esc(l)}</td><td align="right" style="${F}padding:9px 0;font-size:${strong ? 17 : 14}px;font-weight:${strong ? 800 : 600};color:#0F2B4A;${strong ? 'border-top:2px solid #0F2B4A;' : 'border-bottom:1px solid #EDF3F9;'}">${esc(v)}</td></tr>`;
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Recibo de pago · ${esc(booking.booking_ref)} · ${esc(BUSINESS_NAME)}</title>
<style>@page{size:A4;margin:6mm}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}@media print{body{zoom:0.86}}</style></head>
<body style="margin:0;padding:0;background:#EEF4FA;${F}color:#0F2B4A;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF4FA;"><tr><td align="center" style="padding:22px 12px;">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width:100%;max-width:640px;background:#ffffff;border:1px solid #DCE7F2;border-radius:16px;overflow:hidden;">
  <tr><td style="padding:22px 32px 18px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td valign="middle"><img src="${SITE_URL}/assets/img/email-logo.png" width="112" alt="${esc(BUSINESS_NAME)}" style="display:block;border:0;height:auto;"/></td>
      <td valign="middle" align="right"><div style="${F}font-size:11px;font-weight:700;letter-spacing:0.16em;text-transform:uppercase;color:#6B8BAA;">Recibo de pago</div>
        <div style="${F}font-size:20px;font-weight:800;color:#0F2B4A;margin-top:2px;">${esc(booking.booking_ref)}</div></td>
    </tr></table>
  </td></tr>
  <tr><td bgcolor="#0F3460" style="background:#0F3460;padding:26px 32px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td valign="bottom">
        <span style="${F}display:inline-block;background:#D9F3E4;color:#14683A;font-size:11px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;padding:5px 12px;border-radius:999px;">&#10003; Pago aprobado</span>
        <div style="${F}font-size:12px;color:#A9C3DF;margin:16px 0 4px;">Total cobrado con tarjeta</div>
        <div style="${F}font-size:38px;line-height:1.1;font-weight:800;color:#ffffff;">${esc(fmtDop(total))}</div>
        <div style="${F}font-size:12px;color:#A9C3DF;margin-top:8px;">${esc(fmtMoney(payment.usd_total))} de referencia${esc(rateTxt)}</div>
      </td>
      <td valign="bottom" align="right" style="${F}font-size:12px;color:#A9C3DF;line-height:1.6;white-space:nowrap;">Fecha del pago<br/><strong style="font-size:14px;color:#ffffff;">${esc(fmtAzulDate(payment.azul_datetime))}</strong></td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:28px 32px 6px;">
    <p style="${F}margin:0 0 22px;font-size:15px;line-height:1.6;color:#2D5987;">Hola <strong style="color:#0F2B4A;">${esc(user.name)}</strong>, tu pago fue aprobado y tu reserva está <strong style="color:#0F2B4A;">confirmada</strong>. Este es tu recibo.</p>
    ${title('Tu reserva')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${pair(cell('Embarcación', booking.boat_name || '—', true), cell('Lugar de salida', booking.boat_location || '—', true))}
      ${pair(cell('Fecha', fmtDate(booking.start_date)), cell('Horario', slotLabel(booking.schedule)))}
      ${pair(cell('Personas', String(booking.guests || 1)), cell('Servicio', 'Renta de embarcación por turno'))}
    </table>
    <div style="height:10px;"></div>
    ${title('Desglose del pago')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${ledger('Subtotal', fmtDop(base))}
      ${ledger(`ITBIS (${pctTxt} %)`, fmtDop(itbis))}
      ${ledger('Total cobrado', fmtDop(total), true)}
    </table>
    <div style="height:22px;"></div>
    ${payment.dcc_currency ? `${title('Conversión de moneda / Currency conversion (DCC)')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${pair(cell('Pagado en / Paid in', payment.dcc_currency + ' ' + (Number(payment.dcc_amount) / 100).toFixed(2)), cell('Monto original / Original amount', fmtDop(total)))}
      ${pair(cell('Tasa / Exchange rate', payment.dcc_rate ? '1 DOP = ' + (Number(payment.dcc_rate) / 10000).toFixed(4) + ' ' + payment.dcc_currency : '—'), cell('Margen / Markup', payment.dcc_markup ? (Number(payment.dcc_markup) / 100).toFixed(2) + ' %' : '—'))}
    </table>
    <p style="${F}margin:0 0 18px;font-size:12px;color:#5B84A8;">El tarjetahabiente eligió pagar en ${esc(payment.dcc_currency)}. The cardholder chose to pay in ${esc(payment.dcc_currency)}.</p>` : ''}
    ${title('Datos de la transacción')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${pair(cell('Código de autorización', payment.authorization_code || '—'), cell('RRN (referencia del banco)', payment.rrn || '—'))}
      ${pair(cell('Número de orden', payment.order_number || '—'), cell('Medio de pago', 'Tarjeta de crédito o débito (AZUL)'))}
    </table>
  </td></tr>
  <tr><td style="padding:2px 32px 22px;">
    <p style="${F}margin:0;font-size:12px;line-height:1.7;color:#5B84A8;">Por seguridad no guardamos ni mostramos los datos de tu tarjeta. Conserva este recibo como comprobante de tu pago.</p>
  </td></tr>
  <tr><td bgcolor="#F4F8FC" align="center" style="background:#F4F8FC;border-top:1px solid #E3EDF7;padding:16px 32px;">
    <div style="${F}font-size:12px;font-weight:700;color:#0F2B4A;">${esc(BUSINESS_NAME)}</div>
    <div style="${F}font-size:11px;line-height:1.7;color:#5B84A8;margin-top:2px;">${esc(BUSINESS_ADDRESS)}<br/>WhatsApp +1 407 361 4042 · ${esc(CONTACT_EMAIL)} · ${esc(SITE_URL.replace(/^https?:\/\//, ''))}</div>
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
}

async function sendCardReceipt(booking, user, payment) {
  if (!process.env.EMAIL_USER) {
    console.warn(`AZUL: sin EMAIL_USER no se envió el recibo de la reserva ${booking && booking.booking_ref}; entrégalo al cliente por otro medio`);
    return;
  }
  const testTag = payment && payment.is_test ? 'PRUEBA sin cobro real · ' : '';
  const userHtml = cardReceiptHtml(booking, user, payment);
  const adminHtml = wrap('Pago con tarjeta aprobado', `
    <p class="greeting">Reserva pagada con tarjeta</p>
    <p class="intro">El pago de <strong>${esc(user.name)}</strong> fue aprobado por AZUL y la reserva quedó confirmada.</p>
    <div class="box"><div class="box-title">Reserva</div>${bookingRows(booking)}</div>
    <div class="box"><div class="box-title">Cliente</div>${clientRows(user)}</div>
    <div class="box"><div class="box-title">Pago</div>${cardPaymentRows(payment)}</div>
  `);
  await Promise.all([
    transporter.sendMail({ from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`, to: user.email, subject: `🧾 ${testTag}Recibo de pago · reserva ${booking.booking_ref} — Vendo Bote RD`, html: userHtml }),
    transporter.sendMail({ from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`, to: ADMIN_RECIPIENTS, subject: `💳 ${testTag}Pago con tarjeta aprobado: ${booking.booking_ref}`, html: adminHtml }),
  ]);
}

async function sendCardNeedsReview(booking, user, payment) {
  if (!process.env.EMAIL_USER) return;
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: ADMIN_RECIPIENTS,
    subject: `🚨 URGENTE: pago con tarjeta por revisar · ${booking.booking_ref}`,
    html: wrap('Pago con tarjeta por revisar', `
      <p class="greeting">Acción necesaria</p>
      <p class="intro">AZUL aprobó un pago con tarjeta pero <strong>no se pudo confirmar la reserva automáticamente</strong> (el turno venció, lo tomó otra persona o el monto no coincide). Revisa en el portal de AZUL y contacta al cliente: confirma el turno a mano o devuelve el dinero.</p>
      <div class="box"><div class="box-title">Reserva</div>${bookingRows(booking)}</div>
      <div class="box"><div class="box-title">Cliente</div>${clientRows(user)}</div>
      <div class="box"><div class="box-title">Pago</div>${cardPaymentRows(payment)}</div>
      <div class="cta"><a class="btn" href="${SITE_URL}/admin.html">Abrir el panel</a></div>
    `),
  });
}

// Aviso al admin: cobros con tarjeta cuya reserva expiró sin que llegara el retorno de AZUL. Sin datos
// sensibles: solo orden, referencia y monto. Hay que conciliarlos con el portal de AZUL.
async function sendCardsExpiredUnconfirmed(items) {
  if (!process.env.EMAIL_USER || !items || !items.length) return;
  const rows = items.map((i) => `<div class="row"><span class="lbl">${esc(i.booking_ref)}</span><span class="val">Orden ${esc(i.order_number)} · ${esc(fmtDop(i.amount_dop_cents))}</span></div>`).join('');
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: ADMIN_RECIPIENTS,
    subject: `⚠️ ${items.length} pago(s) con tarjeta por conciliar con AZUL`,
    html: wrap('Pagos con tarjeta por conciliar', `
      <p class="greeting">Reservas con tarjeta vencidas sin respuesta de AZUL</p>
      <p class="intro">Estas reservas expiraron (15 minutos) sin que el navegador del cliente volviera de AZUL. Puede que el cliente <strong>sí haya pagado</strong>. Compruébalas en el portal de AZUL: si hay cobro aprobado, confirma el turno a mano o devuelve el dinero.</p>
      <div class="box"><div class="box-title">Órdenes</div>${rows}</div>
      <div class="cta"><a class="btn" href="${SITE_URL}/admin.html">Abrir el panel</a></div>
    `),
  });
}

// Aviso al admin: llegó una segunda respuesta aprobada, con hash válido, de una orden ya aprobada pero con
// otro código de autorización o RRN (posible doble cobro). Solo orden y referencia.
async function sendCardDuplicateApproval(orderNumber, bookingRef) {
  if (!process.env.EMAIL_USER) return;
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: ADMIN_RECIPIENTS,
    subject: `🚨 Posible doble cobro con tarjeta · ${bookingRef}`,
    html: wrap('Posible doble cobro', `
      <p class="greeting">Acción necesaria</p>
      <p class="intro">AZUL envió una segunda aprobación para una orden que ya estaba aprobada, con distinto código de autorización o RRN. Revisa en el portal de AZUL si hubo dos cargos y devuelve el duplicado.</p>
      <div class="box"><div class="box-title">Orden</div><div class="row"><span class="lbl">Reserva</span><span class="val">${esc(bookingRef)}</span></div><div class="row"><span class="lbl">Orden</span><span class="val">${esc(orderNumber)}</span></div></div>
      <div class="cta"><a class="btn" href="${SITE_URL}/admin.html">Abrir el panel</a></div>
    `),
  });
}

/* ── Cambio de fecha de una reserva ── */
const RESCHEDULE_REASONS = { weather: 'Condiciones de mar o clima', authority: 'La autoridad marítima no autorizó la navegación', vendor: 'Causa de Vendo Bote RD', other: 'Otro motivo' };

// booking: la reserva ya con la fecha nueva. before: { start_date, schedule } anteriores.
// info: { by: 'client' | 'admin', reason? } (reason solo cuando lo cambia el admin)
function rescheduleRows(booking, before, info = {}) {
  return `
    <div class="row"><span class="lbl">Referencia</span><span class="val">${esc(booking.booking_ref)}</span></div>
    <div class="row"><span class="lbl">Embarcación</span><span class="val">${esc(booking.boat_name) || '—'}${booking.boat_location ? ' · ' + esc(booking.boat_location) : ''}</span></div>
    <div class="row"><span class="lbl">Antes</span><span class="val">${esc(fmtDate(before.start_date))} · ${esc(slotLabel(before.schedule))}</span></div>
    <div class="row"><span class="lbl">Ahora</span><span class="val">${esc(fmtDate(booking.start_date))} · ${esc(slotLabel(booking.schedule))}</span></div>
    <div class="row"><span class="lbl">Cambiado por</span><span class="val">${info.by === 'admin' ? 'Vendo Bote RD' : 'El cliente'}</span></div>
    ${info.reason ? `<div class="row"><span class="lbl">Motivo</span><span class="val">${esc(RESCHEDULE_REASONS[info.reason] || info.reason)}</span></div>` : ''}`;
}

// Aviso al admin (cuando el cliente cambia su fecha) y confirmación al cliente (en ambos casos). Sin datos de pago.
async function sendRescheduleAdmin(booking, user, before, info = {}) {
  if (!process.env.EMAIL_USER) return;
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: ADMIN_RECIPIENTS,
    subject: `📅 Cambio de fecha: ${booking.boat_name} · ${booking.start_date} · ${booking.booking_ref}`,
    html: wrap('Cambio de fecha de una reserva', `
      <p class="intro">Un cliente cambió la fecha de su reserva desde su panel. El pago se mantiene sin cambios.</p>
      <div class="box"><div class="box-title">Cambio</div>${rescheduleRows(booking, before, info)}</div>
      <div class="box"><div class="box-title">Cliente</div>${clientRows(user)}</div>
      <div class="cta"><a class="btn" href="${SITE_URL}/admin.html">Abrir el panel</a></div>
    `),
  });
}

async function sendRescheduleClient(booking, user, before, info = {}) {
  if (!process.env.EMAIL_USER || !user || !user.email) return;
  const why = info.by === 'admin'
    ? 'Reprogramamos tu reserva y tu pago se mantiene para la nueva fecha.'
    : 'Cambiaste la fecha de tu reserva. Tu pago se mantiene para la nueva fecha.';
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: user.email,
    subject: `📅 Nueva fecha para tu reserva ${booking.booking_ref} — Vendo Bote RD`,
    html: wrap('Nueva fecha de tu reserva', `
      <p class="greeting">Hola ${esc(user.name)},</p>
      <p class="intro">${why} Recuerda llegar ${ARRIVE_MINUTES} minutos antes del turno.</p>
      <div class="box"><div class="box-title">Tu reserva</div>${rescheduleRows(booking, before, info)}</div>
      <div class="cta"><a class="btn" href="${SITE_URL}/dashboard.html">Ver mi reserva</a></div>
    `),
  });
}

/* ── Crear / restablecer contraseña ── */
async function sendPasswordReset(user, link) {
  if (!process.env.EMAIL_USER) throw new Error('EMAIL_USER no configurado');
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: user.email,
    subject: '🔑 Crea o restablece tu contraseña — Vendo Bote RD',
    html: wrap('Contraseña', `
      <p class="greeting">Hola ${esc(user.name)},</p>
      <p class="intro">Recibimos una solicitud para crear o restablecer la contraseña de tu cuenta. El enlace es válido por 1 hora.</p>
      <div class="cta"><a class="btn" href="${link}">Elegir mi contraseña</a></div>
      <p style="font-size:12px;color:#5B84A8;line-height:1.7;margin-top:24px;">Si no fuiste tú, ignora este correo: tu cuenta sigue segura.</p>
    `),
  });
}

async function sendEmailVerification(user, link) {
  if (!process.env.EMAIL_USER) throw new Error('EMAIL_USER no configurado');
  await transporter.sendMail({
    from: `"Vendo Bote RD" <${process.env.EMAIL_USER}>`,
    to: user.email,
    subject: '✅ Confirma tu correo — Vendo Bote RD',
    html: wrap('Confirma tu correo', `
      <p class="greeting">Hola ${esc(user.name)},</p>
      <p class="intro">Gracias por crear tu cuenta. Confirma que este correo es tuyo para poder reservar. El enlace es válido por 48 horas.</p>
      <div class="cta"><a class="btn" href="${link}">Confirmar mi correo</a></div>
      <p style="font-size:12px;color:#5B84A8;line-height:1.7;margin-top:24px;">Si no creaste esta cuenta, ignora este correo.</p>
    `),
  });
}

module.exports = { ARRIVE_MINUTES, sendPaymentSubmittedAdmin, sendPaymentApproved, sendPaymentRejected, sendCardReceipt, cardReceiptHtml, sendCardNeedsReview, sendCardsExpiredUnconfirmed, sendCardDuplicateApproval, sendRescheduleAdmin, sendRescheduleClient, sendPasswordReset, sendEmailVerification };
