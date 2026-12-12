/* Disco Bingo · collegamento online (Firebase Realtime Database + accesso anonimo).
   Non serve modificare questo file: i dati del progetto vanno in config.js. */
const V = '13.4.0';
const C = window.DISCO_CONFIG || {};
const FB = C.firebase || {};
const done = v => { try { window.__netResolve && window.__netResolve(v) } catch (e) {} };
const filled = s => typeof s === 'string' && s && !/INCOLLA|PASTE|xxx/i.test(s);

/* clock shared by every phone: the database server's time */
const CLOCK = window.DiscoClock = { skew: 0, rtt: Infinity, ok: false, src: 'device' };

async function boot() {
  if (!filled(FB.apiKey) || !filled(FB.databaseURL)) { window.DiscoNetStatus = 'noconfig'; done(null); return }
  const base = `https://www.gstatic.com/firebasejs/${V}/`;
  const [A, U, D] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-database.js')]);
  const app = A.initializeApp(FB);
  const auth = U.getAuth(app);
  const user = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('auth timeout')), 12000);
    const off = U.onAuthStateChanged(auth, u => { if (u) { clearTimeout(t); off(); res(u) } });
    U.signInAnonymously(auth).catch(e => { clearTimeout(t); rej(e) });
  });
  const uid = user.uid;
  const db = D.getDatabase(app);
  const dbURL = FB.databaseURL.replace(/\/+$/, '');

  /* ---- clock: NTP-style samples against the database server ---- */
  let offInfo = null;
  D.onValue(D.ref(db, '.info/serverTimeOffset'), s => {
    offInfo = +s.val() || 0;
    if (!CLOCK.ok) { CLOCK.skew = offInfo; CLOCK.src = 'firebase' }
  });
  async function sample() {
    const tok = await user.getIdToken();
    const w0 = Date.now(), p0 = performance.now();
    const r = await fetch(`${dbURL}/clock/${uid}.json?auth=${encodeURIComponent(tok)}`, { method: 'PUT', body: '{".sv":"timestamp"}', cache: 'no-store' });
    const p1 = performance.now();
    if (!r.ok) throw new Error('clock ' + r.status);
    const ts = +(await r.json());
    if (!Number.isFinite(ts)) throw new Error('clock value');
    return { rtt: p1 - p0, skew: ts - (w0 + (p1 - p0) / 2) };
  }
  async function sync(n) {
    let best = null;
    for (let i = 0; i < n; i++) {
      try { const s = await sample(); if (i > 0 || n === 1) { if (!best || s.rtt < best.rtt) best = s } } catch (e) { break }
      await new Promise(r => setTimeout(r, 120));
    }
    if (best && (!CLOCK.ok || best.rtt < CLOCK.rtt * 2 || best.rtt < 250)) {
      CLOCK.skew = Math.round(best.skew); CLOCK.rtt = Math.round(best.rtt); CLOCK.ok = true; CLOCK.src = 'server';
    }
  }
  sync(6).catch(() => {});
  setInterval(() => { if (document.visibilityState === 'visible') sync(4).catch(() => {}) }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(3).catch(() => {}) });

  /* ---- documents in the shape the game expects ---- */
  const map = p => /^games\/[A-Z0-9]{4}$/.test(p) ? p + '/state' : p;
  const isState = p => /^games\/[A-Z0-9]{4}$/.test(p);
  const clean = v => {
    if (v === undefined) return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === 'object') { const o = {}; for (const k in v) { const c = clean(v[k]); if (c !== null) o[k] = c } return o }
    return v;
  };
  const err = e => { const x = new Error(e && e.message || 'error'); x.code = /permission/i.test(String(e && (e.code || e.message))) ? 'invalid_argument' : 'unavailable'; return x };
  const snap = s => ({ exists: s.exists(), id: s.key, data: () => s.val(), metadata: { fromCache: false } });
  const dbApi = {
    doc(p) {
      const r = D.ref(db, map(p));
      return {
        set: v => D.set(r, clean(isState(p) ? Object.assign({}, v, { hostUid: uid }) : v)).catch(e => { throw err(e) }),
        get: () => D.get(r).then(snap, e => { throw err(e) }),
        delete: () => D.remove(r).catch(e => { throw err(e) }),
        onSnapshot(cb, onErr) { return D.onValue(r, s => cb(snap(s)), e => onErr && onErr(err(e))) }
      };
    },
    collection(p) {
      const r = D.ref(db, p);
      return {
        onSnapshot(cb, onErr) {
          let q = [], t = 0;
          const flush = () => { t = 0; const ch = q; q = []; cb({ docChanges: () => ch }) };
          const push = (type, s) => { q.push({ type, doc: { id: s.key, data: () => s.val() } }); if (!t) { t = 1; queueMicrotask(flush) } };
          const fail = e => onErr && onErr(err(e));
          const u = [D.onChildAdded(r, s => push('added', s), fail), D.onChildChanged(r, s => push('modified', s), fail), D.onChildRemoved(r, s => push('removed', s), fail)];
          return () => u.forEach(f => f());
        }
      };
    }
  };

  /* ---- who is connected right now ---- */
  let pres = null;
  const presence = {
    join(code, cb) {
      presence.leave();
      const me = D.ref(db, `games/${code}/online/${uid}`), all = D.ref(db, `games/${code}/online`);
      const u1 = D.onValue(D.ref(db, '.info/connected'), s => {
        if (s.val() !== true) return;
        D.onDisconnect(me).remove().then(() => D.set(me, true)).catch(() => {});
      });
      const u2 = D.onValue(all, s => cb(new Set(Object.keys(s.val() || {}))), () => {});
      pres = { me, u1, u2 };
    },
    leave() {
      if (!pres) return;
      try { pres.u1(); pres.u2(); D.onDisconnect(pres.me).cancel().catch(() => {}); D.remove(pres.me).catch(() => {}) } catch (e) {}
      pres = null;
    }
  };

  const userApi = { id: () => Promise.resolve(uid), can: () => Promise.resolve(true) };
  window.DiscoNetStatus = 'ok';
  done({ use: n => n === 'db' ? dbApi : n === 'user' ? userApi : n === 'presence' ? presence : null });
}

boot().catch(e => { console.error('Disco Bingo: collegamento non riuscito', e); window.DiscoNetStatus = 'error'; done(null) });
