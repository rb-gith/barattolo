/* Barattolo — a jar for two.
   Notes are locked on the phone (AES-GCM, key shared only through the pairing QR code)
   and wait up to 12 hours in a public ntfy.sh mailbox until the other jar is opened. */
(() => {
  'use strict';
  const { Engine, Bodies, Body, Composite, Query, Constraint } = Matter;
  const NTFY = 'https://ntfy.sh/';
  const K_DATA = 'barattolo-v1', K_PAIR = 'barattolo-pair', K_LANG = 'barattolo-lang';
  const MAX_MSG = 3900;               // ntfy turns messages over 4,096 bytes into attachments
  const $ = s => document.querySelector(s);
  const wait = ms => new Promise(res => setTimeout(res, ms));
  const rid = (n = 10) => { const a = crypto.getRandomValues(new Uint8Array(n)); return Array.from(a, b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join(''); };
  const cap = (el, id) => { try { el.setPointerCapture(id); } catch (e) {} };
  const esc = s =>String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- language ----------
  let lang = 'en';
  try { const s = localStorage.getItem(K_LANG); lang = s === 'it' || s === 'en' ? s : ((navigator.language || '').toLowerCase().startsWith('it') ? 'it' : 'en'); } catch (e) {}
  function t(k, v) {
    let s = (LANG[lang] && LANG[lang][k] != null) ? LANG[lang][k] : (LANG.en[k] != null ? LANG.en[k] : k);
    if (v) for (const [a, b] of Object.entries(v)) s = s.split('{' + a + '}').join(b);
    return s;
  }
  function applyLang() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-t]').forEach(el => { el.textContent = t(el.dataset.t); });
    document.querySelectorAll('[data-tp]').forEach(el => { el.placeholder = t(el.dataset.tp); });
    updateHint(); updateMenu();
  }
  function fmtWhen(ts) {
    const d = new Date(ts);
    return `${DAYS[lang][d.getDay()]} ${d.getDate()} ${MONTHS[lang][d.getMonth()]} · ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  // ---------- notes ----------
  const TYPES = {
    love:  { paper: '#f7c9d4', out: '#eeb3c2', ink: '#86203f' },
    think: { paper: '#ddd3f7', out: '#c9bcef', ink: '#46368a' },
    luck:  { paper: '#cdeedc', out: '#b3e2c8', ink: '#1f5f46' },
    fight: { paper: '#f9dfaa', out: '#f1cd86', ink: '#86560f' },
    hand:  { paper: '#f4eddc', out: '#e7dcc2', ink: '#24408e' }
  };
  const INKS = ['#24408e', '#b3263e', '#2f6b4f', '#3a3530'];
  const PAPERS = [
    { paper: '#f4eddc', out: '#e7dcc2' }, { paper: '#f7c9d4', out: '#eeb3c2' }, { paper: '#ddd3f7', out: '#c9bcef' },
    { paper: '#cdeedc', out: '#b3e2c8' }, { paper: '#f9dfaa', out: '#f1cd86' }
  ];
  const paperOf = n => n.type === 'hand' ? PAPERS[n.pp || 0].paper : TYPES[n.type].paper;
  const outOf = n => n.type === 'hand' ? PAPERS[n.pp || 0].out : TYPES[n.type].out;

  // A drawing is kept as whole numbers: [ink, width‰, x0, y0, dx1, dy1, …] on a 0–1000 sheet.
  function decodeStroke(s) {
    const pts = []; let x = s[2], y = s[3]; pts.push([x, y]);
    for (let i = 4; i + 1 < s.length; i += 2) { x += s[i]; y += s[i + 1]; pts.push([x, y]); }
    return pts;
  }
  function encodeStroke(ink, w, pts) {
    const out = [ink, w, pts[0][0], pts[0][1]];
    for (let i = 1; i < pts.length; i++) out.push(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return out;
  }
  function simplifyStrokes(list) {
    return list.map(s => {
      const p = decodeStroke(s);
      if (p.length < 4) return s;
      const keep = p.filter((pt, i) => i === 0 || i === p.length - 1 || i % 2 === 0);
      return encodeStroke(s[0], s[1], keep);
    });
  }
  function strokePath(pts) {
    if (pts.length === 1) return `M${pts[0][0]} ${pts[0][1]}l.1 0`;
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += `Q${pts[i][0]} ${pts[i][1]} ${mx} ${my}`;
    }
    const l = pts[pts.length - 1];
    return d + `L${l[0]} ${l[1]}`;
  }
  // only numbers and our own colours go into this SVG
  function inkSvg(strokes) {
    return '<svg class="ink" viewBox="0 0 1000 1000" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
      strokes.map(s => `<path d="${strokePath(decodeStroke(s))}" stroke="${INKS[s[0]]}" stroke-width="${s[1]}"/>`).join('') + '</svg>';
  }

  // Anything read from the mailbox or a backup is cleaned down to known fields.
  const isInt = v => Number.isInteger(v);
  function cleanStrokes(s) {
    if (!Array.isArray(s)) return null;
    const out = s.slice(0, 300).filter(st => Array.isArray(st) && st.length >= 4 && st.length % 2 === 0 && st.length <= 4002 && st.every(isInt)
      && st[0] >= 0 && st[0] < INKS.length && st[1] >= 2 && st[1] <= 60)
      .map(st => {
        const pts = decodeStroke(st).map(([x, y]) => [Math.max(0, Math.min(1000, x)), Math.max(0, Math.min(1000, y))]);
        return encodeStroke(st[0], st[1], pts);
      });
    return out.length ? out : null;
  }
  function cleanNote(r, stored) {
    if (!r || typeof r !== 'object') return null;
    const type = r.type || r.t;
    if (!TYPES[type]) return null;
    let ts = Number(r.ts);
    if (!isFinite(ts) || ts <= 0) ts = Date.now();
    if (!stored) ts = Math.min(ts, Date.now() + 60000);
    const n = { id: (typeof r.id === 'string' && r.id.length <= 20) ? r.id : rid(), type, ts, unread: stored ? !!r.unread : true };
    if (stored && typeof r.from === 'string') n.from = r.from.slice(0, 24);
    if (type === 'hand') {
      const pp = Number(r.pp);
      n.pp = isInt(pp) && pp >= 0 && pp < PAPERS.length ? pp : 0;
      n.s = cleanStrokes(r.s);
      if (!n.s) return null;
    }
    return n;
  }

  // ---------- saved on the phone ----------
  let data = { notes: [], mem: [], seen: [], lastTime: 0 };
  let pair = null;      // { k: key, t: mailbox, me, partner, name, since }
  try {
    const d = JSON.parse(localStorage.getItem(K_DATA) || 'null');
    if (d) {
      data.notes = (d.notes || []).map(n => cleanNote(n, true)).filter(Boolean);
      data.mem = (d.mem || []).map(cleanJar).filter(Boolean);
      data.seen = Array.isArray(d.seen) ? d.seen.filter(x => typeof x === 'string').slice(-300) : [];
      data.lastTime = Number(d.lastTime) || 0;
    }
  } catch (e) {}
  try {
    const p = JSON.parse(localStorage.getItem(K_PAIR) || 'null');
    if (p && typeof p.k === 'string' && /^[\w-]{1,64}$/.test(p.t || '') && p.me && p.partner) pair = p;
  } catch (e) {}
  function cleanJar(j) {
    if (!j || typeof j !== 'object') return null;
    const notes = (j.notes || []).map(n => cleanNote(n, true)).filter(Boolean);
    notes.forEach(n => { n.unread = false; });
    return { id: typeof j.id === 'string' ? j.id.slice(0, 20) : rid(), label: String(j.label || '').slice(0, 20) || '…', ts: Number(j.ts) || Date.now(), notes };
  }
  let persisted = false;
  function save() {
    try { localStorage.setItem(K_DATA, JSON.stringify(data)); }
    catch (e) { showToast(t('saveFail')); }
    if (!persisted && navigator.storage && navigator.storage.persist) { persisted = true; navigator.storage.persist().catch(() => {}); }
  }
  function savePair() {
    try { if (pair) localStorage.setItem(K_PAIR, JSON.stringify(pair)); else localStorage.removeItem(K_PAIR); } catch (e) { showToast(t('saveFail')); }
  }

  // ---------- the look ----------
  const LK = {
    tint: [150, 180, 190], tintA: 0.12, line: 'rgba(70,95,110,.5)', lineSoft: 'rgba(70,95,110,.22)', wide: 'rgba(110,140,155,.13)',
    hl: '255,255,255', hlA: 0.9, shadeSide: 'rgba(60,80,100,.07)',
    shadow: 'rgba(90,60,25,.32)', glow: '232,169,58', spark: '#e0a030', backWash: 'rgba(250,244,232,.38)'
  };

  // ---------- canvas and physics ----------
  const canvas = $('#scene');
  const ctx = canvas.getContext('2d');
  const panel = $('#panel');
  let W = 0, H = 0, dpr = 1, G = null, panelTopCache = 0;
  const engine = Engine.create({ positionIterations: 10, velocityIterations: 8, constraintIterations: 4 });
  engine.gravity.scale = 0.0011;
  let walls = [], lidWall = null;
  const bodies = [];
  let lidOpen = false, lidT = 0, drag = null, readerOpen = false, exitBlockedUntil = 0;
  let emptyMode = null, tipA = 0, emptyT = 0, tipDrag = null;
  const flights = [], sparkles = [];

  function layout() {
    W = innerWidth; H = innerHeight; dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const pr = panel.getBoundingClientRect();
    if (!panel.hidden && pr.height) panelTopCache = pr.top;
    const panelTop = panelTopCache || H - 200;
    const topMin = 180;
    const avail = Math.max(170, panelTop - 34 - topMin);
    const jw = Math.min(W * 0.6, 260);
    const jh = Math.min(avail, jw * 1.42);
    const nh = 24, sh = jw * 0.17, mw = jw * 0.7, r = 30;
    const y0 = topMin + (avail - jh) / 2, yb = y0 + jh;
    G = { cx: W / 2, jw, jh, nh, sh, mw, r, y0, ys: y0 + sh, yb, lidY: y0 - nh + 12 };
    buildWalls();
    bodies.forEach(b => { if (!insideJar(b.position, 4)) Body.setPosition(b, randomInside()); });
  }
  function seg(x1, y1, x2, y2, up = false, T = 80) {
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy);
    let nx = -dy / L, ny = dx / L;
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, midY = (G.y0 + G.yb) / 2;
    if ((mx + nx - G.cx) ** 2 + (my + ny - midY) ** 2 < (mx - G.cx) ** 2 + (my - midY) ** 2) { nx = -nx; ny = -ny; }
    if (up) { nx = 0; ny = -1; }
    return Bodies.rectangle(mx + nx * T / 2, my + ny * T / 2, L + 10, T, { isStatic: true, angle: Math.atan2(dy, dx), friction: 0.5, restitution: 0.05 });
  }
  function buildWalls() {
    Composite.remove(engine.world, walls); if (lidWall) Composite.remove(engine.world, lidWall);
    const { cx, jw, mw, nh, y0, ys, yb, r } = G;
    const L = cx - jw / 2, R = cx + jw / 2, ml = cx - mw / 2, mr = cx + mw / 2, top = y0 - nh;
    walls = [
      seg(ml, top - 30, ml, y0), seg(ml, y0, L, ys), seg(L, ys, L, yb - r), seg(L, yb - r, L + r * 0.3, yb - r * 0.3),
      seg(L + r * 0.3, yb - r * 0.3, L + r, yb), seg(L + r, yb, R - r, yb), seg(R - r, yb, R - r * 0.3, yb - r * 0.3),
      seg(R - r * 0.3, yb - r * 0.3, R, yb - r), seg(R, yb - r, R, ys), seg(R, ys, mr, y0), seg(mr, y0, mr, top - 30)
    ];
    Composite.add(engine.world, walls);
    lidWall = seg(mr, G.lidY, ml, G.lidY, true, 120);
    if (!lidOpen) Composite.add(engine.world, lidWall);
  }
  const insideJar = (p, pad = 0) => p.x > G.cx - G.jw / 2 + pad && p.x < G.cx + G.jw / 2 - pad && p.y > G.y0 - G.nh + pad && p.y < G.yb - pad;
  const randomInside = () => ({ x: G.cx + (Math.random() - 0.5) * (G.jw - 70), y: G.ys + 20 + Math.random() * Math.max(10, G.yb - G.ys - 60) });
  function clampToJar(p) {
    const { cx, jw, mw, y0, ys, yb } = G;
    let x = p.x, y = Math.min(p.y, yb - 16);
    const freeAbove = lidOpen && lidT > 0.6;
    if (!freeAbove) y = Math.max(y, G.lidY + 18);
    if (freeAbove && y < G.lidY - 10) return { x, y };
    let half;
    if (y < y0) half = mw / 2 - 16;
    else if (y < ys) half = mw / 2 + (jw / 2 - mw / 2) * (y - y0) / (ys - y0) - 16;
    else half = jw / 2 - 16;
    return { x: Math.max(cx - half, Math.min(cx + half, x)), y };
  }
  function addNote(note, pos, vel) {
    const b = Bodies.rectangle(pos.x, pos.y, 32, 32, {
      chamfer: { radius: 4 }, friction: 0.55, frictionStatic: 0.8, frictionAir: 0.018, restitution: 0.12, density: 0.0016,
      angle: (Math.random() - 0.5) * 1.6
    });
    b.note = note; b.z = Math.random();
    if (vel) Body.setVelocity(b, vel);
    bodies.push(b); Composite.add(engine.world, b);
    return b;
  }
  function removeNote(b) { const i = bodies.indexOf(b); if (i >= 0) bodies.splice(i, 1); Composite.remove(engine.world, b); }
  function refillJar() {
    [...bodies].forEach(removeNote);
    if (drag) { Composite.remove(engine.world, drag.c); drag = null; }
    data.notes.forEach(n => addNote(n, randomInside()));
  }

  // ---------- phone sensors ----------
  const gTarget = { x: 0, y: 1 }, gNow = { x: 0, y: 1 };
  let sensor = false, prevG = null;
  const shakeBtn = $('#shakeBtn');
  addEventListener('devicemotion', e => {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null) return;
    sensor = true; shakeBtn.hidden = true;
    let gx = -g.x / 9.81, gy = g.y / 9.81;
    const m = Math.hypot(gx, gy);
    if (m < 0.3) gy += 0.3 - m;
    gTarget.x = gx; gTarget.y = gy;
    const la = e.acceleration;
    let ax = 0, ay = 0;
    if (la && la.x != null) { ax = la.x; ay = la.y; }
    else if (prevG) { ax = (g.x - prevG.x) * 2; ay = (g.y - prevG.y) * 2; }
    prevG = { x: g.x, y: g.y };
    jolt(-ax, ay);
  });
  function jolt(fx, fy) {
    const mag = Math.hypot(fx, fy);
    if (mag < 2.5 || readerOpen) return;
    for (const b of bodies) {
      if (drag && drag.b === b) continue;
      Body.setVelocity(b, { x: b.velocity.x + fx * 0.13 * (0.8 + Math.random() * 0.4), y: b.velocity.y + fy * 0.13 * (0.8 + Math.random() * 0.4) });
      if (mag > 7) Body.setAngularVelocity(b, b.angularVelocity + (Math.random() - 0.5) * 0.012 * mag);
    }
    if (lidOpen && lidT > 0.8 && mag > 14 && fy < -6 && Math.random() < 0.35 && !emptyMode) {
      const near = bodies.filter(b => Math.abs(b.position.x - G.cx) < G.mw / 2 - 18)
        .sort((a, b) => (b.note.unread - a.note.unread) || (a.position.y - b.position.y));
      if (near[0]) Body.setVelocity(near[0], { x: near[0].velocity.x * 0.3, y: Math.min(near[0].velocity.y, -15) });
    }
  }
  setTimeout(() => { if (!sensor) shakeBtn.hidden = false; }, 1500);
  shakeBtn.addEventListener('click', () => {
    let n = 0;
    const iv = setInterval(() => { jolt((n % 2 ? 1 : -1) * (8 + Math.random() * 6), -18 - Math.random() * 10); if (++n > 7) clearInterval(iv); }, 70);
  });

  // ---------- lid ----------
  const easeOut = k => 1 - Math.pow(1 - k, 3);
  function lidRect() {
    const e = easeOut(lidT), w = G.mw + 16, bh = 20;
    return { x: G.cx + G.jw * 0.18 * e, y: G.y0 - G.nh + bh / 2 - 4 - 88 * e, w, bh, ry: 6, rot: -0.24 * e };
  }
  function hitLid(p) { const L = lidRect(); return Math.abs(p.x - L.x) < L.w / 2 + 14 && Math.abs(p.y - L.y) < L.bh / 2 + 22; }
  function toggleLid() {
    if (lidOpen) {
      const blocking = bodies.filter(b => b.position.y < G.lidY + 18);
      if (blocking.length) { blocking.forEach(b => Body.setVelocity(b, { x: 0, y: 6 })); return false; }
      lidOpen = false; Composite.add(engine.world, lidWall);
    } else { lidOpen = true; Composite.remove(engine.world, lidWall); }
    updateHint();
    return true;
  }

  // ---------- finger on the jar ----------
  canvas.addEventListener('pointerdown', e => {
    if (readerOpen) return;
    if (emptyMode) {
      if (emptyMode.done) return;
      tipDrag = { x: e.clientX, a: tipA, id: e.pointerId };
      cap(canvas, e.pointerId);
      return;
    }
    const p = { x: e.clientX, y: e.clientY };
    if (hitLid(p)) { toggleLid(); return; }
    let hit = Query.point(bodies, p)[0];
    if (!hit) {
      let best = 30;
      for (const b of bodies) { const d = Math.hypot(b.position.x - p.x, b.position.y - p.y); if (d < best) { best = d; hit = b; } }
    }
    if (!hit) return;
    const c = Constraint.create({ pointA: clampToJar(p), bodyB: hit, pointB: { x: p.x - hit.position.x, y: p.y - hit.position.y }, stiffness: 0.05, damping: 0.1, length: 0 });
    Composite.add(engine.world, c);
    drag = { b: hit, c, id: e.pointerId };
    cap(canvas, e.pointerId);
  });
  canvas.addEventListener('pointermove', e => {
    if (tipDrag && e.pointerId === tipDrag.id) { tipA = Math.max(0, Math.min(2.1, tipDrag.a + (e.clientX - tipDrag.x) / 130)); return; }
    if (!drag || e.pointerId !== drag.id) return;
    const q = clampToJar({ x: e.clientX, y: e.clientY });
    drag.c.pointA.x = q.x; drag.c.pointA.y = q.y;
  });
  const endDrag = e => {
    if (tipDrag && e.pointerId === tipDrag.id) { tipDrag = null; releaseTip(); return; }
    if (!drag || e.pointerId !== drag.id) return;
    Composite.remove(engine.world, drag.c); drag = null;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  // ---------- simulation ----------
  function step() {
    gNow.x += (gTarget.x - gNow.x) * 0.2; gNow.y += (gTarget.y - gNow.y) * 0.2;
    const tc = Math.cos(tipA), ts = Math.sin(tipA);
    engine.gravity.x = gNow.x * tc + gNow.y * ts; engine.gravity.y = -gNow.x * ts + gNow.y * tc;
    Engine.update(engine, 1000 / 60);
    lidT += ((lidOpen ? 1 : 0) - lidT) * 0.14;
    const gateClosed = readerOpen || performance.now() < exitBlockedUntil;
    const gateY = G.lidY + 4;
    let tookOne = false;
    for (const b of [...bodies]) {
      const v = b.velocity, s = Math.hypot(v.x, v.y);
      if (s > 26) Body.setVelocity(b, { x: v.x * 26 / s, y: v.y * 26 / s });
      if (!lidOpen && b.position.y < G.lidY + 10) {
        Body.setPosition(b, { x: b.position.x, y: G.lidY + 16 });
        Body.setVelocity(b, { x: v.x, y: Math.max(0, v.y) });
      }
      if (lidOpen && b.position.y < gateY) {
        if (emptyMode ? b.note.unread : (gateClosed || tookOne)) {
          Body.setPosition(b, { x: Math.max(G.cx - G.mw / 2 + 20, Math.min(G.cx + G.mw / 2 - 20, b.position.x)), y: gateY + 2 });
          Body.setVelocity(b, { x: v.x * 0.3, y: Math.max(0, v.y) * 0.3 });
          continue;
        }
        const outY = G.y0 - G.nh - (drag && drag.b === b ? 26 : 6);
        if (b.position.y < outY) { if (emptyMode) pourNote(b); else { tookOne = true; takeOut(b); } continue; }
      }
      if (!insideJar(b.position, -30) && !(lidOpen && b.position.y < G.y0)) Body.setPosition(b, randomInside());
    }
    emptyT += ((emptyMode ? 1 : 0) - emptyT) * 0.1;
    for (const f of flights) f.t += 1 / 36;
    for (let i = flights.length - 1; i >= 0; i--) {
      if (flights[i].t >= 1) { flights.splice(i, 1); if (emptyMode) { emptyMode.landed++; const L = LJ(); burst(L.x, L.y - 64, 3, 0.8); } }
    }
    if (emptyMode && !emptyMode.done && emptyMode.landed >= emptyMode.total) { emptyMode.done = true; setTimeout(finishPour, 450); }
    for (const s of sparkles) { s.x += s.vx; s.y += s.vy; s.vy += 0.03; s.life -= 0.018; }
    for (let i = sparkles.length - 1; i >= 0; i--) if (sparkles[i].life <= 0) sparkles.splice(i, 1);
    for (const b of bodies) if (b.note.unread && Math.random() < 0.006) burst(b.position.x, b.position.y, 2, 0.6);
  }
  function burst(x, y, n, sp = 1.6) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28, v = (0.4 + Math.random()) * sp;
      sparkles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.4, life: 1, r: 1.5 + Math.random() * 2 });
    }
  }

  // ---------- drawing ----------
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function jarPath(o = 0, bottom = G.yb) {
    const { cx, jw, mw, nh, y0, ys, r } = G;
    const L = cx - jw / 2 - o, R = cx + jw / 2 + o, ml = cx - mw / 2 - o, mr = cx + mw / 2 + o, rr = r + o;
    ctx.beginPath();
    ctx.moveTo(ml, y0 - nh); ctx.lineTo(ml, y0 - 2);
    ctx.bezierCurveTo(ml, y0 + 6, L, y0 + 4, L, ys + 6);
    ctx.lineTo(L, bottom - rr); ctx.quadraticCurveTo(L, bottom, L + rr, bottom);
    ctx.lineTo(R - rr, bottom); ctx.quadraticCurveTo(R, bottom, R, bottom - rr);
    ctx.lineTo(R, ys + 6); ctx.bezierCurveTo(R, y0 + 4, mr, y0 + 6, mr, y0 - 2);
    ctx.lineTo(mr, y0 - nh);
  }
  function drawShelf() {
    const top = G.yb + 12;
    const g = ctx.createLinearGradient(0, top - 26, 0, top + 30);
    g.addColorStop(0, 'rgba(214,186,140,0)'); g.addColorStop(0.45, 'rgba(214,186,140,.5)'); g.addColorStop(1, 'rgba(196,160,110,.6)');
    ctx.fillStyle = g; ctx.fillRect(0, top - 26, W, 56);
    ctx.fillStyle = 'rgba(196,160,110,.6)'; ctx.fillRect(0, top + 30, W, H - top - 30);
    ctx.strokeStyle = 'rgba(150,110,60,.16)'; ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      ctx.beginPath(); ctx.moveTo(0, top - 6 + i * 11);
      ctx.bezierCurveTo(W * 0.3, top - 9 + i * 11, W * 0.6, top - 2 + i * 11, W, top - 5 + i * 11); ctx.stroke();
    }
  }
  function drawJarBack(unread) {
    const { cx, jw, mw, nh, y0, ys, yb } = G;
    if (emptyT < 0.05) {
      ctx.save(); ctx.filter = 'blur(9px)'; ctx.fillStyle = LK.shadow;
      ctx.beginPath(); ctx.ellipse(cx + 6, yb + 14, jw * 0.54, 10, 0, 0, 6.28); ctx.fill(); ctx.restore();
    }
    if (unread > 0) {
      const glow = ctx.createRadialGradient(cx, yb - 40, 10, cx, yb - 40, jw * 0.9);
      glow.addColorStop(0, `rgba(${LK.glow},${Math.min(0.3, 0.05 + 0.04 * unread)})`); glow.addColorStop(1, `rgba(${LK.glow},0)`);
      ctx.fillStyle = glow; ctx.fillRect(cx - jw, y0 - 40, jw * 2, yb - y0 + 120);
    }
    jarPath(0, yb + 10);
    const [r, g, b] = LK.tint;
    const gb = ctx.createLinearGradient(cx - jw / 2, 0, cx + jw / 2, 0);
    gb.addColorStop(0, `rgba(${r},${g},${b},${LK.tintA * 1.6})`); gb.addColorStop(0.35, `rgba(${r},${g},${b},${LK.tintA * 0.35})`);
    gb.addColorStop(0.75, `rgba(${r},${g},${b},${LK.tintA * 0.5})`); gb.addColorStop(1, `rgba(${r},${g},${b},${LK.tintA * 1.5})`);
    ctx.fillStyle = gb; ctx.fill();
    ctx.strokeStyle = LK.lineSoft; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.ellipse(cx, ys + 2, jw / 2 - 3, 10, 0, Math.PI, 2 * Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, yb, jw / 2 - 6, 8, 0, Math.PI, 2 * Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, y0 - nh, mw / 2 + 2, 5, 0, Math.PI, 2 * Math.PI); ctx.stroke();
  }
  function drawJarFront() {
    const { cx, jw, mw, nh, y0, ys, yb } = G;
    const L = cx - jw / 2, R = cx + jw / 2;
    const hl = a => `rgba(${LK.hl},${a * LK.hlA})`;
    const bg = ctx.createLinearGradient(0, yb, 0, yb + 11);
    bg.addColorStop(0, hl(0.35)); bg.addColorStop(1, `rgba(${LK.tint.join(',')},${LK.tintA * 2.2})`);
    roundRect(L + 5, yb + 1, jw - 10, 9, 5); ctx.fillStyle = bg; ctx.fill();
    ctx.strokeStyle = hl(0.6); ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.ellipse(cx, yb, jw / 2 - 6, 8, 0, 0.12, Math.PI - 0.12); ctx.stroke();
    jarPath(0, yb + 10);
    const sg = ctx.createLinearGradient(cx + jw * 0.15, 0, R, 0);
    sg.addColorStop(0, 'rgba(0,0,0,0)'); sg.addColorStop(1, LK.shadeSide);
    ctx.fillStyle = sg; ctx.fill();
    jarPath(3, yb + 11); ctx.lineWidth = 6; ctx.strokeStyle = LK.wide; ctx.stroke();
    jarPath(5.5, yb + 12); ctx.lineWidth = 1.3; ctx.strokeStyle = LK.line; ctx.stroke();
    jarPath(0.5, yb + 10); ctx.lineWidth = 0.9; ctx.strokeStyle = LK.lineSoft; ctx.stroke();
    const lg = ctx.createLinearGradient(L + 10, 0, L + 24, 0);
    lg.addColorStop(0, hl(0)); lg.addColorStop(0.4, hl(0.42)); lg.addColorStop(1, hl(0));
    ctx.fillStyle = lg; roundRect(L + 9, ys + 12, 15, (yb - ys) * 0.74, 7); ctx.fill();
    ctx.fillStyle = hl(0.6); roundRect(L + 29, ys + 34, 2.6, (yb - ys) * 0.42, 1.3); ctx.fill();
    ctx.fillStyle = hl(0.35); roundRect(R - 17, ys + 20, 4, (yb - ys) * 0.5, 2); ctx.fill();
    ctx.fillStyle = hl(0.5); ctx.beginPath(); ctx.arc(R - 15, ys + 6 + (yb - ys) * 0.58, 1.8, 0, 6.28); ctx.fill();
    ctx.strokeStyle = hl(0.55); ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx - mw / 2 - 4, y0 + 6); ctx.quadraticCurveTo(L + 6, y0 + 8, L + 8, ys + 2); ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.strokeStyle = LK.line; ctx.lineWidth = 1.6; ctx.globalAlpha = 0.7;
    for (let i = 0; i < 2; i++) { const y = y0 - nh + 6 + i * 7; ctx.beginPath(); ctx.ellipse(cx, y, mw / 2 + 2, 4, -0.03, 0.15, Math.PI - 0.15); ctx.stroke(); }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = LK.line; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.ellipse(cx, y0 - nh, mw / 2 + 3, 5, 0, 0, Math.PI); ctx.stroke();
    ctx.strokeStyle = hl(0.8); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(cx, y0 - nh - 1, mw / 2 + 1, 4, 0, 0.4, 1.4); ctx.stroke();
    drawTwine();
  }
  function drawTwine() {
    const { cx, mw, y0 } = G;
    const y = y0 - 3;
    ctx.lineCap = 'round';
    for (const [dy, w, c] of [[0, 2.4, '#a8834f'], [3.2, 2.4, '#9a7745'], [0, 0.9, '#d4b483'], [3.2, 0.9, '#c9a571']]) {
      ctx.strokeStyle = c; ctx.lineWidth = w;
      ctx.beginPath(); ctx.ellipse(cx, y + dy, mw / 2 + 4, 6, 0, 0.05, Math.PI - 0.05); ctx.stroke();
    }
    const kx = cx + mw * 0.28, ky = y + 7;
    ctx.strokeStyle = '#a8834f'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(kx - 7, ky - 3, 7, 4, -0.5, 0, 6.28); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(kx + 7, ky - 3, 7, 4, 0.5, 0, 6.28); ctx.stroke();
    ctx.fillStyle = '#9a7745'; ctx.beginPath(); ctx.arc(kx, ky - 1, 2.6, 0, 6.28); ctx.fill();
    const tx = kx + 20, ty = ky + 30;
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.quadraticCurveTo(kx - 4, ky + 14, kx - 8, ky + 18); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.quadraticCurveTo(kx + 10, ky + 14, tx - 2, ty - 10); ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.save(); ctx.translate(tx, ty); ctx.rotate(0.18);
    ctx.font = 'bold 13px "Dancing Script", cursive';
    const text = lang === 'it' ? 'noi' : 'us';
    const tw = Math.max(24, ctx.measureText(text).width + 6);
    ctx.shadowColor = 'rgba(60,40,10,.25)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 1;
    ctx.beginPath(); ctx.moveTo(-14, -10); ctx.lineTo(-14 + tw, -10); ctx.lineTo(-6 + tw, 0); ctx.lineTo(-14 + tw, 10); ctx.lineTo(-14, 10); ctx.closePath();
    ctx.fillStyle = '#f3e7cc'; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = 'rgba(140,105,60,.4)'; ctx.lineWidth = 0.8; ctx.stroke();
    ctx.beginPath(); ctx.arc(-9, -5, 1.8, 0, 6.28); ctx.fillStyle = 'rgba(120,90,50,.5)'; ctx.fill();
    ctx.fillStyle = '#7a5a32'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, -11 + tw / 2 + 2, 1);
    ctx.restore();
  }
  function drawLid() {
    const L = lidRect();
    const { w, bh, ry } = L, hw = w / 2;
    ctx.save();
    ctx.translate(L.x, L.y); ctx.rotate(L.rot);
    ctx.shadowColor = 'rgba(40,25,5,.3)'; ctx.shadowBlur = 8 + 10 * lidT; ctx.shadowOffsetY = 3 + 8 * lidT;
    ctx.beginPath();
    ctx.moveTo(-hw, -bh / 2); ctx.lineTo(-hw, bh / 2);
    ctx.ellipse(0, bh / 2, hw, ry, 0, Math.PI, 0, true);
    ctx.lineTo(hw, -bh / 2);
    ctx.ellipse(0, -bh / 2, hw, ry, 0, 0, Math.PI, false);
    ctx.closePath();
    const side = ctx.createLinearGradient(-hw, 0, hw, 0);
    side.addColorStop(0, '#7d5520'); side.addColorStop(0.18, '#d7a654'); side.addColorStop(0.34, '#f8e2aa');
    side.addColorStop(0.55, '#d9a956'); side.addColorStop(0.85, '#a5762f'); side.addColorStop(1, '#6e4a1a');
    ctx.fillStyle = side; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.save(); ctx.clip(); ctx.lineWidth = 1;
    for (let x = -hw + 3; x < hw - 1; x += 4.2) {
      const k = Math.sqrt(Math.max(0, 1 - (x / hw) ** 2));
      ctx.strokeStyle = 'rgba(70,45,10,.28)';
      ctx.beginPath(); ctx.moveTo(x, -bh / 2 + ry * k + 2); ctx.lineTo(x, bh / 2 + ry * k - 2); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,240,200,.18)';
      ctx.beginPath(); ctx.moveTo(x + 1.2, -bh / 2 + ry * k + 2); ctx.lineTo(x + 1.2, bh / 2 + ry * k - 2); ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(70,45,10,.4)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(0, bh / 2, hw, ry, 0, 0, Math.PI); ctx.stroke();
    const top = ctx.createLinearGradient(-hw, -bh / 2 - ry, hw * 0.6, -bh / 2 + ry);
    top.addColorStop(0, '#fff0c6'); top.addColorStop(0.5, '#e8c072'); top.addColorStop(1, '#b8862f');
    ctx.beginPath(); ctx.ellipse(0, -bh / 2, hw, ry, 0, 0, 6.28); ctx.fillStyle = top; ctx.fill();
    ctx.strokeStyle = 'rgba(120,80,20,.4)';
    ctx.beginPath(); ctx.ellipse(0, -bh / 2, hw - 7, ry - 2, 0, 0, 6.28); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,250,225,.7)';
    ctx.beginPath(); ctx.ellipse(0, -bh / 2, hw - 1, ry - 0.5, 0, Math.PI + 0.3, Math.PI * 1.75); ctx.stroke();
    ctx.restore();
  }
  function drawNote(b, tm) {
    const back = b.z < 0.35;
    ctx.save();
    ctx.translate(b.position.x, b.position.y); ctx.rotate(b.angle);
    if (back) ctx.scale(0.9, 0.9);
    if (b.note.unread) { ctx.shadowColor = `rgba(${LK.glow},${0.55 + 0.35 * Math.sin(tm / 380 + b.id)})`; ctx.shadowBlur = 18; }
    else { ctx.shadowColor = 'rgba(80,55,20,.18)'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 1; }
    roundRect(-16, -16, 32, 32, 3);
    ctx.fillStyle = outOf(b.note); ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.fillStyle = 'rgba(255,255,255,.32)';
    ctx.beginPath(); ctx.moveTo(-16, -16); ctx.lineTo(4, -16); ctx.lineTo(-16, 4); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.12)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(-15, 15); ctx.lineTo(15, 15); ctx.lineTo(15, -15); ctx.stroke();
    if (b.note.unread) {
      ctx.fillStyle = '#e7b04f'; ctx.beginPath(); ctx.arc(0, 0, 5, 0, 6.28); ctx.fill();
      ctx.fillStyle = 'rgba(255,240,200,.6)'; ctx.beginPath(); ctx.arc(-1.5, -1.5, 1.8, 0, 6.28); ctx.fill();
    }
    if (back) { ctx.fillStyle = LK.backWash; roundRect(-16, -16, 32, 32, 3); ctx.fill(); }
    ctx.restore();
  }
  function draw(tm) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    drawShelf();
    const unread = bodies.filter(b => b.note.unread).length;
    const pv = pivot(), sc = 1 - 0.35 * emptyT;
    ctx.save();
    ctx.translate(pv.x, pv.y); ctx.rotate(tipA); ctx.scale(sc, sc); ctx.translate(-pv.x, -pv.y);
    drawJarBack(unread);
    [...bodies].sort((a, b) => a.z - b.z).forEach(b => drawNote(b, tm));
    drawJarFront();
    ctx.restore();
    drawLid();
    if (emptyT > 0.02) drawLittleJar();
    drawFlights();
    for (const s of sparkles) {
      ctx.globalAlpha = Math.max(0, s.life); ctx.fillStyle = LK.spark;
      const r = s.r * s.life + 0.5;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - r * 2); ctx.lineTo(s.x + r * 0.5, s.y - r * 0.5); ctx.lineTo(s.x + r * 2, s.y);
      ctx.lineTo(s.x + r * 0.5, s.y + r * 0.5); ctx.lineTo(s.x, s.y + r * 2); ctx.lineTo(s.x - r * 0.5, s.y + r * 0.5);
      ctx.lineTo(s.x - r * 2, s.y); ctx.lineTo(s.x - r * 0.5, s.y - r * 0.5); ctx.closePath(); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  let last = performance.now(), acc = 0;
  function frame(tm) {
    acc += Math.min(60, tm - last); last = tm;
    while (acc >= 1000 / 60) { step(); acc -= 1000 / 60; }
    draw(tm);
    requestAnimationFrame(frame);
  }

  // ---------- labels ----------
  const hintEl = $('#hint'), countEl = $('#count');
  function updateHint() {
    hintEl.textContent = !pair ? t('hintUnpaired') : (lidOpen ? t('hintOpen') : t('hintClosed'));
    const n = data.notes.filter(x => x.unread).length;
    countEl.classList.toggle('none', n === 0);
    countEl.querySelector('span').textContent = n ? t('newCount', { n }) : t('allRead');
  }
  const toast = $('#toast');
  let toastTimer = null;
  function showToast(text, small, ms = 2600) {
    toast.textContent = text;
    if (small) { const s = document.createElement('small'); s.textContent = small; toast.appendChild(s); }
    toast.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.hidden = true; }, ms);
  }

  // ---------- the paper: reading, sending, viewing ----------
  const reader = $('#reader'), stage = $('#stage'), flyer = $('#flyer'), paper = $('#paper');
  const rHalf = $('#rHalf'), flapL = $('#flapL'), flapR = $('#flapR'), rhint = $('#rhint'), putBack = $('#putBack');
  let P = 300, p1 = 0, p2 = 0, rstate = 0, current = null, busy = false, mode = 'read';

  function sheetHtml(n) {
    const s = TYPES[n.type];
    const body = n.type === 'hand' ? inkSvg(n.s) : `<div class="msg">${esc(t('note_' + n.type))}</div>`;
    const name = pair && pair.name ? pair.name : t('partner');
    const meta = mode === 'send' ? t('to', { name: esc(name), when: fmtWhen(n.ts) })
      : t('from', { name: esc(n.from || t('partner')), when: fmtWhen(n.ts) });
    return `<div class="sheet" style="background-color:${paperOf(n)};color:${s.ink}"><div class="crease v"></div><div class="crease h"></div>${body}<div class="meta">${meta}</div></div>`;
  }
  function fillPaper(n) {
    const q = P / 2, offs = { tl: [0, 0], tr: [-q, 0], bl: [0, -q], br: [-q, -q] };
    const html = sheetHtml(n);
    paper.querySelectorAll('[data-part]').forEach(f => {
      const [x, y] = offs[f.dataset.part];
      const shade = f.querySelector('.shade');
      f.innerHTML = `<div class="inner" style="left:${x}px;top:${y}px">${html}</div>`;
      if (shade) f.appendChild(shade);
    });
    paper.querySelectorAll('[data-out]').forEach(f => {
      const shade = f.querySelector('.shade');
      f.innerHTML = `<div class="outside" style="background-color:${outOf(n)}"></div>` + (f.dataset.seal && n.unread ? '<div class="seal">♥</div>' : '');
      if (shade) f.appendChild(shade);
    });
  }
  function applyFold() {
    const q = P / 2;
    rHalf.style.transform = `rotateY(${-180 * (1 - p1)}deg) translateZ(-2px)`;
    flapL.style.transform = flapR.style.transform = `rotateX(${180 * (1 - p2)}deg) translateZ(-1px)`;
    paper.style.transform = `translate(${q / 2 * (1 - p1)}px, ${q / 2 * (1 - p2)}px)`;
    paper.style.setProperty('--s1', (0.3 * Math.sin(Math.PI * (1 - p1))).toFixed(3));
    paper.style.setProperty('--s2', (0.3 * Math.sin(Math.PI * (1 - p2))).toFixed(3));
  }
  function tween(from, to, ms, fn) {
    return new Promise(res => {
      const t0 = performance.now();
      const f = tm => { const k = Math.min(1, (tm - t0) / ms); fn(from + (to - from) * easeOut(k)); k < 1 ? requestAnimationFrame(f) : res(); };
      requestAnimationFrame(f);
    });
  }
  const setP1 = v => { p1 = v; applyFold(); };
  const setP2 = v => { p2 = v; applyFold(); };
  function setRHint() {
    let h = '';
    if (mode === 'read') h = rstate === 0 ? `${t('pullEdge')} <span class="arrow">→</span>` : rstate === 1 ? `${t('pullDown')} <span class="arrow down">↓</span>` : `${t('tapFold')}<small>${t('backInJar')}</small>`;
    else if (mode === 'send') h = rstate === 0 ? `${t('foldUp')} <span class="arrow up">↑</span>` : rstate === 1 ? `${t('foldOver')} <span class="arrow left">←</span>` : `${t('flickUp')} <span class="arrow up">↑</span>`;
    rhint.innerHTML = h;
  }
  function showPaper() {
    P = Math.round(Math.min(innerWidth * 0.84, 330, innerHeight * 0.55));
    stage.style.setProperty('--P', P + 'px');
    reader.classList.toggle('top', mode === 'view');
    reader.hidden = false;
  }
  function openReader(note, sx, sy, ang) {
    mode = 'read'; current = note; readerOpen = true;
    showPaper();
    p1 = p2 = 0; rstate = 0; applyFold(); fillPaper(note); setRHint();
    putBack.textContent = t('putBack'); putBack.hidden = false;
    const r = stage.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    flyer.style.transition = 'none';
    flyer.style.transform = `translate(${sx - cx}px, ${sy - cy}px) scale(.16) rotate(${ang}rad)`;
    flyer.offsetWidth; flyer.style.transition = '';
    requestAnimationFrame(() => { reader.classList.add('show'); flyer.style.transform = 'none'; });
    busy = true;
    setTimeout(async () => { await tween(0, 0.12, 260, setP1); await tween(0.12, 0, 320, setP1); busy = false; }, 650);
  }
  async function closeReader() {
    busy = true; rhint.style.opacity = 0;
    if (p2 > 0) await tween(p2, 0, 380, setP2);
    if (p1 > 0) await tween(p1, 0, 380, setP1);
    const r = stage.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const tx = G.cx, ty = G.y0 - G.nh - 30;
    flyer.style.transform = `translate(${tx - cx}px, ${ty - cy}px) scale(.14) rotate(.4rad)`;
    reader.classList.remove('show');
    await wait(520);
    reader.hidden = true; rhint.style.opacity = 1;
    if (!lidOpen) toggleLid();
    exitBlockedUntil = performance.now() + 1500;
    addNote(current, { x: tx, y: G.y0 + 10 }, { x: (Math.random() - 0.5) * 2, y: 4 });
    readerOpen = false; busy = false; current = null;
    updateHint();
  }
  function takeOut(b) {
    if (drag && drag.b === b) { Composite.remove(engine.world, drag.c); drag = null; }
    removeNote(b);
    burst(b.position.x, b.position.y, 14);
    openReader(b.note, b.position.x, b.position.y, b.angle);
  }

  // sending: the open note appears, you fold it yourself and flick it away
  function openSend(note) {
    mode = 'send'; current = note; readerOpen = true;
    showPaper();
    p1 = p2 = 1; rstate = 0; applyFold(); fillPaper(note); setRHint();
    putBack.textContent = t('cancel'); putBack.hidden = false;
    flyer.style.transition = 'none'; flyer.style.transform = 'translateY(70px) scale(.85)';
    flyer.offsetWidth; flyer.style.transition = '';
    requestAnimationFrame(() => { reader.classList.add('show'); flyer.style.transform = 'none'; });
    busy = true;
    setTimeout(async () => { await tween(1, 0.86, 260, setP2); await tween(0.86, 1, 320, setP2); busy = false; }, 600);
  }
  async function closeQuiet() {
    busy = true;
    flyer.style.transform = mode === 'view' ? 'scale(.9)' : 'translateY(70px) scale(.85)';
    reader.classList.remove('show');
    await wait(380);
    reader.hidden = true; reader.classList.remove('top');
    if (mode !== 'view') readerOpen = false;
    busy = false; current = null;
  }
  async function doSend() {
    busy = true;
    rhint.textContent = t('sending');
    try {
      const text = await sealNote(current);
      if (!text) throw new Error('too big');
      await post(pair.t, text);
    } catch (e) {
      flyer.style.transition = 'transform .3s cubic-bezier(.2,.85,.25,1)'; flyer.style.transform = 'none';
      setTimeout(() => { flyer.style.transition = ''; }, 320);
      setRHint(); busy = false;
      showToast(t('sendFail'), null, 3500);
      return;
    }
    rhint.style.opacity = 0;
    flyer.style.transition = 'transform .5s cubic-bezier(.5,0,.75,.3)';
    flyer.style.transform = `translateY(${-innerHeight}px) rotate(-14deg) scale(.7)`;
    reader.classList.remove('show');
    await wait(480);
    reader.hidden = true; rhint.style.opacity = 1; flyer.style.transition = '';
    readerOpen = false; busy = false; current = null;
    showToast(t('sent', { name: pair ? (pair.name || t('partner')) : t('partner') }));
  }
  // viewing a kept note in Memories: fully open, tap to close
  function viewNote(n) {
    mode = 'view'; current = n;
    showPaper();
    p1 = p2 = 1; rstate = 2; applyFold(); fillPaper(n);
    rhint.innerHTML = ''; putBack.hidden = true;
    flyer.style.transition = 'none'; flyer.style.transform = 'scale(.6)';
    flyer.offsetWidth; flyer.style.transition = '';
    requestAnimationFrame(() => { reader.classList.add('show'); flyer.style.transform = 'none'; });
  }

  let rp = null;
  reader.addEventListener('pointerdown', e => {
    if (busy || e.target === putBack) return;
    rp = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, fy: 0 };
    cap(reader, e.pointerId);
  });
  reader.addEventListener('pointermove', e => {
    if (!rp || e.pointerId !== rp.id || busy) return;
    const dx = e.clientX - rp.x, dy = e.clientY - rp.y;
    if (Math.hypot(dx, dy) > 8) rp.moved = true;
    const span = P * 0.55, clamp = v => Math.max(0, Math.min(1, v));
    if (mode === 'read') { if (rstate === 0) setP1(clamp(dx / span)); else if (rstate === 1) setP2(clamp(dy / span)); }
    else if (mode === 'send') {
      if (rstate === 0) setP2(1 - clamp(-dy / span));
      else if (rstate === 1) setP1(1 - clamp(-dx / span));
      else { rp.fy = Math.min(0, dy); flyer.style.transition = 'none'; flyer.style.transform = `translateY(${rp.fy}px) rotate(${rp.fy * 0.02}deg)`; }
    }
  });
  reader.addEventListener('pointerup', async e => {
    if (!rp || e.pointerId !== rp.id) return;
    const { moved, fy } = rp; rp = null;
    if (busy) return;
    if (mode === 'view') { if (!moved) closeQuiet(); return; }
    busy = true;
    if (mode === 'read') {
      if (rstate === 2) { busy = false; if (!moved) closeReader(); return; }
      if (rstate === 0) {
        if (p1 > 0.35) { await tween(p1, 1, 260, setP1); rstate = 1; }
        else if (!moved) { await tween(0, 0.15, 200, setP1); await tween(0.15, 0, 260, setP1); }
        else await tween(p1, 0, 260, setP1);
      } else if (rstate === 1) {
        if (p2 > 0.35) { await tween(p2, 1, 260, setP2); rstate = 2; if (current.unread) { current.unread = false; save(); updateHint(); } }
        else if (!moved) { await tween(0, 0.15, 200, setP2); await tween(0.15, 0, 260, setP2); }
        else await tween(p2, 0, 260, setP2);
      }
    } else {
      if (rstate === 0) {
        if (p2 < 0.65) { await tween(p2, 0, 260, setP2); rstate = 1; }
        else if (!moved) { await tween(1, 0.85, 200, setP2); await tween(0.85, 1, 260, setP2); }
        else await tween(p2, 1, 260, setP2);
      } else if (rstate === 1) {
        if (p1 < 0.65) { await tween(p1, 0, 260, setP1); rstate = 2; }
        else if (!moved) { await tween(1, 0.85, 200, setP1); await tween(0.85, 1, 260, setP1); }
        else await tween(p1, 1, 260, setP1);
      } else {
        if (fy < -60) { busy = false; doSend(); return; }
        flyer.style.transition = 'transform .3s cubic-bezier(.2,.85,.25,1)'; flyer.style.transform = 'none';
        setTimeout(() => { flyer.style.transition = ''; }, 320);
      }
    }
    setRHint(); busy = false;
  });
  reader.addEventListener('pointercancel', () => { rp = null; });
  putBack.addEventListener('click', () => { if (busy) return; if (mode === 'send') closeQuiet(); else closeReader(); });

  // a note drops into the big jar (or waits until the big jar is free)
  const pendingDrops = [];
  function dropIn(note) {
    if (emptyMode) { pendingDrops.push(note); return; }
    data.notes.push(note); save();
    const wasClosed = !lidOpen;
    if (wasClosed) toggleLid();
    exitBlockedUntil = performance.now() + 2600;
    setTimeout(() => { addNote(note, { x: G.cx, y: G.y0 + 6 }, { x: (Math.random() - 0.5) * 2, y: 5 }); burst(G.cx, G.y0, 16); updateHint(); }, 700);
    setTimeout(() => { if (wasClosed && lidOpen) toggleLid(); }, 2300);
  }

  // ---------- note buttons ----------
  const chips = $('#chips'), pairCard = $('#pairCard');
  function nudgePairCard() { pairCard.classList.remove('nudge'); void pairCard.offsetWidth; pairCard.classList.add('nudge'); }
  document.querySelectorAll('.chip[data-type]').forEach(b => {
    const s = TYPES[b.dataset.type];
    b.style.background = s.paper; b.style.color = s.ink;
    b.addEventListener('click', () => {
      if (readerOpen || emptyMode) return;
      if (!pair) { nudgePairCard(); return; }
      openSend({ id: rid(), type: b.dataset.type, ts: Date.now(), unread: true });
    });
  });

  // ---------- writing by hand ----------
  const pad = $('#pad'), padPaper = $('#padPaper'), padCanvas = $('#padCanvas'), pctx = padCanvas.getContext('2d');
  const padEmpty = $('#padEmpty'), padMsg = $('#padMsg');
  let S = 300, strokes = [], ink = 0, paperIdx = 0, curStroke = null;
  const inksRow = $('#inks'), papersRow = $('#papers');
  INKS.forEach((c, i) => {
    const b = document.createElement('button'); b.className = 'dot' + (i === 0 ? ' on' : ''); b.style.background = c;
    b.setAttribute('aria-label', 'Ink ' + (i + 1));
    b.addEventListener('click', () => { ink = i; inksRow.querySelectorAll('.dot').forEach(d => d.classList.toggle('on', d === b)); });
    inksRow.appendChild(b);
  });
  PAPERS.forEach((p, i) => {
    const b = document.createElement('button'); b.className = 'sw' + (i === 0 ? ' on' : ''); b.style.background = p.paper;
    b.setAttribute('aria-label', 'Paper ' + (i + 1));
    b.addEventListener('click', () => { paperIdx = i; padPaper.style.backgroundColor = p.paper; papersRow.querySelectorAll('.sw').forEach(d => d.classList.toggle('on', d === b)); });
    papersRow.appendChild(b);
  });
  function openPad() {
    if (readerOpen || emptyMode) return;
    if (!pair) { nudgePairCard(); return; }
    readerOpen = true;
    S = Math.round(Math.min(innerWidth - 32, innerHeight * 0.52, 420));
    pad.style.setProperty('--S', S + 'px');
    padPaper.style.backgroundColor = PAPERS[paperIdx].paper;
    const d = Math.min(devicePixelRatio || 1, 2);
    padCanvas.width = S * d; padCanvas.height = S * d; pctx.setTransform(d, 0, 0, d, 0, 0);
    strokes = []; redrawPad(); padMsg.textContent = '';
    pad.hidden = false;
  }
  function drawStroke(st) {
    pctx.strokeStyle = INKS[st.c]; pctx.lineWidth = st.w * S; pctx.lineCap = 'round'; pctx.lineJoin = 'round';
    const p = st.p;
    pctx.beginPath(); pctx.moveTo(p[0][0] * S, p[0][1] * S);
    if (p.length === 1) pctx.lineTo(p[0][0] * S + 0.1, p[0][1] * S);
    for (let i = 1; i < p.length - 1; i++) pctx.quadraticCurveTo(p[i][0] * S, p[i][1] * S, (p[i][0] + p[i + 1][0]) / 2 * S, (p[i][1] + p[i + 1][1]) / 2 * S);
    if (p.length > 1) pctx.lineTo(p[p.length - 1][0] * S, p[p.length - 1][1] * S);
    pctx.stroke();
  }
  function redrawPad() { pctx.clearRect(0, 0, S, S); strokes.forEach(drawStroke); padEmpty.hidden = strokes.length > 0; }
  function padPoint(e) {
    const r = padCanvas.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))];
  }
  padCanvas.addEventListener('pointerdown', e => {
    curStroke = { c: ink, w: 0.012, p: [padPoint(e)], id: e.pointerId };
    strokes.push(curStroke); cap(padCanvas, e.pointerId); padMsg.textContent = ''; redrawPad();
  });
  padCanvas.addEventListener('pointermove', e => {
    if (!curStroke || e.pointerId !== curStroke.id) return;
    const pt = padPoint(e), lp = curStroke.p[curStroke.p.length - 1];
    if (Math.hypot((pt[0] - lp[0]) * S, (pt[1] - lp[1]) * S) < 2.5) return;
    curStroke.p.push(pt); redrawPad();
  });
  const endStroke = e => { if (curStroke && e.pointerId === curStroke.id) { delete curStroke.id; curStroke = null; } };
  padCanvas.addEventListener('pointerup', endStroke);
  padCanvas.addEventListener('pointercancel', endStroke);
  $('#padUndo').addEventListener('click', () => { strokes.pop(); redrawPad(); });
  $('#padClear').addEventListener('click', () => { strokes = []; redrawPad(); });
  $('#padCancel').addEventListener('click', () => { pad.hidden = true; readerOpen = false; });
  $('#padSend').addEventListener('click', async () => {
    if (!strokes.length) { padMsg.textContent = t('writeFirst'); return; }
    const s = strokes.map(st => {
      const pts = [];
      st.p.forEach(([x, y]) => { const q = [Math.round(x * 1000), Math.round(y * 1000)]; const l = pts[pts.length - 1]; if (!l || l[0] !== q[0] || l[1] !== q[1]) pts.push(q); });
      return encodeStroke(st.c, Math.round(st.w * 1000), pts);
    });
    const note = { id: rid(), type: 'hand', ts: Date.now(), unread: true, pp: paperIdx, s };
    // make sure it fits in one message before folding: what you fold is what is sent
    const text = await sealNote(note).catch(() => null);
    if (!text) { padMsg.textContent = t('tooBig'); return; }
    pad.hidden = true; readerOpen = false;
    openSend(note);
  });
  $('#writeBtn').addEventListener('click', openPad);

  // ---------- emptying the jar ----------
  const emptyBar = $('#emptyBar');
  const pivot = () => ({ x: G.cx, y: (G.y0 + G.yb) / 2 });
  const LJ = () => ({ x: Math.min(W - 44, G.cx + G.jw * 0.62), y: G.yb + 4 });
  function toScreen(p) {
    const pv = pivot(), s = 1 - 0.35 * emptyT, c = Math.cos(tipA), si = Math.sin(tipA);
    const dx = (p.x - pv.x) * s, dy = (p.y - pv.y) * s;
    return { x: pv.x + dx * c - dy * si, y: pv.y + dx * si + dy * c };
  }
  function drawLittleJar() {
    const L = LJ(), w = 58, h = 68, x = L.x - w / 2, y = L.y - h;
    ctx.save();
    ctx.globalAlpha = Math.min(1, emptyT * 1.3) * 0.5; ctx.fillStyle = LK.shadow;
    ctx.beginPath(); ctx.ellipse(L.x + 3, L.y + 2, w * 0.5, 4, 0, 0, 6.28); ctx.fill();
    ctx.globalAlpha = Math.min(1, emptyT * 1.3);
    const [r, g, b] = LK.tint;
    roundRect(x, y + 10, w, h - 10, 10); ctx.fillStyle = `rgba(${r},${g},${b},${LK.tintA * 1.6})`; ctx.fill();
    const landed = emptyMode ? emptyMode.poured.slice(0, emptyMode.landed) : [];
    landed.forEach((n, i) => {
      const col = i % 4, row = Math.floor(i / 4);
      const nx = x + 7 + col * 11.5 + (row % 2) * 3, ny = Math.max(y + 14, y + h - 15 - row * 10);
      ctx.save(); ctx.translate(nx + 5, ny + 5); ctx.rotate(((i * 37) % 40 - 20) / 60); ctx.fillStyle = outOf(n); ctx.fillRect(-5, -5, 10, 10); ctx.restore();
    });
    roundRect(x, y + 10, w, h - 10, 10); ctx.strokeStyle = LK.line; ctx.lineWidth = 1.3; ctx.stroke();
    roundRect(x + 10, y, w - 20, 11, 3); ctx.stroke();
    ctx.strokeStyle = `rgba(255,255,255,${0.8 * LK.hlA})`; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x + 7, y + 20); ctx.lineTo(x + 7, y + h - 14); ctx.stroke();
    ctx.restore();
  }
  function drawFlights() {
    const L = LJ(), tx = L.x, ty = L.y - 62;
    for (const f of flights) {
      const k = f.t < 0.5 ? 2 * f.t * f.t : 1 - Math.pow(-2 * f.t + 2, 2) / 2;
      const cx1 = (f.x0 + tx) / 2, cy1 = Math.min(f.y0, ty) - 70;
      const x = (1 - k) * (1 - k) * f.x0 + 2 * (1 - k) * k * cx1 + k * k * tx;
      const y = (1 - k) * (1 - k) * f.y0 + 2 * (1 - k) * k * cy1 + k * k * ty;
      const s = 22 * (1 - 0.5 * k);
      ctx.save(); ctx.translate(x, y); ctx.rotate(f.a + k * 4); ctx.fillStyle = outOf(f.note); ctx.fillRect(-s / 2, -s / 2, s, s); ctx.restore();
    }
  }
  function pourNote(b) {
    if (drag && drag.b === b) { Composite.remove(engine.world, drag.c); drag = null; }
    const s = toScreen(b.position);
    removeNote(b);
    emptyMode.poured.push(b.note);
    flights.push({ note: b.note, x0: s.x, y0: s.y, t: 0, a: b.angle + tipA });
  }
  function flyRest() {
    bodies.filter(b => !b.note.unread).forEach((b, i) => setTimeout(() => { if (emptyMode && bodies.includes(b)) pourNote(b); }, i * 90));
  }
  function releaseTip() {
    if (!emptyMode || emptyMode.done) return;
    const poured = emptyMode.poured.length > 0 || tipA > 1.2;
    tween(tipA, 0, 600, v => { tipA = v; }).then(() => { if (poured && emptyMode && !emptyMode.done) flyRest(); });
  }
  async function pourForMe() {
    if (!emptyMode || emptyMode.done || emptyMode.auto) return;
    emptyMode.auto = true;
    await tween(tipA, 1.95, 700, v => { tipA = v; });
    await wait(1300);
    if (!emptyMode) return;
    await tween(tipA, 0, 600, v => { tipA = v; });
    if (emptyMode && !emptyMode.done) flyRest();
  }
  async function finishPour() {
    tipDrag = null;
    if (tipA > 0.01) await tween(tipA, 0, 500, v => { tipA = v; });
    setTimeout(() => { if (lidOpen) toggleLid(); }, 900);
    openLabelSheet();
  }
  function startEmpty() {
    if (readerOpen || emptyMode) return;
    const total = bodies.filter(b => !b.note.unread).length;
    if (!total) { showToast(t('nothingToKeep'), t('onlyRead')); return; }
    emptyMode = { poured: [], total, landed: 0, done: false };
    if (!lidOpen) toggleLid();
    syncUI();
  }
  function cancelEmpty() {
    if (!emptyMode || emptyMode.done || flights.length) return;
    const back = emptyMode.poured;
    emptyMode = null; tipDrag = null;
    tween(tipA, 0, 400, v => { tipA = v; });
    exitBlockedUntil = performance.now() + 2000;
    back.forEach((n, i) => setTimeout(() => addNote(n, { x: G.cx + (Math.random() - 0.5) * 30, y: G.y0 + 10 }, { x: 0, y: 4 }), 300 + i * 80));
    syncUI();
  }
  $('#emptyCancel').addEventListener('click', cancelEmpty);
  $('#pourBtn').addEventListener('click', pourForMe);

  const labelSheet = $('#labelSheet'), labelInput = $('#labelInput');
  function openLabelSheet() {
    const d = new Date();
    labelInput.value = ''; labelInput.placeholder = MONTHS_LONG[lang][d.getMonth()] + ' ' + d.getFullYear();
    const n = emptyMode.poured.length;
    $('#labelInfo').textContent = n === 1 ? t('labelInfo1') : t('labelInfo', { n });
    labelSheet.hidden = false;
  }
  $('#labelSave').addEventListener('click', () => {
    if (!emptyMode) return;
    const notes = emptyMode.poured;
    notes.forEach(n => { n.unread = false; });
    data.mem.unshift({ id: rid(), label: (labelInput.value.trim() || labelInput.placeholder).slice(0, 20), ts: Date.now(), notes });
    data.notes = data.notes.filter(n => !notes.includes(n));
    save();
    emptyMode = null; labelSheet.hidden = true; labelInput.blur();
    syncUI(); updateHint();
    showToast(t('onShelf'), t('menuMem'));
  });

  // ---------- Memories: a shelf of little jars; a jar opens as a grid of notes ----------
  const memEl = $('#mem'), shelf = $('#shelf'), mgrid = $('#mgrid'), memTitle = $('#memTitle'), memBack = $('#memBack');
  function jarSvg(notes) {
    let minis = '';
    notes.slice(0, 16).forEach((n, i) => {
      const col = i % 4, row = Math.floor(i / 4), x = 22 + col * 14 + (row % 2) * 3, y = 100 - row * 13;
      minis += `<rect x="${x}" y="${y}" width="12" height="12" rx="1.5" fill="${outOf(n)}" transform="rotate(${(i * 37) % 30 - 15} ${x + 6} ${y + 6})"/>`;
    });
    return `<svg viewBox="0 0 100 120" aria-hidden="true"><rect x="24" y="3" width="52" height="11" rx="3" fill="#d5a557"/><rect x="24" y="3" width="52" height="3" rx="1.5" fill="#f4d58f"/>
      <path d="M29 14 v6 q-14 2 -14 18 v66 q0 10 10 10 h50 q10 0 10 -10 v-66 q0 -16 -14 -18 v-6" fill="rgba(200,220,228,.35)"/>${minis}
      <path d="M29 14 v6 q-14 2 -14 18 v66 q0 10 10 10 h50 q10 0 10 -10 v-66 q0 -16 -14 -18 v-6" fill="none" stroke="rgba(70,95,110,.55)" stroke-width="1.4"/>
      <path d="M22 44 v50" stroke="rgba(255,255,255,.85)" stroke-width="4" stroke-linecap="round"/></svg>`;
  }
  function renderShelf() {
    memTitle.textContent = t('memTitle'); memBack.hidden = true;
    mgrid.hidden = true; shelf.hidden = false; shelf.innerHTML = '';
    if (!data.mem.length) { const p = document.createElement('p'); p.className = 'memempty'; p.textContent = t('memEmpty'); shelf.appendChild(p); return; }
    data.mem.forEach(jar => {
      const b = document.createElement('button'); b.className = 'mj';
      b.innerHTML = jarSvg(jar.notes);
      const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = jar.label;
      const cnt = document.createElement('span'); cnt.className = 'cnt'; cnt.textContent = jar.notes.length === 1 ? t('notes1') : t('notesN', { n: jar.notes.length });
      b.append(tag, cnt);
      b.addEventListener('click', () => openMemJar(jar));
      shelf.appendChild(b);
    });
  }
  function openMemJar(jar) {
    memTitle.textContent = jar.label; memBack.hidden = false;
    shelf.hidden = true; mgrid.hidden = false; mgrid.innerHTML = '';
    [...jar.notes].sort((a, b) => a.ts - b.ts).forEach(n => {
      const b = document.createElement('button'); b.className = 'mn';
      const sq = document.createElement('span'); sq.className = 'sq';
      sq.style.background = paperOf(n); sq.style.color = TYPES[n.type].ink;
      if (n.type === 'hand') sq.innerHTML = inkSvg(n.s); else sq.textContent = t('note_' + n.type);
      const when = document.createElement('span'); when.className = 'when'; when.textContent = fmtWhen(n.ts);
      b.append(sq, when);
      b.addEventListener('click', () => viewNote(n));
      mgrid.appendChild(b);
    });
    memEl.scrollTop = 0;
  }
  function openMem() {
    if (emptyMode || readerOpen) return;
    renderShelf(); memEl.hidden = false; readerOpen = true; memEl.scrollTop = 0;
  }
  memBack.addEventListener('click', renderShelf);
  $('#memDone').addEventListener('click', () => { memEl.hidden = true; readerOpen = false; });

  // ---------- locking notes (AES-GCM) and squeezing them (deflate) ----------
  const enc = new TextEncoder(), dec = new TextDecoder();
  function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const b64url = u8 => b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64url = s => unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4));
  async function squeeze(u8) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()); }
  async function unsqueeze(u8) { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()); }
  const keyCache = new Map();
  async function cryptoKey(k) {
    if (!keyCache.has(k)) keyCache.set(k, await crypto.subtle.importKey('raw', unb64url(k), 'AES-GCM', false, ['encrypt', 'decrypt']));
    return keyCache.get(k);
  }
  async function seal(obj, k) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = await squeeze(enc.encode(JSON.stringify(obj)));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(k), body));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return b64(out);
  }
  async function unseal(text, k) {
    const all = unb64(String(text).trim());
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, await cryptoKey(k), all.slice(12)));
    return JSON.parse(dec.decode(await unsqueeze(plain)));
  }
  // returns the locked text, simplifying a drawing if needed to fit one message; null if it can't fit
  async function sealNote(n) {
    if (!pair) return null;
    for (let i = 0; i < 6; i++) {
      const msg = { v: 1, k: 'note', f: pair.me, m: rid(), n: { t: n.type, ts: n.ts } };
      if (n.type === 'hand') { msg.n.pp = n.pp; msg.n.s = n.s; }
      const text = await seal(msg, pair.k);
      if (text.length <= MAX_MSG) return text;
      if (n.type !== 'hand') return null;
      n.s = simplifyStrokes(n.s);
    }
    return null;
  }

  // ---------- the mailbox (ntfy.sh) ----------
  async function post(topic, text) {
    const r = await fetch(NTFY + topic, { method: 'POST', body: text });
    if (!r.ok) throw new Error('ntfy ' + r.status);
  }
  async function fetchSince(topic, since) {
    const r = await fetch(`${NTFY}${topic}/json?poll=1&since=${since}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('ntfy ' + r.status);
    const out = [];
    (await r.text()).split('\n').forEach(line => {
      if (!line.trim()) return;
      try { const ev = JSON.parse(line); if (ev.event === 'message' && typeof ev.message === 'string') out.push(ev); } catch (e) {}
    });
    return out;
  }
  let polling = false, pollAgain = false;
  async function poll() {
    if (!pair || !navigator.onLine) return;
    if (polling) { pollAgain = true; return; }     // a check is running: do another one right after
    polling = true;
    try {
      const now = Math.floor(Date.now() / 1000);
      const since = Math.max(now - 12 * 3600, (data.lastTime || 0) - 5, (pair.since || 0) - 5);
      const evs = await fetchSince(pair.t, since);
      const got = [];
      for (const ev of evs) {
        if (!pair) break;
        if (data.seen.includes(ev.id)) continue;
        data.seen.push(ev.id);
        data.lastTime = Math.max(data.lastTime || 0, Number(ev.time) || 0);
        let m; try { m = await unseal(ev.message, pair.k); } catch (e) { continue; }   // not locked with our key: ignore
        if (!m || m.f === pair.me || m.f !== pair.partner) continue;
        if (m.k === 'note') { const n = cleanNote(m.n, false); if (n) { n.from = pair.name || t('partner'); got.push(n); } }
        else if (m.k === 'bye') { unpairedByPartner(); break; }
      }
      if (data.seen.length > 300) data.seen = data.seen.slice(-300);
      save();
      got.forEach((n, i) => setTimeout(() => dropIn(n), 300 + i * 450));
      if (got.length) showToast(got.length === 1 ? t('arrived1') : t('arrivedN', { n: got.length }));
    } catch (e) {}
    polling = false;
    if (pollAgain) { pollAgain = false; setTimeout(poll, 300); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  addEventListener('online', poll);
  addEventListener('focus', poll);
  addEventListener('pageshow', poll);
  setInterval(() => { if (!document.hidden) poll(); }, 45000);

  // ---------- pairing ----------
  const pairing = $('#pairing'), pairStatus = $('#pairStatus'), pairValid = $('#pairValid'), qrCanvas = $('#qrCanvas');
  const scanBox = $('#scanBox'), scanVideo = $('#scanVideo'), nameBox = $('#nameBox'), nameInput = $('#nameInput');
  let pairJob = 0, scanStream = null, scanning = false, countdown = null;
  function pairView(v) {
    qrCanvas.hidden = v !== 'show'; scanBox.hidden = v !== 'scan'; nameBox.hidden = v !== 'name';
    $('#pairHeart').hidden = v !== 'name'; $('#pairSave').hidden = v !== 'name'; $('#pairSpacer').hidden = v === 'name';
    $('#pairCancel').hidden = v === 'name';
    if (v !== 'show') { clearInterval(countdown); pairValid.textContent = ''; }
  }
  function openPairing() { if (readerOpen || emptyMode) return; readerOpen = true; pairing.hidden = false; pairStatus.textContent = ''; }
  function closePairing() { pairJob++; stopScan(); clearInterval(countdown); pairing.hidden = true; readerOpen = false; }
  function drawQr(text) {
    const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
    const n = qr.getModuleCount(), quiet = 4;
    const scale = Math.max(3, Math.floor(Math.min(300, innerWidth - 60) / (n + quiet * 2)));
    qrCanvas.width = qrCanvas.height = (n + quiet * 2) * scale;
    const q = qrCanvas.getContext('2d');
    q.fillStyle = '#fff'; q.fillRect(0, 0, qrCanvas.width, qrCanvas.height); q.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) q.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
  }
  // Phone A: shows a code (key + mailbox + one-time invite), then waits for a locked hello
  async function pairShow() {
    openPairing();
    const job = ++pairJob;
    if (!navigator.onLine) { pairView('none'); pairStatus.textContent = t('pairOffline'); return; }
    const k = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const topic = 'brt_' + b64url(crypto.getRandomValues(new Uint8Array(18)));
    const inv = rid(8), me = rid(), start = Math.floor(Date.now() / 1000), exp = start + 300;
    const code = 'BRT1' + b64url(enc.encode(JSON.stringify({ k, t: topic, i: inv, e: exp })));
    drawQr(code);
    if (TEST) TEST.code = code;
    pairView('show'); pairStatus.textContent = t('pairShow');
    const tick = () => {
      const left = exp - Math.floor(Date.now() / 1000);
      pairValid.textContent = left > 0 ? t('pairValid', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` }) : '';
    };
    tick(); clearInterval(countdown); countdown = setInterval(tick, 1000);
    while (job === pairJob) {
      if (Math.floor(Date.now() / 1000) > exp) { pairView('none'); pairStatus.textContent = t('pairExpired'); return; }
      try {
        const evs = await fetchSince(topic, start - 5);
        for (const ev of evs) {
          let m; try { m = await unseal(ev.message, k); } catch (e) { continue; }
          if (m && m.k === 'hello' && m.i === inv && typeof m.f === 'string' && m.f !== me && job === pairJob) {
            pair = { k, t: topic, me, partner: m.f.slice(0, 20), name: '', since: start };
            savePair(); data.seen = []; data.lastTime = start; save();
            await post(topic, await seal({ v: 1, k: 'welcome', i: inv, f: me }, k)).catch(() => {});
            pairDone();
            return;
          }
        }
      } catch (e) {}
      await wait(4000);
    }
  }
  // Phone B: scans the code, says a locked hello, waits for the welcome
  async function pairJoin(code) {
    const job = ++pairJob;
    let inv;
    try {
      inv = JSON.parse(dec.decode(unb64url(code.slice(4))));
      if (typeof inv.k !== 'string' || !/^[\w-]{1,64}$/.test(inv.t || '') || typeof inv.i !== 'string' || !(Number(inv.e) > Date.now() / 1000 - 120)) throw 0;
      await cryptoKey(inv.k);
    } catch (e) { pairView('none'); pairStatus.textContent = t('pairBadCode'); return; }
    if (!navigator.onLine) { pairView('none'); pairStatus.textContent = t('pairOffline'); return; }
    const me = rid(), start = Math.floor(Date.now() / 1000);
    pairView('none'); pairStatus.textContent = t('pairWaiting');
    try { await post(inv.t, await seal({ v: 1, k: 'hello', i: inv.i, f: me }, inv.k)); }
    catch (e) { pairStatus.textContent = t('pairOffline'); return; }
    const until = Date.now() + 60000;
    while (job === pairJob && Date.now() < until) {
      await wait(3000);
      try {
        const evs = await fetchSince(inv.t, start - 10);
        for (const ev of evs) {
          let m; try { m = await unseal(ev.message, inv.k); } catch (e) { continue; }
          if (m && m.k === 'welcome' && m.i === inv.i && typeof m.f === 'string' && m.f !== me && job === pairJob) {
            pair = { k: inv.k, t: inv.t, me, partner: m.f.slice(0, 20), name: '', since: start };
            savePair(); data.seen = []; data.lastTime = start; save();
            pairDone();
            return;
          }
        }
      } catch (e) {}
    }
    if (job === pairJob) pairStatus.textContent = t('pairNoAnswer');
  }
  function pairDone() {
    pairView('name'); pairStatus.textContent = t('paired');
    nameInput.value = '';
    syncUI();
  }
  $('#pairSave').addEventListener('click', () => {
    if (!pair) return;
    pair.name = nameInput.value.trim().slice(0, 24) || t('partner');
    savePair(); nameInput.blur(); closePairing(); syncUI(); poll();
  });
  $('#pairCancel').addEventListener('click', closePairing);
  async function startScan() {
    openPairing();
    pairJob++;
    stopScan();
    if (!('BarcodeDetector' in window)) { pairView('none'); pairStatus.textContent = t('pairNoScanner'); return; }
    try {
      const detector = new BarcodeDetector({ formats: ['qr_code'] });
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (pairing.hidden) { stopScan(); return; }
      scanVideo.srcObject = scanStream; await scanVideo.play();
      pairView('scan'); pairStatus.textContent = t('pairScan'); scanning = true;
      const tick = async () => {
        if (!scanning) return;
        try {
          const found = await detector.detect(scanVideo);
          const hit = found.find(f => f.rawValue && f.rawValue.startsWith('BRT1'));
          if (hit) { stopScan(); pairJoin(hit.rawValue); return; }
        } catch (e) {}
        setTimeout(tick, 200);
      };
      tick();
    } catch (e) { pairView('none'); pairStatus.textContent = t('pairNoCamera'); }
  }
  function stopScan() {
    scanning = false;
    if (scanStream) { scanStream.getTracks().forEach(tr => tr.stop()); scanStream = null; }
    scanBox.hidden = true;
  }
  $('#pcShow').addEventListener('click', pairShow);
  $('#pcScan').addEventListener('click', startScan);

  // ---------- partner: rename, forget ----------
  const partnerSheet = $('#partnerSheet'), partnerName = $('#partnerName');
  function openPartnerSheet() {
    if (!pair || readerOpen || emptyMode) return;
    partnerName.value = pair.name || '';
    partnerName.placeholder = t('namePh');
    $('#forgetBtn').textContent = t('forget', { name: pair.name || t('partner') });
    partnerSheet.hidden = false;
  }
  $('#partnerCancel').addEventListener('click', () => { partnerSheet.hidden = true; });
  $('#partnerSave').addEventListener('click', () => {
    if (pair) { pair.name = partnerName.value.trim().slice(0, 24) || t('partner'); savePair(); }
    partnerSheet.hidden = true; partnerName.blur(); updateMenu();
  });
  $('#forgetBtn').addEventListener('click', async () => {
    if (!pair) return;
    const name = pair.name || t('partner');
    partnerSheet.hidden = true;
    if (!(await ask(t('forgetAsk', { name }), t('forgetOk')))) return;
    const p = pair;
    seal({ v: 1, k: 'bye', f: p.me }, p.k).then(text => post(p.t, text)).catch(() => {});
    pair = null; savePair(); syncUI();
    showToast(t('forgotten'));
  });
  function unpairedByPartner() {
    const name = pair ? (pair.name || t('partner')) : t('partner');
    pair = null; savePair(); syncUI();
    ask(t('unpairedBy', { name }), t('ok'), true);
  }

  // a small card with a question, built into the page
  const askSheet = $('#askSheet');
  function ask(text, yes, onlyOk) {
    return new Promise(res => {
      $('#askText').textContent = text;
      const y = $('#askYes'), n = $('#askNo');
      y.textContent = yes; n.textContent = t('cancel'); n.hidden = !!onlyOk;
      askSheet.hidden = false;
      const done = v => { askSheet.hidden = true; y.onclick = n.onclick = null; res(v); };
      y.onclick = () => done(true); n.onclick = () => done(false);
    });
  }

  // ---------- backup ----------
  function saveBackup() {
    const d = new Date();
    const blob = new Blob([JSON.stringify({ app: 'barattolo', version: 1, exported: d.toISOString(), notes: data.notes, memories: data.mem })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `barattolo-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const restoreFile = $('#restoreFile');
  restoreFile.addEventListener('change', async () => {
    const f = restoreFile.files[0]; restoreFile.value = '';
    if (!f) return;
    let b;
    try { b = JSON.parse(await f.text()); if (!b || b.app !== 'barattolo') throw 0; } catch (e) { showToast(t('badBackup')); return; }
    if (!(await ask(t('restoreAsk'), t('restoreOk')))) return;
    data.notes = (Array.isArray(b.notes) ? b.notes : []).map(n => cleanNote(n, true)).filter(Boolean);
    data.mem = (Array.isArray(b.memories) ? b.memories : []).map(cleanJar).filter(Boolean);
    save(); refillJar(); updateHint();
    showToast(t('restored'));
  });

  // ---------- menu ----------
  const menu = $('#menu');
  function updateMenu() { $('#menuPartner').textContent = pair ? t('menuPartner', { name: pair.name || t('partner') }) : t('menuPair'); }
  $('#menuBtn').addEventListener('click', e => { e.stopPropagation(); updateMenu(); menu.hidden = !menu.hidden; });
  document.addEventListener('pointerdown', e => { if (!menu.hidden && !menu.contains(e.target) && e.target.id !== 'menuBtn') menu.hidden = true; });
  $('#menuMem').addEventListener('click', () => { menu.hidden = true; openMem(); });
  $('#menuEmpty').addEventListener('click', () => { menu.hidden = true; startEmpty(); });
  $('#menuPartner').addEventListener('click', () => { menu.hidden = true; if (pair) openPartnerSheet(); else nudgePairCard(); });
  $('#menuLang').addEventListener('click', () => {
    lang = lang === 'it' ? 'en' : 'it';
    try { localStorage.setItem(K_LANG, lang); } catch (e) {}
    applyLang(); menu.hidden = true;
  });
  $('#menuBackup').addEventListener('click', () => { menu.hidden = true; saveBackup(); });
  $('#menuRestore').addEventListener('click', () => { menu.hidden = true; restoreFile.click(); });

  // ---------- what's shown ----------
  function syncUI() {
    const before = panel.getBoundingClientRect().top;
    pairCard.hidden = !!pair;
    chips.classList.toggle('pale', !pair);
    panel.hidden = !!emptyMode;
    emptyBar.hidden = !emptyMode;
    if (!emptyMode && pendingDrops.length) pendingDrops.splice(0).forEach((n, i) => setTimeout(() => dropIn(n), i * 400));
    updateHint(); updateMenu();
    if (!panel.hidden && Math.abs(panel.getBoundingClientRect().top - before) > 2) layout();
  }

  // test hook, only on the developer's own computer (never on GitHub Pages)
  const TEST = (location.hostname === 'localhost' || location.hostname === '127.0.0.1') ?(window.__brt = { join: c => { openPairing(); pairJoin(c); } }) : null;

  // ---------- start ----------
  applyLang();
  layout();
  syncUI();
  data.notes.forEach(n => addNote(n, randomInside()));
  updateHint();
  addEventListener('resize', layout);
  requestAnimationFrame(frame);
  poll();
})();
