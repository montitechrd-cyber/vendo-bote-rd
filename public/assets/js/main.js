/* ============================================================
   VENDO BOTE RD — Main JS
   ============================================================ */

(function () {
  'use strict';

  /* ── Utilities ── */
  const $ = (sel, ctx = document) => ctx.querySelector(sel);
  const $$ = (sel, ctx = document) => [...ctx.querySelectorAll(sel)];

  // Escapa texto libre (nombres, notas, referencias, etc.) antes de insertarlo
  // vía innerHTML. Usar SIEMPRE con cualquier campo que un cliente pudo escribir.
  function esc(str) {
    if (str === null || str === undefined) return '';
    // Escapa también comillas: es seguro dentro de atributos (value="...", title="...", alt="...").
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  window.VBR_esc = esc;

  // Formateo de fechas compartido (evita reimplementarlo en cada página)
  const fmtDateLong  = d => new Date(d + 'T00:00:00').toLocaleDateString('es-DO', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
  const fmtDateShort = d => new Date(d + 'T00:00:00').toLocaleDateString('es-DO', { weekday:'short', day:'numeric', month:'short', year:'numeric' });
  const API = '/api';

  function safe(fn, name) {
    try { fn(); } catch (e) { console.warn('[VBR]', name, e); }
  }

  // Usuario con sesión (cookie propia). Se consulta una vez por página y se cachea la promesa.
  // Devuelve el usuario (id, name, email, role, profile_completed...) o null si no hay sesión.
  //
  // La cookie de sesión es HttpOnly (JS no puede leerla), así que se guarda una pista en localStorage
  // ('vbr_sess'): '1' = hubo inicio de sesión, '0' = ya se comprobó que no hay sesión. Con '0' no se
  // llama a /api/auth/me (evita el 401 en la consola de cada visita anónima). Sin pista (primera visita
  // o sesión anterior a este cambio) se consulta una vez y se guarda el resultado. auth.js escribe '1'
  // al iniciar sesión (cualquier vía: correo, Google, 2FA, restablecer contraseña).
  const SESS_KEY = 'vbr_sess';
  const getSessHint = () => { try { return localStorage.getItem(SESS_KEY); } catch (e) { return null; } };
  const setSessHint = (v) => { try { localStorage.setItem(SESS_KEY, v); } catch (e) { /* almacenamiento bloqueado */ } };
  let _userPromise = null;
  function getUser(force) {
    if (!_userPromise || force) {
      _userPromise = fetch(API + '/auth/me', { credentials: 'same-origin' })
        .then(r => { setSessHint(r.ok ? '1' : '0'); return r.ok ? r.json() : null; })
        .catch(() => null);
    }
    return _userPromise;
  }
  // Consulta "pasiva" (solo para pintar el menú): con la pista '0' no llama al servidor. Las páginas que
  // exigen sesión (panel, admin, reservar) usan VBR_getUser, que SIEMPRE pregunta al servidor.
  function peekUser() {
    if (_userPromise) return _userPromise;
    if (getSessHint() === '0') return Promise.resolve(null);
    return getUser();
  }
  window.VBR_getUser = getUser;
  window.VBR_logout = async function () {
    try { await fetch(API + '/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch {}
    setSessHint('0');
    location.href = '/';
  };

  async function api(path, opts = {}) {
    const r = await fetch(API + path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...opts.headers },
      ...opts,
      body: opts.body && typeof opts.body === 'object' ? JSON.stringify(opts.body) : opts.body,
    });
    const isJson = (r.headers.get('content-type') || '').includes('application/json');
    if (!isJson) return { error: 'Error de conexión con el servidor (' + r.status + ')' };
    return r.json();
  }

  /* ── Tarjeta de reserva (misma para el cliente y para el admin) ── */
  const SLOT_LABELS = { '9am-3pm': '9:00 AM – 3:00 PM', '10am-4pm': '10:00 AM – 4:00 PM', '4pm-10pm': '4:00 PM – 10:00 PM', '5pm-11pm': '5:00 PM – 11:00 PM', 'full-day': 'Día completo' };
  const slotLabel = (k) => SLOT_LABELS[k] || k || '—';
  const isVideoUrl = (u) => /[.](mp4|webm|mov)([?]|$)/i.test(u || '');

  // Portada: primera foto; si solo hay videos, un fotograma del video; si no hay nada, un ícono
  function boatCover(b) {
    let imgs = b.boat_images || [];
    if (typeof imgs === 'string') { try { imgs = JSON.parse(imgs); } catch { imgs = []; } }
    const photo = imgs.find(u => !isVideoUrl(u)), vid = imgs.find(isVideoUrl);
    if (photo) return '<img class="booking-card-img" src="' + esc(encodeURI(photo)) + '" alt="' + esc(b.boat_name) + '" loading="lazy" />';
    if (vid) return '<video class="booking-card-img" src="' + esc(encodeURI(vid)) + '#t=0.5" muted playsinline preload="metadata" aria-label="' + esc(b.boat_name) + '"></video>';
    return '<div class="booking-card-img booking-card-img-empty">⛵</div>';
  }

  function statusBadges(status, payStatus, payMethod) {
    const st = { pending: 'Pendiente', confirmed: 'Confirmada', cancelled: 'Cancelada' };
    const pay = { pending: 'Sin pago', submitted: 'En verificación', verified: 'Pago verificado', rejected: 'Pago rechazado', card_pending: 'Pago con tarjeta pendiente', expired: 'Expirado', cancelled: 'Pago cancelado' };
    const sc = status === 'confirmed' ? 'confirmed' : status === 'cancelled' ? 'cancelled' : 'pending';
    const pc = payStatus === 'verified' ? 'verified' : (payStatus === 'submitted' || payStatus === 'card_pending') ? 'submitted' : (payStatus === 'rejected' || payStatus === 'expired') ? 'rejected' : 'pending';
    const payLabel = (payStatus === 'verified' && payMethod === 'card') ? 'Pagado con tarjeta' : (pay[payStatus] || payStatus);
    return '<span class="badge badge-' + sc + '">' + (st[status] || status) + '</span> <span class="badge badge-' + pc + '">' + payLabel + '</span>';
  }

  // opts: { client: 'Nombre · tel · correo' (solo admin), actions: '<button…>' }
  function bookingCard(b, opts = {}) {
    const guests = b.guests + ' persona' + (b.guests > 1 ? 's' : '');
    return '<div class="booking-card" data-reveal>' + boatCover(b) +
      '<div class="booking-card-body">' +
        '<div class="booking-card-header"><div>' +
          '<div class="booking-card-name">' + esc(b.boat_name) + '</div>' +
          '<div class="booking-card-ref">' + esc(b.booking_ref) + '</div>' +
        '</div><div class="booking-card-badges">' + statusBadges(b.status, b.payment_status, b.payment_method) + '</div></div>' +
        '<div class="booking-card-location">📍 ' + esc(b.boat_location) + '</div>' +
        (opts.client ? '<div class="booking-card-client">👤 ' + esc(opts.client) + '</div>' : '') +
        '<div class="booking-card-dates">' +
          '<div class="booking-card-date-item"><div class="booking-card-date-label">Fecha de llegada</div><div class="booking-card-date-val"><span class="d-long">' + fmtDateLong(b.start_date) + '</span><span class="d-short">' + fmtDateShort(b.start_date) + '</span></div></div>' +
          '<div class="booking-card-date-item"><div class="booking-card-date-label">Horario</div><div class="booking-card-date-val">' + esc(slotLabel(b.schedule)) + '</div></div>' +
        '</div>' +
        '<div class="booking-card-footer"><div>' +
          '<div class="booking-card-price">$' + Number(b.total_price).toLocaleString() + ' USD</div>' +
          '<div class="booking-card-meta">' + guests + '</div></div>' +
          '<div class="booking-card-actions">' + (opts.actions || '') + '</div></div>' +
      '</div></div>';
  }

  window.VBR = { api, esc, fmtDateLong, fmtDateShort, observeReveals, $, $$, slotLabel, boatCover, statusBadges, bookingCard };

  /* ── Toast ── */
  function toast(msg, type = 'info') {
    const icons = { success: '✓', error: '✕', info: '◈' };
    const container = $('#toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon">${icons[type]}</span><span class="toast-msg">${esc(msg)}</span>`;
    container.appendChild(el);
    requestAnimationFrame(() => { requestAnimationFrame(() => el.classList.add('is-in')); });
    setTimeout(() => {
      el.classList.remove('is-in');
      setTimeout(() => el.remove(), 500);
    }, 4000);
  }
  window.VBR.toast = toast;

  /* ── Copy utility ── */
  window.copyText = function (text) {
    navigator.clipboard.writeText(text).then(() => toast('Copiado al portapapeles', 'success'));
  };

  /* ── Splash ── */
  function initSplash() {
    const splash = $('[data-splash]');
    if (!splash) return;
    const hide = () => splash.classList.add('is-out');
    if (document.readyState === 'complete') setTimeout(hide, 150);
    else window.addEventListener('load', () => setTimeout(hide, 150));
    setTimeout(hide, 2200);
  }

  /* ── Nav ── */
  function initNav() {
    const nav = $('#nav');
    if (!nav) return;
    const update = () => nav.classList.toggle('is-scrolled', scrollY > 40);
    update();
    window.addEventListener('scroll', update, { passive: true });

    // Active link
    const path = location.pathname;
    $$('.nav-link').forEach(a => { if (a.getAttribute('href') === path) a.classList.add('active'); });
    $$('.ab-tab[data-match]').forEach(a => { if (new RegExp(a.dataset.match).test(path)) a.classList.add('active'); });

    // Estado de sesión
    const loginBtn = $('#nav-login-btn');
    const registerBtn = $('#nav-register-btn');
    const mobileLoginBtn = $('#nav-mobile-login-btn');
    peekUser().then(u => {
      if (!u) return;
      const name = (u.name || '').split(' ')[0] || (u.email || '').split('@')[0] || 'Usuario';
      const role = u.role || 'user';
      if (loginBtn) { loginBtn.href = '/dashboard.html'; loginBtn.setAttribute('aria-label', 'Mi cuenta: ' + name); if (loginBtn.classList.contains('ab-circle')) { loginBtn.textContent = name.charAt(0).toUpperCase(); loginBtn.classList.add('has-user'); } else { loginBtn.textContent = name; } }
      if (registerBtn) {
        if (role === 'admin') { registerBtn.textContent = 'Admin Panel'; registerBtn.href = '/admin.html'; }
        else { registerBtn.textContent = 'Mis Reservas'; registerBtn.href = '/dashboard.html'; }
      }
      if (mobileLoginBtn) {
        if (role === 'admin') { mobileLoginBtn.innerHTML = '🛠️ Panel Admin'; mobileLoginBtn.href = '/admin.html'; }
        else { mobileLoginBtn.textContent = '👤 ' + name; mobileLoginBtn.href = '/dashboard.html'; }
      }
    });
  }

  /* ── Menú desplegable (hamburguesa) ── */
  function initHamburger() {
    const btn = $('#hamburger');
    const menu = $('#nav-menu');
    if (!btn || !menu) return;
    const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); btn.classList.remove('is-open'); };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = menu.hidden;
      menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); btn.classList.toggle('is-open', open);
    });
    document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) close(); });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || menu.hidden) return;
      close();
      btn.focus();
    });
    $$('a', menu).forEach(a => a.addEventListener('click', close));
  }

  /* ── Scroll progress ── */
  function initScrollProgress() {
    const bar = $('[data-scroll-progress]');
    if (!bar) return;
    let raf = null;
    function update() {
      const max = document.documentElement.scrollHeight - innerHeight;
      bar.style.transform = `scaleX(${max > 0 ? scrollY / max : 0})`;
      raf = null;
    }
    window.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(update); }, { passive: true });
  }

  /* ── Reveal on scroll ──
     Also re-scans for [data-reveal] elements added later (e.g. cards rendered
     after an async fetch) and force-reveals everything after a short grace
     period, so content can never get stuck invisible if IntersectionObserver
     doesn't fire for some reason (unsupported browser, webview quirks, etc). */
  const revealIO = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('is-revealed'); revealIO.unobserve(e.target); } });
  }, { threshold: 0.05, rootMargin: '0px 0px -3% 0px' });

  // Observa cualquier [data-reveal] nuevo con el MISMO observer compartido — llamar
  // después de inyectar tarjetas/listas por fetch (ej. tras un innerHTML de resultados).
  function observeReveals() {
    $$('[data-reveal]:not(.is-revealed)').forEach(el => revealIO.observe(el));
  }
  window.VBR_observeReveals = observeReveals;

  function initReveals() {
    observeReveals();
    const rescan = setInterval(observeReveals, 500);
    setTimeout(() => {
      clearInterval(rescan);
      $$('[data-reveal]:not(.is-revealed)').forEach(el => el.classList.add('is-revealed'));
    }, 2500);
  }

  /* ── Count-up ── */
  function initCountUp() {
    $$('[data-count-to]').forEach(el => {
      const target = parseFloat(el.dataset.countTo);
      const isDecimal = String(target).includes('.');
      const io = new IntersectionObserver(entries => {
        entries.forEach(e => {
          if (!e.isIntersecting) return;
          io.unobserve(e.target);
          const start = performance.now();
          const dur = 1400;
          (function frame(now) {
            const t = Math.min((now - start) / dur, 1);
            const ease = 1 - Math.pow(1 - t, 3);
            el.textContent = isDecimal ? (target * ease).toFixed(1) : Math.round(target * ease);
            if (t < 1) requestAnimationFrame(frame);
          })(start);
        });
      }, { threshold: 0.5 });
      io.observe(el);
    });
  }

  /* ── Marquee ──
     El ancho real del track cambia una vez cargan las tipografías (Fraunces/Inter),
     así que medirlo de inmediato en DOMContentLoaded da un valor obsoleto y provoca
     un salto/tirón visible cada vez que el recorrido vuelve al inicio. Se mide tras
     document.fonts.ready (con reintento si la API no existe) y se recalcula en resize. */
  function initMarquee() {
    const track = $('#marquee-track');
    if (!track) return;
    const clone = track.cloneNode(true);
    clone.removeAttribute('id');
    clone.setAttribute('aria-hidden', 'true');
    $$('a', clone).forEach(a => a.setAttribute('tabindex', '-1'));
    track.parentNode.appendChild(clone);

    let distance = track.scrollWidth;
    let pos = 0;
    const speed = 55;
    let last = performance.now();

    function remeasure() { distance = track.scrollWidth; }
    if (document.fonts?.ready) document.fonts.ready.then(remeasure);
    window.addEventListener('resize', remeasure);

    (function tick(now) {
      const dt = (now - last) / 1000;
      last = now;
      pos -= speed * dt;
      if (pos <= -distance) pos += distance;
      track.style.transform = `translate3d(${pos}px,0,0)`;
      clone.style.transform = `translate3d(${pos + distance}px,0,0)`;
      requestAnimationFrame(tick);
    })(last);
  }

  /* ── Portada de video en tarjetas: varios videos pesan decenas de MB, así que en
     vez de reproducirlos apenas cargan (autoplay), se muestra un cuadro capturado
     del propio video, cacheado en localStorage para no repetir la descarga parcial
     en cada visita. Mismo mecanismo que usa ventas.html. ── */
  const CARD_POSTER_CACHE_PREFIX = 'vbr_poster_';
  function getCachedCardPoster(src) { try { return localStorage.getItem(CARD_POSTER_CACHE_PREFIX + src); } catch (e) { return null; } }
  function setCachedCardPoster(src, dataUrl) { try { localStorage.setItem(CARD_POSTER_CACHE_PREFIX + src, dataUrl); } catch (e) { /* storage llena o bloqueada */ } }
  function waitCardFrame() {
    return new Promise(r => {
      let done = false;
      const finish = () => { if (!done) { done = true; r(); } };
      requestAnimationFrame(() => requestAnimationFrame(finish));
      setTimeout(finish, 300);
    });
  }
  async function captureCardPoster(wrap) {
    const src = wrap.dataset.videoSrc;
    const img = wrap.querySelector('.card-video-poster');
    if (!src || !img) return;
    const cached = getCachedCardPoster(src);
    if (cached) { img.src = cached; return; }
    const vid = document.createElement('video');
    vid.muted = true; vid.playsInline = true; vid.preload = 'metadata'; vid.src = src;
    try {
      await new Promise((resolve, reject) => {
        vid.addEventListener('loadedmetadata', resolve, { once: true });
        vid.addEventListener('error', reject, { once: true });
      });
      await new Promise((resolve, reject) => {
        vid.addEventListener('seeked', resolve, { once: true });
        vid.addEventListener('error', reject, { once: true });
        vid.currentTime = Math.min(0.5, vid.duration || 0.5);
      });
      await waitCardFrame();
      const canvas = document.createElement('canvas');
      canvas.width = vid.videoWidth;
      canvas.height = vid.videoHeight;
      canvas.getContext('2d').drawImage(vid, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      img.src = dataUrl;
      setCachedCardPoster(src, dataUrl);
    } catch (e) { /* se deja el fondo por defecto */ }
    vid.removeAttribute('src'); vid.load();
  }
  // Cola secuencial: el cuadro del video solo se captura cuando su portada entra en vista (con un
  // margen), así no se pide ni se cancela ningún video que el visitante nunca llega a ver.
  const posterQueue = [];
  let posterBusy = false;
  async function drainPosters() {
    if (posterBusy) return;
    posterBusy = true;
    while (posterQueue.length) await captureCardPoster(posterQueue.shift());
    posterBusy = false;
  }
  const posterIO = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(entries => {
        entries.forEach(e => {
          if (!e.isIntersecting) return;
          posterIO.unobserve(e.target);
          posterQueue.push(e.target);
        });
        drainPosters();
      }, { rootMargin: '200px 0px' })
    : null;
  function generateCardVideoPosters(container) {
    [...(container || document).querySelectorAll('.card-video-wrap:not([data-poster-seen])')].forEach(w => {
      w.dataset.posterSeen = '1';
      if (posterIO) posterIO.observe(w); else posterQueue.push(w);
    });
    if (!posterIO) drainPosters();
  }
  window.VBR.generateCardVideoPosters = generateCardVideoPosters;

  /* ── Preview del video en la tarjeta: al pulsar ▶ se reproduce sin audio dentro de
     la misma tarjeta (en bucle). Va en fase de captura para que el clic no dispare la
     navegación a la ficha. Clic en el video ya reproduciéndose sí abre la ficha. ── */
  document.addEventListener('click', e => {
    const wrap = e.target.closest && e.target.closest('.card-video-wrap');
    if (!wrap || !wrap.dataset.videoSrc) return;
    const play = wrap.querySelector('.card-video-play');
    // Con el video ya reproduciéndose, el clic cae en la tarjeta (abre la ficha).
    const existing = wrap.querySelector('video');
    if (existing && !existing.paused) return;
    e.stopPropagation();
    e.preventDefault();
    document.querySelectorAll('.card-video-wrap video').forEach(v => v.pause());
    let vid = existing;
    if (!vid) {
      vid = document.createElement('video');
      vid.className = 'card-video-poster';
      vid.muted = true; vid.defaultMuted = true; vid.loop = true; vid.playsInline = true;
      vid.setAttribute('muted', ''); vid.setAttribute('playsinline', '');
      vid.preload = 'auto';
      vid.src = wrap.dataset.videoSrc;
      const poster = wrap.querySelector('.card-video-poster');
      if (poster && poster.src) vid.poster = poster.src;
      wrap.appendChild(vid);
      const img = wrap.querySelector('img.card-video-poster');
      if (img) img.style.display = 'none';
    }
    if (play) play.style.display = 'none';
    vid.play().catch(() => { if (play) play.style.display = ''; });
  }, true);

  /* ── Carrusel de fotos en la tarjeta: flechas y deslizar (touch) sin abrir la ficha ── */
  function goToCardSlide(card, dir) {
    const track = card.querySelector('.card-track');
    if (!track) return;
    const n = track.children.length;
    const i = (((parseInt(track.dataset.i, 10) || 0) + dir) % n + n) % n;
    track.dataset.i = i;
    track.style.transform = `translateX(-${i * 100}%)`;
    card.querySelectorAll('.card-dot').forEach((d, k) => d.classList.toggle('active', k === i));
    const count = card.querySelector('.card-count');
    if (count) count.textContent = (i + 1) + ' / ' + n;
    card.querySelectorAll('video').forEach(v => v.pause());
    loadCardSlide(card, i); loadCardSlide(card, i + 1);
    generateCardVideoPosters(card);
  }
  // Las fotos extra del carrusel llevan data-src: solo se descargan cuando la tarjeta se usa (flecha,
  // deslizar, pasar el ratón o enfocar) y se precarga la siguiente. La portada carga de inmediato.
  function loadCardSlide(card, i) {
    const slides = card.querySelectorAll('.card-slide');
    if (!slides.length) return;
    const img = slides[((i % slides.length) + slides.length) % slides.length].querySelector('img[data-src]');
    if (!img) return;
    img.src = img.dataset.src;
    img.removeAttribute('data-src');
  }
  ['pointerover', 'touchstart', 'focusin'].forEach(ev => document.addEventListener(ev, e => {
    const card = e.target.closest && e.target.closest('.card');
    if (card && card.querySelector('img[data-src]')) loadCardSlide(card, 1);
  }, { passive: true }));
  let cardSwipeAt = 0;
  document.addEventListener('click', e => {
    const arrow = e.target.closest && e.target.closest('.card-arrow');
    const swiped = Date.now() - cardSwipeAt < 400 && e.target.closest && e.target.closest('.card-track');
    if (!arrow && !swiped) return;
    e.stopPropagation();
    e.preventDefault();
    if (arrow) goToCardSlide(arrow.closest('.card'), arrow.classList.contains('card-arrow-next') ? 1 : -1);
  }, true);
  let touchStart = null;
  document.addEventListener('touchstart', e => {
    const track = e.target.closest && e.target.closest('.card-track');
    touchStart = track ? { x: e.touches[0].clientX, y: e.touches[0].clientY, card: track.closest('.card') } : null;
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (!touchStart) return;
    const dx = e.changedTouches[0].clientX - touchStart.x;
    const dy = e.changedTouches[0].clientY - touchStart.y;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
      cardSwipeAt = Date.now();
      goToCardSlide(touchStart.card, dx < 0 ? 1 : -1);
    }
    touchStart = null;
  }, { passive: true });

  /* ── Boat card builder ── */
  const BLANK_PX = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  function buildBoatCard(boat) {
    const imgs = Array.isArray(boat.images) ? boat.images : JSON.parse(boat.images || '[]');
    const src = imgs[0] || 'https://images.unsplash.com/photo-1544551763-46a013bb70d5?w=800&q=70';
    const isVid = /\.(mp4|webm|mov)$/i.test(src);
    const media = isVid
      ? `<div class="card-video-wrap" data-video-src="${esc(src)}"><img class="card-video-poster" alt="${esc(boat.name)}" /><div class="card-video-play">▶</div></div>`
      : `<img src="${esc(src)}" alt="${esc(boat.name)}" loading="lazy" />`;
    const dayBased = !!(boat.pricing_scheme && boat.pricing_scheme.type === 'day_based');
    // Carrusel: la portada (foto o video) + el resto de las fotos de la galería.
    const extraPhotos = imgs.slice(1).filter(p => !/\.(mp4|webm|mov)$/i.test(p));
    const slides = [media, ...extraPhotos.map(p => `<img src="${BLANK_PX}" data-src="${esc(p)}" alt="${esc(boat.name)}" loading="lazy" draggable="false" />`)];
    const carousel = slides.length > 1
      ? `<div class="card-track" data-i="0">${slides.map(s => `<div class="card-slide">${s}</div>`).join('')}</div>
          <button type="button" class="card-arrow card-arrow-prev" aria-label="Foto anterior">‹</button>
          <button type="button" class="card-arrow card-arrow-next" aria-label="Foto siguiente">›</button>
          <div class="card-dots">${slides.length > 7 ? `<span class="card-count">1 / ${slides.length}</span>` : slides.map((_, i) => `<span class="card-dot${i ? '' : ' active'}"></span>`).join('')}</div>`
      : media;
    const badge = boat.featured ? '<span class="card-badge featured">⭐ Destacado</span>' : '';
    return `
      <article class="card" data-href="/embarcacion/${encodeURIComponent(boat.slug)}" data-reveal>
        <div class="card-img">
          ${carousel}
          ${badge}
          <div class="card-location">📍 ${esc(boat.location)}</div>
        </div>
        <div class="card-body">
          <h3 class="card-name"><a href="/embarcacion/${encodeURIComponent(boat.slug)}" style="color:inherit;text-decoration:none;">${esc(boat.name)}</a></h3>
          <div class="card-desc">${esc(boat.short_description || '')}</div>
          <div class="card-meta">
            <div class="card-specs">
              <span class="card-spec">👥 ${boat.capacity} pers.</span>
              ${boat.length_ft ? `<span class="card-spec">⛵ ${boat.length_ft} ft</span>` : ''}
            </div>
            <div class="card-price">
              <div class="card-price-amount">$${Number(dayBased ? Math.min(...Object.values(boat.pricing_scheme.prices)) : boat.price_per_day).toLocaleString()}</div>
              <div class="card-price-unit">${dayBased ? 'USD / desde' : 'USD / día'}</div>
            </div>
          </div>
        </div>
      </article>`;
  }
  window.VBR.buildBoatCard = buildBoatCard;
  // Clic en una tarjeta con data-href: abre la ficha (sustituye al onclick en línea)
  document.addEventListener('click', e => {
    const card = e.target.closest && e.target.closest('.card[data-href]');
    if (card) location.href = card.dataset.href;
  });

  /* ── Featured boats ── */
  function initFeaturedBoats() {
    const grid = $('#featured-boats');
    if (!grid) return;
    api('/boats/featured').then(boats => {
      if (!Array.isArray(boats) || !boats.length) { grid.innerHTML = '<p class="text-muted">No hay embarcaciones disponibles.</p>'; return; }
      grid.innerHTML = boats.slice(0, 6).map(buildBoatCard).join('');
      generateCardVideoPosters(grid);
      initReveals();
    }).catch(() => { grid.innerHTML = '<p class="text-muted">Error cargando embarcaciones.</p>'; });
  }

  /* ── Chatbot ── */
  function initChatbot() {
    const toggle = $('#chatbot-toggle');
    const panel  = $('#chatbot-panel');
    const body   = $('#chatbot-body');
    const faqs   = $('#chatbot-faqs');
    if (!toggle || !panel) return;

    toggle.addEventListener('click', () => {
      const open = panel.classList.toggle('is-open');
      toggle.classList.toggle('is-open', open);
      toggle.textContent = open ? '✕' : '💬';
      if (open && body) body.scrollTop = body.scrollHeight;
    });

    if (faqs) {
      faqs.querySelectorAll('.chatbot-faq-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const q = btn.dataset.q;
          const a = btn.dataset.a;

          // User bubble
          const uMsg = document.createElement('div');
          uMsg.className = 'chatbot-msg user';
          uMsg.textContent = q;
          body.appendChild(uMsg);

          // Typing indicator
          const typing = document.createElement('div');
          typing.className = 'chatbot-msg bot';
          typing.textContent = '...';
          body.appendChild(typing);
          body.scrollTop = body.scrollHeight;

          setTimeout(() => {
            typing.textContent = a;
            body.scrollTop = body.scrollHeight;
          }, 600);

          // Hide FAQ buttons after first interaction
          faqs.style.display = 'none';

          // Show reset link
          const reset = document.createElement('button');
          reset.className = 'chatbot-faq-btn';
          reset.textContent = '← Ver más preguntas';
          reset.style.marginTop = '0.5rem';
          reset.addEventListener('click', () => {
            faqs.style.display = '';
            reset.remove();
          });
          body.after(reset);
        });
      });
    }
  }

  /* ── Accesibilidad de ventanas modales (reserva, galería, panel, reprogramación) ──
     Al abrirse (clase is-open): role=dialog + aria-modal con nombre, el foco entra en la ventana y
     queda atrapado con Tab / Mayús+Tab, Esc la cierra y, al cerrarse, el foco vuelve al botón que
     la abrió. Funciona con cualquier .modal-overlay / .lightbox-overlay, también las creadas luego. */
  function initModalA11y() {
    const SEL = '.modal-overlay, .lightbox-overlay';
    const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    let uid = 0, active = null, opener = null;
    const visible = el => el.getClientRects().length > 0 && !el.closest('[hidden]') && getComputedStyle(el).visibility !== 'hidden';
    const focusables = root => $$(FOCUSABLE, root).filter(visible);

    function label(o) {
      if (!o.getAttribute('role')) o.setAttribute('role', 'dialog');
      if (!o.getAttribute('aria-modal')) o.setAttribute('aria-modal', 'true');
      if (o.getAttribute('aria-label') || o.getAttribute('aria-labelledby')) return;
      const title = $('.modal-title, h2, h3', o);
      if (title) { if (!title.id) title.id = 'dlg-title-' + (++uid); o.setAttribute('aria-labelledby', title.id); }
      else o.setAttribute('aria-label', o.classList.contains('lightbox-overlay') ? 'Galería de fotos' : 'Ventana de diálogo');
    }
    function onOpen(o) {
      label(o);
      active = o;
      if (!o.contains(document.activeElement)) opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : opener;
      const panel = $('.modal', o);
      if (panel) panel.setAttribute('tabindex', '-1');
      const target = panel || $('.lightbox-close', o) || focusables(o)[0];
      if (target) target.focus({ preventScroll: true });
    }
    function onClose(o) {
      if (active !== o) return;
      active = null;
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
      opener = null;
    }
    function watch(o) {
      if (o._a11y) return;
      o._a11y = true;
      label(o);
      let was = o.classList.contains('is-open');
      new MutationObserver(() => {
        const now = o.classList.contains('is-open');
        if (now === was) return;
        was = now;
        if (now) onOpen(o); else onClose(o);
      }).observe(o, { attributes: true, attributeFilter: ['class'] });
      if (was) onOpen(o);
    }
    $$(SEL).forEach(watch);
    new MutationObserver(() => $$(SEL).forEach(watch)).observe(document.body, { childList: true });

    document.addEventListener('keydown', e => {
      if (!active || !active.classList.contains('is-open')) return;
      if (e.key === 'Escape' && active.classList.contains('modal-overlay')) {
        const closeBtn = $('.modal-close, [data-close], [data-action="close"]', active);
        if (closeBtn) { e.preventDefault(); closeBtn.click(); }
        return;
      }
      if (e.key !== 'Tab') return;
      const list = focusables(active);
      const panel = $('.modal', active);
      if (!list.length) { e.preventDefault(); if (panel) panel.focus(); return; }
      const first = list[0], last = list[list.length - 1], cur = document.activeElement;
      if (e.shiftKey && (cur === first || cur === panel || !active.contains(cur))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (cur === last || !active.contains(cur))) { e.preventDefault(); first.focus(); }
    });
  }

  /* ── Init ── */
  document.addEventListener('DOMContentLoaded', () => {
    safe(initSplash, 'splash');
    safe(initNav, 'nav');
    safe(initHamburger, 'hamburger');
    safe(initModalA11y, 'modalA11y');
    safe(initScrollProgress, 'scrollProgress');
    safe(initReveals, 'reveals');
    safe(initCountUp, 'countUp');
    safe(initMarquee, 'marquee');
    safe(initFeaturedBoats, 'featuredBoats');
    safe(initChatbot, 'chatbot');
  });

})();
