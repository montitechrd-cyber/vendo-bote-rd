(function () {
  let allBookings = [];

  const fmt = (d) => window.VBR.fmtDateLong(d);

  // Muestra la foto de perfil si existe; si no, las iniciales
  let meState = null;
  function setAvatars(initials) {
    const has = meState && meState.has_avatar;
    const html = has ? '<img src="/api/auth/avatar/' + meState.id + '?v=' + (meState.avatar_v || Date.now()) + '" alt="" />' : null;
    ['user-avatar', 'sidebar-avatar', 'profile-photo'].forEach(id => {
      const el = document.getElementById(id); if (!el) return;
      if (html) el.innerHTML = html; else el.textContent = initials || el.dataset.initials || '—';
      if (initials) el.dataset.initials = initials;
    });
  }

  function initUI(userName, userEmail) {
    const first = (userName || userEmail || 'Usuario').split(' ')[0];
    const initials = (userName || userEmail || 'U').split(' ').map(w=>w[0]).join('').slice(0,2).toUpperCase();
    document.getElementById('user-greeting').textContent = 'Hola, ' + first;
    document.getElementById('user-email-display').textContent = userEmail;
    document.getElementById('sidebar-name').textContent = userName || userEmail;
    document.getElementById('sidebar-email').textContent = userEmail;
    setAvatars(initials);
    document.getElementById('profile-name').value = userName || '';
    document.getElementById('profile-email').value = userEmail || '';
  }

  const logout = () => window.VBR_logout();
  window.logout = logout;
  document.getElementById('logout-btn')?.addEventListener('click', logout);
  document.getElementById('logout-mobile')?.addEventListener('click', logout);

  // Bootstrap: verifica la sesión
  window.VBR_getUser().then(async me => {
    if (!me) { location.href = '/auth.html'; return; }
    const email = me.email || '';

    // Si aún no completó nombre/apellido/teléfono, lo mandamos a completarlo primero.
    try {
      if (!me.profile_completed) {
        sessionStorage.setItem('vbr_redirect', location.href);
        location.href = '/complete-profile.html';
        return;
      }
    meState = me;
    if (me.email_verified === false) { const vb = document.getElementById('verify-banner'); if (vb) vb.style.display = 'flex'; }
    initUI([me.name, me.last_name].filter(Boolean).join(' '), email);
    } catch {
      initUI(email, email);
    }
    loadBookings();
  });

  /* ── Acciones delegadas (sustituyen a los onclick en línea) ── */
  document.addEventListener('click', (e) => {
    const el = e.target.closest && e.target.closest('[data-action]');
    if (!el) return;
    switch (el.dataset.action) {
      case 'show-tab': window.showTab(el.dataset.tabName, el); break;
      case 'logout': logout(); break;
      case 'filter-bookings': window.filterBookings(el.dataset.filter, el); break;
      case 'close-detail': window.closeDetailModal(); break;
      case 'open-detail': window.openDetail(Number(el.dataset.id)); break;
      case 'cancel-booking': window.cancelBooking(Number(el.dataset.id)); break;
      case 'reschedule-booking': window.rescheduleBooking(Number(el.dataset.id), el); break;
      case 'resend-verification':
        el.disabled = true;
        fetch('/api/auth/resend-verification', { method: 'POST', credentials: 'same-origin' })
          .then(r => r.json())
          .then(d => { window.VBR.toast(d.error || 'Te enviamos el correo de confirmación. Revisa tu bandeja y el spam.', d.error ? 'error' : 'info'); })
          .catch(() => window.VBR.toast('Error de conexión', 'error'))
          .finally(() => { setTimeout(() => { el.disabled = false; }, 30000); });
        break;
    }
  });

  /* ── Tab nav ── */
  window.showTab = function (tab, btn) {
    document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
    document.getElementById('tab-' + tab).classList.remove('hidden');
    document.querySelectorAll('.dashboard-nav-item').forEach(el => el.classList.remove('active'));
    if (btn) btn.classList.add('active');
    else {
      const match = document.querySelector(`[data-tab="${tab}"]`);
      if (match) match.classList.add('active');
    }
    if (tab === 'profile') initProfileTab();
  };

  /* ── Load bookings ── */
  function loadBookings() {
    window.VBR.api('/bookings/my').then(data => {
      allBookings = data;
      renderBookings('all');
    }).catch(() => { document.getElementById('bookings-list').innerHTML = '<p class="text-muted">Error cargando reservas.</p>'; });
  }

  function badgeHtml(status, payStatus, payMethod) {
    const statusMap = { pending:'Pendiente', confirmed:'Confirmada', cancelled:'Cancelada' };
    const payMap = { pending:'Sin pago', submitted:'En verificación', verified:'Pago verificado', rejected:'Pago rechazado', card_pending:'Pago con tarjeta pendiente', expired:'Expirado', cancelled:'Pago cancelado' };
    const statusClass = status === 'confirmed' ? 'confirmed' : status === 'cancelled' ? 'cancelled' : 'pending';
    const payClass = payStatus === 'verified' ? 'verified' : (payStatus === 'submitted' || payStatus === 'card_pending') ? 'submitted' : (payStatus === 'rejected' || payStatus === 'expired') ? 'rejected' : 'pending';
    const payLabel = (payStatus === 'verified' && payMethod === 'card') ? 'Pagado con tarjeta' : (payMap[payStatus]||payStatus);
    return `<span class="badge badge-${statusClass}">${statusMap[status]||status}</span>
            <span class="badge badge-${payClass}" style="margin-left:0.4rem;">${payLabel}</span>`;
  }

  function renderBookings(filter) {
    const list = document.getElementById('bookings-list');
    let bookings = allBookings;
    if (filter !== 'all') bookings = bookings.filter(b => b.status === filter);
    if (!bookings.length) {
      list.innerHTML = `<div class="empty-state"><div class="empty-state-icon">⛵</div><h3 class="empty-state-title">Sin reservas ${filter !== 'all' ? 'en esta categoría' : ''}</h3><p class="empty-state-desc">Explora nuestro catálogo y reserva tu embarcación ideal.</p><a href="/embarcaciones.html" class="btn btn-primary">Ver embarcaciones</a></div>`;
      return;
    }
    const esc = window.VBR.esc;
    list.innerHTML = bookings.map(b => {
      const canCancel = b.status === 'pending' && ['pending', 'rejected'].includes(b.payment_status);
      return window.VBR.bookingCard(b, { actions:
        '<button class="btn btn-ghost btn-sm" data-action="open-detail" data-id="' + esc(b.id) + '">Ver detalle</button>' +
        (canCancel ? '<button class="btn btn-ghost btn-sm" data-action="cancel-booking" data-id="' + esc(b.id) + '" style="color:#E05A5A;border-color:rgba(224,90,90,0.3);">Cancelar</button>' : '') +
        rescheduleActions(b) });
    }).join('');

    window.VBR.observeReveals();
  }

  // Cambio de fecha: botón si es elegible, aviso si ya cambió o si faltan menos de 24 h (el servidor decide el estado)
  function rescheduleActions(b) {
    const esc = window.VBR.esc;
    const st = b.reschedule && b.reschedule.state;
    if (st === 'eligible') return '<button class="btn btn-primary btn-sm" data-action="reschedule-booking" data-id="' + esc(b.id) + '">Cambiar fecha</button>';
    if (st === 'done') return '<span class="resched-note">Fecha cambiada (original: ' + esc(window.VBR_reschedule ? window.VBR_reschedule.fmtDMY(b.original_start_date) : b.original_start_date) + ')</span>';
    if (st === 'too_late') return '<a class="resched-note resched-note-link" href="https://wa.me/14073614042" target="_blank" rel="noopener">Para cambiar la fecha escríbenos por WhatsApp</a>';
    return '';
  }

  window.rescheduleBooking = function (id, opener) {
    const b = allBookings.find(x => x.id === id);
    if (!b || !b.reschedule || b.reschedule.state !== 'eligible' || !window.VBR_reschedule) return;
    const today = window.VBR_reschedule.todayLocal();
    window.VBR_reschedule.open({
      mode: 'client', opener,
      booking: { id: b.id, boat_id: b.boat_id, boat_name: b.boat_name, start_date: b.start_date, schedule: b.schedule },
      slots: b.reschedule.slots, weekendLocked: b.reschedule.weekend_locked, weekendAllDay: b.reschedule.weekend_all_day,
      minDate: today > b.reschedule.min_date ? today : b.reschedule.min_date, maxDate: b.reschedule.max_date,
      onDone: () => loadBookings(),
    });
  };

  window.filterBookings = function (filter, btn) {
    document.querySelectorAll('.location-tab').forEach(t => t.classList.remove('active'));
    btn?.classList.add('active');
    renderBookings(filter);
  };

  /* ── Booking detail modal ── */
  window.openDetail = function (id) {
    window.VBR.api('/bookings/' + id).then(b => {
      const esc = window.VBR.esc;
      const payStatusMap = { pending:'Pendiente de pago', submitted:'Comprobante enviado — en revisión', verified:'Pago verificado ✓', rejected:'Pago rechazado' };
      document.getElementById('detail-modal-body').innerHTML = `
        <div style="display:flex;flex-direction:column;gap:1rem;">
          <div style="background:var(--bg-2);border-radius:var(--r-sm);padding:1.25rem;border:1px solid var(--line);">
            <div style="font-family:var(--serif);font-size:1.1rem;font-style:italic;color:var(--cream);margin-bottom:0.75rem;">${esc(b.boat_name)}</div>
            <div style="font-family:var(--mono);font-size:0.7rem;color:var(--cream-3);">📍 ${esc(b.boat_location)}</div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">
            <div class="boat-spec-item"><div class="boat-spec-label">Ref. Reserva</div><div class="boat-spec-val" style="font-family:var(--mono);font-size:0.78rem;">${esc(b.booking_ref)}</div></div>
            <div class="boat-spec-item"><div class="boat-spec-label">Estado</div><div class="boat-spec-val">${badgeHtml(b.status, b.payment_status, b.payment_method)}</div></div>
            <div class="boat-spec-item"><div class="boat-spec-label">Fecha de llegada</div><div class="boat-spec-val">${fmt(b.start_date)}</div></div>
            <div class="boat-spec-item"><div class="boat-spec-label">Horario</div><div class="boat-spec-val">${esc(window.VBR.slotLabel(b.schedule))}</div></div>
            <div class="boat-spec-item"><div class="boat-spec-label">Ubicación</div><div class="boat-spec-val">${esc(b.boat_location)}</div></div>
            <div class="boat-spec-item"><div class="boat-spec-label">Personas</div><div class="boat-spec-val">${b.guests}</div></div>
            <div class="boat-spec-item" style="grid-column:span 2;"><div class="boat-spec-label">Total</div><div class="boat-spec-val" style="font-family:var(--serif);font-style:italic;font-size:1.2rem;color:var(--sky-2);">$${Number(b.total_price).toLocaleString()} USD</div></div>
          </div>
          ${b.pay_status === 'rejected' ? `<div style="background:rgba(139,26,26,0.15);border:1px solid rgba(224,90,90,0.3);border-radius:var(--r-sm);padding:1rem;"><p style="font-size:0.85rem;color:#E05A5A;">Pago rechazado: ${esc(b.rejection_reason || 'Ver detalles con el equipo')}</p></div>` : ''}
          ${b.reference_number ? `<div class="boat-spec-item"><div class="boat-spec-label">Referencia banco</div><div class="boat-spec-val" style="font-family:var(--mono);font-size:0.78rem;">${esc(b.reference_number)}</div></div>` : ''}
          ${b.special_requests ? `<div class="boat-spec-item"><div class="boat-spec-label">Solicitudes</div><div class="boat-spec-val" style="font-size:0.85rem;">${esc(b.special_requests)}</div></div>` : ''}
        </div>
      `;
      document.getElementById('detail-modal').classList.add('is-open');
      document.body.style.overflow = 'hidden';
    });
  };
  window.closeDetailModal = function () {
    document.getElementById('detail-modal').classList.remove('is-open');
    document.body.style.overflow = '';
  };
  document.getElementById('detail-modal').addEventListener('click', e => { if (e.target.id === 'detail-modal') window.closeDetailModal(); });

  /* ── Cancel booking ── */
  window.cancelBooking = function (id) {
    if (!confirm('¿Seguro que deseas cancelar esta reserva?')) return;
    window.VBR.api('/bookings/' + id + '/cancel', { method: 'POST' }).then(d => {
      if (d.error) { window.VBR.toast(d.error, 'error'); return; }
      window.VBR.toast('Reserva cancelada', 'info');
      loadBookings();
    });
  };

  /* ── Profile tab ── */
  const $id = (x) => document.getElementById(x);
  function flash(id, text, ok) {
    const el = $id(id); el.className = ok ? 'form-success' : 'form-error'; el.textContent = text; el.classList.remove('hidden');
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.add('hidden'), 5000);
  }
  function fillProfile(u) {
    meState = u;
    $id('profile-name').value = u.name || '';
    $id('profile-lastname').value = u.last_name || '';
    $id('profile-email').value = u.email || '';
    $id('profile-phone').value = u.phone || '';
    $id('profile-idnumber').value = u.id_number || '';
    const full = [u.name, u.last_name].filter(Boolean).join(' ');
    const initials = (full || u.email || 'U').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
    $id('user-greeting').textContent = 'Hola, ' + (u.name || 'Usuario');
    $id('sidebar-name').textContent = full || u.email;
    $id('sidebar-email').textContent = u.email; $id('user-email-display').textContent = u.email;
    setAvatars(initials);
    $id('avatar-remove').classList.toggle('hidden', !u.has_avatar);
    // cédula
    const has = !!u.has_id_document;
    const st = $id('id-doc-status'); st.textContent = has ? 'Documento subido' : 'Sin documento'; st.className = 'badge ' + (has ? 'badge-confirmed' : 'badge-pending');
    $id('id-view').classList.toggle('hidden', !has); $id('id-remove').classList.toggle('hidden', !has);
    $id('id-pick').textContent = has ? 'Reemplazar' : 'Subir documento';
    // correo / contraseña según el tipo de cuenta
    const canEmail = u.has_password && u.role !== 'admin';
    $id('email-form').classList.toggle('hidden', !canEmail);
    const note = $id('email-note');
    note.classList.toggle('hidden', canEmail);
    note.textContent = u.role === 'admin' ? 'El correo de la cuenta administradora no se cambia desde aquí.' : 'Tu cuenta no tiene contraseña todavía: créala abajo y podrás cambiar tu correo.';
    $id('cur-pass-wrap').classList.toggle('hidden', !u.has_password);
    $id('save-pass-btn').textContent = u.has_password ? 'Cambiar contraseña' : 'Crear contraseña';
  }
  function initProfileTab() {
    window.VBR.api('/auth/me').then(u => { if (!u.error) fillProfile(u); });
  }

  // Datos personales
  $id('save-profile-btn').addEventListener('click', () => {
    const body = { name: $id('profile-name').value.trim(), last_name: $id('profile-lastname').value.trim(), phone: $id('profile-phone').value.trim(), id_number: $id('profile-idnumber').value.trim() };
    window.VBR.api('/auth/me', { method: 'PUT', body }).then(u => {
      if (u.error) { flash('profile-msg', u.error, false); return; }
      fillProfile(u); flash('profile-msg', 'Perfil actualizado correctamente', true);
    }).catch(() => flash('profile-msg', 'Error de conexión', false));
  });

  // Correo
  $id('save-email-btn').addEventListener('click', () => {
    window.VBR.api('/auth/me/email', { method: 'POST', body: { email: $id('new-email').value, current_password: $id('email-pass').value } }).then(u => {
      if (u.error) { flash('email-msg', u.error, false); return; }
      $id('new-email').value = ''; $id('email-pass').value = '';
      fillProfile(u); flash('email-msg', 'Correo actualizado. Úsalo la próxima vez que inicies sesión.', true);
    }).catch(() => flash('email-msg', 'Error de conexión', false));
  });

  // Contraseña
  $id('save-pass-btn').addEventListener('click', () => {
    const n1 = $id('new-pass').value, n2 = $id('new-pass2').value;
    if (n1 !== n2) { flash('pass-msg', 'Las contraseñas nuevas no coinciden', false); return; }
    window.VBR.api('/auth/me/password', { method: 'POST', body: { current_password: $id('cur-pass').value, new_password: n1 } }).then(d => {
      if (d.error) { flash('pass-msg', d.error, false); return; }
      ['cur-pass', 'new-pass', 'new-pass2'].forEach(i => { $id(i).value = ''; });
      flash('pass-msg', 'Contraseña actualizada', true); initProfileTab();
    }).catch(() => flash('pass-msg', 'Error de conexión', false));
  });

  // Foto de perfil: se recorta al centro en cuadrado y se reduce a 400px antes de subirla
  $id('avatar-pick').addEventListener('click', () => $id('avatar-file').click());
  $id('avatar-file').addEventListener('change', async () => {
    const f = $id('avatar-file').files[0]; if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const side = Math.min(bmp.width, bmp.height), size = Math.min(400, side);
      const c = document.createElement('canvas'); c.width = c.height = size;
      c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
      const fd = new FormData(); fd.append('avatar', blob, 'perfil.jpg');
      const r = await fetch('/api/auth/me/avatar', { method: 'POST', credentials: 'same-origin', body: fd }).then(x => x.json());
      if (r.error) { window.VBR.toast(r.error, 'error'); return; }
      fillProfile(r); window.VBR.toast('Foto actualizada', 'success');
    } catch { window.VBR.toast('No se pudo leer la imagen', 'error'); }
    $id('avatar-file').value = '';
  });
  $id('avatar-remove').addEventListener('click', () => {
    window.VBR.api('/auth/me/avatar', { method: 'DELETE' }).then(u => { if (!u.error) { fillProfile(u); window.VBR.toast('Foto eliminada', 'info'); } });
  });

  // Cédula (foto o PDF)
  $id('id-pick').addEventListener('click', () => $id('id-file').click());
  $id('id-file').addEventListener('change', async () => {
    const f = $id('id-file').files[0]; if (!f) return;
    if (f.size > 10 * 1024 * 1024) { flash('id-msg', 'El archivo supera los 10MB', false); return; }
    const fd = new FormData(); fd.append('id_document', f);
    const r = await fetch('/api/auth/me/id-document', { method: 'POST', credentials: 'same-origin', body: fd }).then(x => x.json()).catch(() => ({ error: 'Error de conexión' }));
    $id('id-file').value = '';
    if (r.error) { flash('id-msg', r.error, false); return; }
    fillProfile(r); flash('id-msg', 'Documento guardado', true);
  });
  $id('id-view').addEventListener('click', async () => {
    const r = await fetch('/api/auth/id-document/' + meState.id, { credentials: 'same-origin' });
    if (!r.ok) { flash('id-msg', 'No se pudo abrir el documento', false); return; }
    window.open(URL.createObjectURL(await r.blob()), '_blank');
  });
  $id('id-remove').addEventListener('click', () => {
    if (!confirm('¿Eliminar tu documento de identidad?')) return;
    window.VBR.api('/auth/me/id-document', { method: 'DELETE' }).then(u => { if (!u.error) { fillProfile(u); flash('id-msg', 'Documento eliminado', true); } });
  });

  /* ── Check URL params ── */
  const urlParams = new URLSearchParams(location.search);
  if (urlParams.get('sent') === '1') {
    setTimeout(() => window.VBR.toast('¡Reserva enviada con tu comprobante! Nuestro equipo la verificará en menos de 24 horas.', 'success'), 600);
    history.replaceState(null, '', location.pathname);
  }

})();
