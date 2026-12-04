/* Resultado del pago con tarjeta (AZUL). Sin innerHTML: todo con textContent. */
(function () {
  'use strict';
  const ESTADOS = {
    aprobado: { cls: 'ok', icon: '✓', title: '¡Pago aprobado!', msg: 'Tu pago con tarjeta fue aprobado y tu reserva quedó confirmada. Te enviamos el recibo por correo. Guarda ese correo y este comprobante: los necesitarás ante cualquier consulta.' },
    declinado: { cls: 'bad', icon: '✕', title: 'Pago declinado', msg: 'Tu banco no aprobó el pago y no se te cobró. Puedes intentarlo de nuevo con otra tarjeta o reservar por transferencia.' },
    cancelado: { cls: 'warn', icon: '!', title: 'Pago cancelado', msg: 'Cancelaste el pago y no se te cobró nada. Si aún quieres reservar, vuelve a la embarcación y elige tu método de pago.' },
    revision: { cls: 'warn', icon: '⏳', title: 'Pago en revisión', msg: 'Recibimos tu pago, pero necesitamos revisar tu reserva (por ejemplo, el turno ya no estaba disponible). Nuestro equipo te contactará pronto; si no se confirma, te devolveremos el dinero.' },
    desconocido: { cls: 'warn', icon: '?', title: 'Resultado no disponible', msg: 'No pudimos identificar el resultado del pago. Revisa el estado de tu reserva en tu cuenta o escríbenos por WhatsApp.' }
  };
  const params = new URLSearchParams(location.search);
  let estado = params.get('estado') || '';
  if (!Object.prototype.hasOwnProperty.call(ESTADOS, estado) || estado === 'desconocido') estado = 'desconocido';
  const ref = params.get('ref') || '';
  const e = ESTADOS[estado];
  const $ = (id) => document.getElementById(id);
  document.title = e.title + ' | VENDO BOTE RD';
  $('res-title').textContent = e.title;
  $('res-msg').textContent = e.msg;
  $('res-icon').textContent = e.icon;
  $('res-box').classList.add('pay-result-' + e.cls);
  if (/^VB-\d+$/.test(ref)) {
    $('res-ref').textContent = ref;
    $('res-ref-wrap').classList.remove('hidden');
  }
  if (estado === 'declinado' || estado === 'cancelado') {
    $('res-main').textContent = 'Volver a las embarcaciones';
    $('res-main').setAttribute('href', '/embarcaciones.html');
    $('res-alt').textContent = 'Ver mis reservas';
    $('res-alt').setAttribute('href', '/dashboard.html');
  }

  // Comprobante en pantalla (solo pago aprobado y con sesión del dueño). Si no hay sesión o algo falla, queda el mensaje de arriba.
  if (estado === 'aprobado' && /^VB-\d+$/.test(ref)) {
    fetch('/api/payments/azul/receipt/' + encodeURIComponent(ref), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d) showReceipt(d); })
      .catch(function () {});
  }

  function dop(n) { return 'RD$ ' + Number(n || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function azulDate(v) {
    var m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(v || ''));
    return m ? m[3] + '/' + m[2] + '/' + m[1] + ' ' + m[4] + ':' + m[5] : '';
  }
  function showReceipt(d) {
    var box = $('res-receipt');
    if (!box) return;
    box.textContent = '';
    var h = document.createElement('h2');
    h.textContent = 'Comprobante de pago';
    h.style.cssText = 'font-size:1.05rem;margin:0 0 .6rem;';
    box.appendChild(h);
    var rows = [
      ['Reserva', d.booking_ref],
      ['Fecha del pago', azulDate(d.date)],
      ['Subtotal', dop(d.base_dop)],
      ['ITBIS', dop(d.itbis_dop)],
      ['Total cobrado', dop(d.total_dop)],
      ['Referencia en US$', d.usd_total != null ? 'US$ ' + Number(d.usd_total).toFixed(2) + (d.usd_dop_rate ? ' · tasa RD$ ' + Number(d.usd_dop_rate).toFixed(2) + ' por US$ 1' : '') : ''],
      ['Código de autorización', d.authorization_code],
      ['RRN', d.rrn],
      ['Número de orden', d.order_number]
    ];
    if (d.dcc && d.dcc.currency) {
      rows.push(['Pagado en / Paid in', d.dcc.currency + ' ' + Number(d.dcc.amount || 0).toFixed(2)]);
      if (d.dcc.rate != null) rows.push(['Tasa / Exchange rate', '1 DOP = ' + Number(d.dcc.rate).toFixed(4) + ' ' + d.dcc.currency]);
      if (d.dcc.markup_percent != null) rows.push(['Margen / Markup', Number(d.dcc.markup_percent).toFixed(2) + ' %']);
    }
    if (d.is_test) rows.push(['Aviso', 'PRUEBA: sin cobro real']);
    rows.forEach(function (r) {
      if (!r[1]) return;
      var line = document.createElement('div');
      line.style.cssText = 'display:flex;justify-content:space-between;gap:1rem;padding:.35rem 0;border-bottom:1px solid rgba(15,52,96,.1);font-size:.92rem;';
      var l = document.createElement('span'); l.textContent = r[0];
      var v = document.createElement('strong'); v.textContent = String(r[1]); v.style.textAlign = 'right';
      line.appendChild(l); line.appendChild(v); box.appendChild(line);
    });
    box.classList.remove('hidden');
  }
})();
